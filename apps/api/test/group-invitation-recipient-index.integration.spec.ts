import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { Client } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import {
  invitationRecipientIndexDigestInput,
  type GroupInvitationRecipientIndexKeyPort,
  type GroupPolicyDigestPort,
} from '../src/group-management/application/group-access-policy.js';
import {
  CommandFingerprint,
  OperationId,
  type CommitGroupRequest,
} from '../src/group-management/application/group-repository.js';
import {
  ActorSubject,
  CloseIntentId,
  Group,
  GroupId,
  InvitationId,
  ParticipantId,
  UtcInstant,
  type GroupCloseContext,
} from '../src/group-management/domain/group.js';
import { PostgresGroupStateWriter } from '../src/group-management/infrastructure/postgres/group-state-writer.js';
import {
  applySqlMigrations,
  type SqlMigration,
} from '../src/group-management/infrastructure/postgres/sql-migration.js';
import {
  createProtectedRecordCodec,
  importProtectedRecordKey,
  importPurposeSeparatedDigest,
} from '../src/shared/infrastructure/protected-record/index.js';
import {
  createTestGroupActorMembershipIndexKeys,
  groupActorMembershipIndexMigration,
} from './support/group-actor-membership-index.js';
import { groupInvitationRecipientIndexMigration } from './support/group-invitation-recipient-index.js';

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://kakei:kakei_local_password@localhost:5432/kakei_test';

const baseMigrations = async (): Promise<SqlMigration[]> =>
  Promise.all(
    ['0001_group_management_storage', '0002_group_locator_v2'].map(
      async (file) => ({
        version: Number(file.slice(0, 4)),
        name: file.slice(5).replaceAll('_', '-'),
        sql: await readFile(
          resolve(
            import.meta.dirname,
            `../migrations/group-management/${file}.sql`,
          ),
          'utf8',
        ),
      }),
    ),
  );

const downMigration = (): Promise<string> =>
  readFile(
    resolve(
      import.meta.dirname,
      '../migrations/group-management/0013_group_invitation_recipient_index.down.sql',
    ),
    'utf8',
  );

const sha256 = (...parts: (string | Uint8Array)[]): Buffer => {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return hash.digest();
};

const accessDigests: GroupPolicyDigestPort = {
  digest: (input) =>
    Promise.resolve({
      digest: importPurposeSeparatedDigest(
        sha256(input.purpose, input.groupId, input.canonicalInput),
      ),
      digestKeyVersion: 'test-access-v1',
    }),
};

/** 現行鍵版を切り替えられ、故障を注入できる宛先索引の鍵Fake。 */
class FakeRecipientIndexKeys implements GroupInvitationRecipientIndexKeyPort {
  current = 'recipient-v1';
  failure: 'none' | 'throw' | 'empty' | 'badVersion' = 'none';

  static digestFor(subject: ActorSubject, version: string): string {
    return sha256(
      version,
      invitationRecipientIndexDigestInput(subject).canonicalInput,
    ).toString('hex');
  }

  currentDigest(
    input: Parameters<GroupInvitationRecipientIndexKeyPort['currentDigest']>[0],
  ) {
    if (this.failure === 'throw') {
      return Promise.reject(new Error('recipient key unavailable'));
    }
    return Promise.resolve({
      digest: (this.failure === 'empty'
        ? new Uint8Array()
        : Uint8Array.from(sha256(this.current, input.canonicalInput))) as never,
      digestKeyVersion:
        this.failure === 'badVersion' ? 'bad version' : this.current,
    });
  }

  candidateDigests(): Promise<never> {
    return Promise.reject(new Error('the writer must not read candidates'));
  }
}

const groupA = GroupId.from('00000000-0000-4000-8000-0000000334a0');
const groupB = GroupId.from('00000000-0000-4000-8000-0000000334b0');
const owner = ActorSubject.from('owner-334');
const r1 = ActorSubject.from('recipient-1-334');
const r2 = ActorSubject.from('recipient-2-334');
const r3 = ActorSubject.from('recipient-3-334');
const ownerParticipant = ParticipantId.from(
  '00000000-0000-4000-8000-000000033401',
);
const r1Participant = ParticipantId.from(
  '00000000-0000-4000-8000-000000033402',
);
const r2Participant = ParticipantId.from(
  '00000000-0000-4000-8000-000000033403',
);
const cancelledClose = CloseIntentId.from(
  '00000000-0000-4000-8000-000000033404',
);
const archivedClose = CloseIntentId.from(
  '00000000-0000-4000-8000-000000033405',
);
const invitationId = (n: number) =>
  InvitationId.from(`00000000-0000-4000-8000-0000000334${10 + n}`);
const at = (day: number): UtcInstant =>
  UtcInstant.from(new Date(Date.UTC(2026, 10, day)));

const plan = (
  group: Group,
  expectedVersion: number | 'Absent',
): CommitGroupRequest => ({
  group,
  expectedVersion,
  stateChanged: true,
  membershipChanges: [],
  invitationChanges: [],
  groupCloseChanges: [],
  operation: {
    actorSubject: owner,
    operationId: OperationId.from('operation-334'),
    fingerprint: CommandFingerprint.from('fingerprint-334'),
  },
  result: {
    kind: 'GroupCreated',
    groupId: group.id,
    participantId: ownerParticipant,
  },
});

const createGroup = (id: GroupId, participantId = ownerParticipant): Group =>
  Group.create({
    id,
    creatorSubject: owner,
    initialParticipantId: participantId,
    createdAt: at(1),
  });

const invite = (
  group: Group,
  n: number,
  target: ActorSubject,
  day: number,
  by = owner,
): Group =>
  group.inviteParticipant({
    actorSubject: by,
    targetSubject: target,
    invitationId: invitationId(n),
    createdAt: at(day),
  }).group;

const accept = (
  group: Group,
  n: number,
  subject: ActorSubject,
  participantId: ParticipantId,
  day: number,
): Group =>
  group.acceptInvitation({
    actorSubject: subject,
    invitationId: invitationId(n),
    participantId,
    acceptedAt: at(day),
  }).group;

const closeReceipts = (
  group: Group,
  closeIntentId: CloseIntentId,
  cutoffDay: number,
  kind: 'CloseFenceInstalled' | 'CloseFenceRemoved',
): Group =>
  (['ExpenseRecording', 'Settlement'] as GroupCloseContext[]).reduce(
    (current, context) => {
      const base = {
        groupId: current.id,
        closeIntentId,
        context,
        cutoff: at(cutoffDay),
        fenceVersion: 1,
        completedAt: at(cutoffDay + 1),
      };
      return kind === 'CloseFenceInstalled'
        ? current.recordCloseFenceReceipt({ ...base, kind, eligible: true })
            .group
        : current.recordCloseUnfenceReceipt({ ...base, kind }).group;
    },
    group,
  );

describe('宛先索引（#334、招待の公開契約ADR §5）', () => {
  const client = new Client({ connectionString: TEST_DATABASE_URL });
  const dataKey = importProtectedRecordKey(new Uint8Array(32).fill(9));
  let sequence = 0;
  let schemaName = '';
  let keys: FakeRecipientIndexKeys;

  beforeAll(async () => {
    await client.connect();
  });

  beforeEach(async () => {
    schemaName = `test_issue_334_${process.pid}_${sequence++}`;
    await client.query(`CREATE SCHEMA ${schemaName}`);
    await client.query(`SET search_path TO ${schemaName}`);
    await applySqlMigrations(client, [
      ...(await baseMigrations()),
      await groupActorMembershipIndexMigration(),
    ]);
    keys = new FakeRecipientIndexKeys();
  });

  afterEach(async () => {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.query('SET search_path TO public');
    await client.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
  });

  afterAll(async () => {
    await client.end();
  });

  const writerWith = (
    recipientIndexKeys?: GroupInvitationRecipientIndexKeyPort,
  ) => {
    let nonceCounter = 0;
    let recordId = 0;
    return new PostgresGroupStateWriter({
      codec: createProtectedRecordCodec({
        keyPort: {
          allocateForSeal() {
            nonceCounter += 1;
            const nonce = new Uint8Array(12);
            new DataView(nonce.buffer).setUint32(8, nonceCounter);
            return Promise.resolve({
              status: 'allocated' as const,
              key: dataKey,
              keyVersion: 'test-key-v1',
              nonce,
              sealCount: BigInt(nonceCounter),
            });
          },
          readKey: () =>
            Promise.resolve({
              status: 'available' as const,
              key: dataKey,
              lifecycle: 'current' as const,
            }),
          async requestRotation() {},
        },
      }),
      accessIndexDigests: accessDigests,
      membershipIndexKeys: createTestGroupActorMembershipIndexKeys(),
      recipientIndexKeys,
      // 招待の期限（作成の7日後）より後の保存時刻。索引は期限で絞らない。
      now: () => new Date('2026-11-21T00:00:00.000Z'),
      nextRecordId: () => {
        recordId += 1;
        return `00000000-0000-4000-8000-${String(recordId).padStart(12, '0')}`;
      },
    });
  };

  const persistWith = async (
    writer: PostgresGroupStateWriter,
    request: CommitGroupRequest,
  ) => {
    await client.query('BEGIN');
    const outcome = await writer.persist(client, request);
    await client.query(outcome.kind === 'Committed' ? 'COMMIT' : 'ROLLBACK');
    return outcome;
  };

  const recipientRows = async (groupId?: GroupId) =>
    (
      await client.query<{
        actor_digest: Buffer;
        digest_key_version: string;
        group_id: string;
      }>(
        `SELECT actor_digest, digest_key_version, group_id
           FROM group_invitation_recipient_index
          WHERE $1::uuid IS NULL OR group_id = $1
          ORDER BY group_id, actor_digest`,
        [groupId?.value ?? null],
      )
    ).rows;

  /** 対象Groupの行が、指定した宛先集合を現行鍵版で1行ずつ持つことを確認する。 */
  const expectRecipients = async (
    groupId: GroupId,
    subjects: readonly ActorSubject[],
    version = 'recipient-v1',
    label?: string,
  ) => {
    const rows = await recipientRows(groupId);
    expect(
      rows.map((row) => [
        row.actor_digest.toString('hex'),
        row.digest_key_version,
      ]),
      label,
    ).toEqual(
      subjects
        .map((subject) => [
          FakeRecipientIndexKeys.digestFor(subject, version),
          version,
        ])
        .sort(([left], [right]) => (left < right ? -1 : 1)),
    );
  };

  const counts = async () =>
    (
      await client.query<{
        version: string | null;
        access: string;
        membership: string;
        recipient: string;
      }>(
        `SELECT (SELECT max(aggregate_version)::text FROM group_aggregate_record) AS version,
                (SELECT count(*) FROM group_actor_access_index) AS access,
                (SELECT count(*) FROM group_actor_membership_index) AS membership,
                (SELECT count(*) FROM group_invitation_recipient_index) AS recipient`,
      )
    ).rows[0];

  describe('Migration 0013（RX-MIG）', () => {
    it('Group行が0件なら許可した4列だけの表を作り、制約が効き、再実行はSkipする', async () => {
      const v13 = await groupInvitationRecipientIndexMigration();
      expect(await applySqlMigrations(client, [v13])).toEqual({
        appliedVersions: [13],
        skippedVersions: [],
      });
      expect(await applySqlMigrations(client, [v13])).toEqual({
        appliedVersions: [],
        skippedVersions: [13],
      });
      const columns = await client.query<{ name: string }>(
        `SELECT column_name AS name FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'group_invitation_recipient_index'
          ORDER BY ordinal_position`,
      );
      expect(columns.rows.map(({ name }) => name)).toEqual([
        'actor_digest',
        'digest_key_version',
        'group_id',
        'created_at',
      ]);
      const insert = (digestHex: string, version: string) =>
        client.query(
          `INSERT INTO group_invitation_recipient_index
             (actor_digest, digest_key_version, group_id, created_at)
           VALUES (decode($1, 'hex'), $2, $3, now())`,
          [digestHex, version, groupA.value],
        );
      // Groupのない行はFKで、空digestと不正な鍵版はCHECKで拒否する。
      await expect(insert('01', 'v1')).rejects.toMatchObject({
        code: '23503',
      });
      await expect(insert('', 'v1')).rejects.toMatchObject({ code: '23514' });
      await expect(insert('01', 'bad version')).rejects.toMatchObject({
        code: '23514',
      });
    });

    it('既存のGroup行が1件でもあれば中断し、表と適用記録を残さない', async () => {
      await persistWith(writerWith(), plan(createGroup(groupA), 'Absent'));

      await expect(
        applySqlMigrations(client, [
          await groupInvitationRecipientIndexMigration(),
        ]),
      ).rejects.toThrow(/existing group rows require an owner decision/);
      const state = await client.query<{
        table_oid: string | null;
        applied: string;
      }>(
        `SELECT to_regclass('group_invitation_recipient_index')::text AS table_oid,
                (SELECT count(*) FROM app_schema_migrations WHERE version = 13) AS applied`,
      );
      expect(state.rows[0]).toEqual({ table_oid: null, applied: '0' });
    });

    it('Downは索引が空なら表と適用記録を消し、行があれば拒否する', async () => {
      await applySqlMigrations(client, [
        await groupInvitationRecipientIndexMigration(),
      ]);
      const writer = writerWith(keys);
      const group = createGroup(groupA);
      await persistWith(writer, plan(group, 'Absent'));
      await persistWith(writer, plan(invite(group, 1, r1, 2), 1));

      await expect(client.query(await downMigration())).rejects.toThrow(
        /requires an empty index/,
      );
      expect(await recipientRows()).toHaveLength(1);

      await client.query('DELETE FROM group_aggregate_record');
      await client.query(await downMigration());
      const state = await client.query<{
        table_oid: string | null;
        applied: string;
      }>(
        `SELECT to_regclass('group_invitation_recipient_index')::text AS table_oid,
                (SELECT count(*) FROM app_schema_migrations WHERE version = 13) AS applied`,
      );
      expect(state.rows[0]).toEqual({ table_oid: null, applied: '0' });
    });
  });

  describe('State Writerでの保守', () => {
    beforeEach(async () => {
      await applySqlMigrations(client, [
        await groupInvitationRecipientIndexMigration(),
      ]);
    });

    it('RX-INV-1: 各commit後、Active GroupのPending宛先のうちActive Participantでない者だけを、期限で絞らずに載せる', async () => {
      const writer = writerWith(keys);
      let group = createGroup(groupA);
      let version = 1;
      await expect(persistWith(writer, plan(group, 'Absent'))).resolves.toEqual(
        { kind: 'Committed', version },
      );
      await expectRecipients(groupA, [], undefined, '作成');

      const steps: readonly [
        string,
        (current: Group) => Group,
        ActorSubject[],
      ][] = [
        ['r1を招待', (g) => invite(g, 1, r1, 2), [r1]],
        [
          'r1への2件目とr2を招待（同じ宛先は1行）',
          (g) => invite(invite(g, 2, r1, 2), 3, r2, 2),
          [r1, r2],
        ],
        [
          'r1が1件を受諾（残るPendingがあってもActive Participantなので載せない）',
          (g) => accept(g, 1, r1, r1Participant, 3),
          [r2],
        ],
        [
          'r1がLeave（残るPendingの宛先として再び載る）',
          (g) =>
            g.leave({
              actorSubject: r1,
              participantId: r1Participant,
              leftAt: at(4),
            }).group,
          [r1, r2],
        ],
        [
          'r1宛ての残りを取消',
          (g) =>
            g.cancelInvitation({
              actorSubject: owner,
              invitationId: invitationId(2),
              cancelledAt: at(5),
            }).group,
          [r2],
        ],
        ['r3を招待', (g) => invite(g, 4, r3, 5), [r2, r3]],
        ['r2が受諾', (g) => accept(g, 3, r2, r2Participant, 6), [r3]],
        [
          'Owner移譲（Pendingは継続）',
          (g) =>
            g.transferOwnership({
              actorSubject: owner,
              targetParticipantId: r2Participant,
            }).group,
          [r3],
        ],
        [
          'Close開始（Pendingが残っても載せない）',
          (g) =>
            g.startClosing({
              actorSubject: r2,
              closeIntentId: cancelledClose,
              cutoff: at(10),
            }).group,
          [],
        ],
        [
          'fence Receiptと取消の予約',
          (g) =>
            closeReceipts(
              g,
              cancelledClose,
              10,
              'CloseFenceInstalled',
            ).reserveClosingCancellation({
              actorSubject: r2,
              closeIntentId: cancelledClose,
            }).group,
          [],
        ],
        [
          'Close取消でActiveへ戻る（期限切れのPendingも載せる）',
          (g) =>
            closeReceipts(
              g,
              cancelledClose,
              10,
              'CloseFenceRemoved',
            ).completeClosingCancellation({
              actorSubject: r2,
              closeIntentId: cancelledClose,
            }).group,
          [r3],
        ],
        [
          'Archive',
          (g) =>
            closeReceipts(
              g.startClosing({
                actorSubject: r2,
                closeIntentId: archivedClose,
                cutoff: at(13),
              }).group,
              archivedClose,
              13,
              'CloseFenceInstalled',
            ).archive({
              actorSubject: r2,
              closeIntentId: archivedClose,
              archivedAt: at(15),
            }).group,
          [],
        ],
      ];
      for (const [label, transition, subjects] of steps) {
        group = transition(group);
        await expect(
          persistWith(writer, plan(group, version)),
          label,
        ).resolves.toEqual({ kind: 'Committed', version: version + 1 });
        version += 1;
        await expectRecipients(groupA, subjects, undefined, label);
      }
    });

    it('RX-INV-3: 同じ宛先のdigestは別Groupでも同じ値になり、宛先から全Groupを引ける', async () => {
      const writer = writerWith(keys);
      const a = createGroup(groupA);
      const b = createGroup(
        groupB,
        ParticipantId.from('00000000-0000-4000-8000-000000033406'),
      );
      await persistWith(writer, plan(a, 'Absent'));
      await persistWith(writer, plan(b, 'Absent'));
      await persistWith(writer, plan(invite(a, 1, r1, 2), 1));
      await persistWith(writer, plan(invite(b, 2, r1, 2), 1));

      const found = await client.query<{ group_id: string }>(
        `SELECT group_id FROM group_invitation_recipient_index
          WHERE actor_digest = decode($1, 'hex')
            AND digest_key_version = 'recipient-v1'
          ORDER BY group_id`,
        [FakeRecipientIndexKeys.digestFor(r1, 'recipient-v1')],
      );
      expect(found.rows.map(({ group_id }) => group_id)).toEqual([
        groupA.value,
        groupB.value,
      ]);
    });

    it('RX-ROT-1: 書込は現行鍵版だけを使い、更新で旧鍵版の行を残さない', async () => {
      const writer = writerWith(keys);
      let group = createGroup(groupA);
      await persistWith(writer, plan(group, 'Absent'));
      group = invite(group, 1, r1, 2);
      await persistWith(writer, plan(group, 1));
      await expectRecipients(groupA, [r1], 'recipient-v1');

      keys.current = 'recipient-v2';
      group = invite(group, 2, r2, 3);
      await expect(persistWith(writer, plan(group, 2))).resolves.toEqual({
        kind: 'Committed',
        version: 3,
      });

      await expectRecipients(groupA, [r1, r2], 'recipient-v2');
      const versions = await client.query<{ digest_key_version: string }>(
        'SELECT DISTINCT digest_key_version FROM group_invitation_recipient_index',
      );
      expect(versions.rows).toEqual([{ digest_key_version: 'recipient-v2' }]);
    });

    it.each(['throw', 'empty', 'badVersion'] as const)(
      'RX-FAIL-1: 鍵Portの%sは更新・作成ともUnavailableにし、Group行・既存索引・Actor単位Group索引・宛先索引を変えない',
      async (failure) => {
        const writer = writerWith(keys);
        let group = createGroup(groupA);
        await persistWith(writer, plan(group, 'Absent'));
        group = invite(group, 1, r1, 2);
        await persistWith(writer, plan(group, 1));
        const before = await counts();

        keys.failure = failure;
        await expect(
          persistWith(
            writer,
            plan(accept(invite(group, 2, r2, 3), 1, r1, r1Participant, 3), 2),
          ),
        ).resolves.toEqual({ kind: 'Unavailable' });

        expect(await counts()).toEqual(before);
        expect(before?.version).toBe('2');
        await expectRecipients(groupA, [r1]);

        // 作成経路（宛先付きの新規Group）も同じ準備を通り、Group行を作らない。
        await expect(
          persistWith(
            writer,
            plan(
              invite(
                createGroup(
                  groupB,
                  ParticipantId.from('00000000-0000-4000-8000-000000033406'),
                ),
                2,
                r2,
                2,
              ),
              'Absent',
            ),
          ),
        ).resolves.toEqual({ kind: 'Unavailable' });
        expect(await counts()).toEqual(before);
        const created = await client.query(
          'SELECT 1 FROM group_aggregate_record WHERE group_id = $1',
          [groupB.value],
        );
        expect(created.rowCount).toBe(0);
      },
    );

    it('RX-INV-2: 宛先索引の後に続く保存が失敗すると、呼出し側のrollbackで宛先索引も戻る', async () => {
      const writer = writerWith(keys);
      const created = createGroup(groupA);
      await persistWith(writer, plan(created, 'Absent'));
      // 既存行[r1]がある版から始め、置換のDELETEもrollbackで戻ることを確かめる。
      const invited = invite(created, 1, r1, 2);
      await persistWith(writer, plan(invited, 1));
      await expectRecipients(groupA, [r1]);
      await client.query(`
        CREATE FUNCTION reject_invitation_history() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'injected failure'; END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER reject_invitation_history
        BEFORE INSERT ON group_invitation_history_record
        FOR EACH ROW EXECUTE FUNCTION reject_invitation_history();
      `);

      // r2の招待とr1の受諾を同時に保存し、宛先索引を[r2]へ置き換えた後の履歴追記で失敗させる。
      await client.query('BEGIN');
      const outcome = await writer.persist(client, {
        ...plan(accept(invite(invited, 2, r2, 3), 1, r1, r1Participant, 3), 2),
        invitationChanges: [
          {
            kind: 'Created',
            invitationId: invitationId(2),
            targetSubject: r2,
            issuerParticipantId: ownerParticipant,
            createdAt: at(3),
            expiryAt: at(10),
          },
        ],
      });
      expect(outcome).toEqual({ kind: 'Unavailable' });
      await client.query('ROLLBACK');

      const version = await client.query<{ aggregate_version: string }>(
        'SELECT aggregate_version FROM group_aggregate_record',
      );
      expect(version.rows).toEqual([{ aggregate_version: '2' }]);
      await expectRecipients(groupA, [r1]);
    });

    it('Group削除のFK cascadeで対象Groupの行だけが消える', async () => {
      const writer = writerWith(keys);
      const a = createGroup(groupA);
      const b = createGroup(
        groupB,
        ParticipantId.from('00000000-0000-4000-8000-000000033407'),
      );
      await persistWith(writer, plan(a, 'Absent'));
      await persistWith(writer, plan(b, 'Absent'));
      await persistWith(writer, plan(invite(a, 1, r1, 2), 1));
      await persistWith(writer, plan(invite(b, 2, r1, 2), 1));

      await client.query(
        'DELETE FROM group_aggregate_record WHERE group_id = $1',
        [groupA.value],
      );

      expect(await recipientRows(groupA)).toEqual([]);
      expect(await recipientRows(groupB)).toHaveLength(1);
    });
  });

  describe('鍵Portを注入しないWriter（RX-UNP-1。開発Compositionは#338から鍵を注入する）', () => {
    it('宛先索引の表がないDBでも、宛先0人の作成・更新は表に触れずに保存できる', async () => {
      const writer = writerWith();
      const group = createGroup(groupA);
      await expect(persistWith(writer, plan(group, 'Absent'))).resolves.toEqual(
        { kind: 'Committed', version: 1 },
      );
      await expect(
        persistWith(
          writer,
          plan(accept(invite(group, 1, r1, 2), 1, r1, r1Participant, 3), 1),
        ),
      ).resolves.toEqual({ kind: 'Committed', version: 2 });
      const table = await client.query<{ table_oid: string | null }>(
        "SELECT to_regclass('group_invitation_recipient_index')::text AS table_oid",
      );
      expect(table.rows[0]?.table_oid).toBeNull();
    });

    it('宛先が1人以上いる保存はUnavailableにし、何も保存しない', async () => {
      await applySqlMigrations(client, [
        await groupInvitationRecipientIndexMigration(),
      ]);
      const writer = writerWith();
      const group = createGroup(groupA);
      await persistWith(writer, plan(group, 'Absent'));
      const before = await counts();

      await expect(
        persistWith(writer, plan(invite(group, 1, r1, 2), 1)),
      ).resolves.toEqual({ kind: 'Unavailable' });

      expect(await counts()).toEqual(before);
      expect(before?.recipient).toBe('0');
    });
  });
});
