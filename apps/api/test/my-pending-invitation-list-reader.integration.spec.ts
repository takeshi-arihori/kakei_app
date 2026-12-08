import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { Client, Pool, type PoolClient } from 'pg';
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
  type GroupInvitationRecipientIndexCandidate,
  type GroupInvitationRecipientIndexKeyPort,
  type GroupPolicyDigestPort,
} from '../src/group-management/application/group-access-policy.js';
import {
  CommandFingerprint,
  OperationId,
  type CommitGroupRequest,
} from '../src/group-management/application/group-repository.js';
import { MyPendingInvitationQueryService } from '../src/group-management/application/use-cases/list-my-pending-invitations.js';
import {
  ActorSubject,
  Group,
  GroupId,
  InvitationId,
  ParticipantId,
  UtcInstant,
} from '../src/group-management/domain/group.js';
import { PostgresGroupStateWriter } from '../src/group-management/infrastructure/postgres/group-state-writer.js';
import { PostgresMyPendingInvitationListReader } from '../src/group-management/infrastructure/postgres/my-pending-invitation-list-reader.js';
import {
  applySqlMigrations,
  type SqlMigration,
} from '../src/group-management/infrastructure/postgres/sql-migration.js';
import {
  createProtectedRecordCodec,
  encodeCanonicalAad,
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

const migration = async (
  version: 1 | 2,
  file: string,
): Promise<SqlMigration> => ({
  version,
  name: file.slice(5).replaceAll('_', '-'),
  sql: await readFile(
    resolve(import.meta.dirname, `../migrations/group-management/${file}.sql`),
    'utf8',
  ),
});

const accessDigests: GroupPolicyDigestPort = {
  digest: (input) =>
    Promise.resolve({
      digest: importPurposeSeparatedDigest(
        createHash('sha256')
          .update(input.purpose)
          .update(input.groupId)
          .update(input.canonicalInput)
          .digest(),
      ),
      digestKeyVersion: 'test-access-v1',
    }),
};

/** 鍵版ごとに独立したMaterialを持つ宛先索引鍵のFake。現行とRetiredを切り替えられる。 */
class FakeRecipientIndexKeys implements GroupInvitationRecipientIndexKeyPort {
  current = 'recipient-v1';
  retired: string[] = [];
  candidateFailure:
    'none' | 'throw' | 'none-left' | 'empty' | 'badVersion' | 'duplicate' =
    'none';
  candidateCalls = 0;
  private readonly materials = new Map<string, Buffer>();

  private digest(version: string, input: Uint8Array) {
    let material = this.materials.get(version);
    if (material === undefined) {
      material = randomBytes(32);
      this.materials.set(version, material);
    }
    return importPurposeSeparatedDigest(
      createHmac('sha256', material).update(input).digest(),
    );
  }

  currentDigest(
    input: Parameters<GroupInvitationRecipientIndexKeyPort['currentDigest']>[0],
  ) {
    return Promise.resolve({
      digest: this.digest(this.current, input.canonicalInput),
      digestKeyVersion: this.current,
    });
  }

  candidateDigests(
    input: Parameters<
      GroupInvitationRecipientIndexKeyPort['candidateDigests']
    >[0],
  ): Promise<readonly GroupInvitationRecipientIndexCandidate[]> {
    this.candidateCalls += 1;
    const versions = [this.current, ...this.retired];
    const candidates = versions.map((version) => ({
      digest: this.digest(version, input.canonicalInput),
      digestKeyVersion: version,
    }));
    switch (this.candidateFailure) {
      case 'throw':
        return Promise.reject(new Error('recipient key provider down'));
      case 'none-left':
        return Promise.resolve([]);
      case 'empty':
        return Promise.resolve([
          { digest: new Uint8Array() as never, digestKeyVersion: this.current },
        ]);
      case 'badVersion':
        return Promise.resolve([
          { digest: candidates[0].digest, digestKeyVersion: 'bad version' },
        ]);
      case 'duplicate':
        return Promise.resolve([candidates[0], candidates[0]]);
      default:
        return Promise.resolve(candidates);
    }
  }

  /** 索引へ直接書く不整合の再現用。 */
  digestFor(subject: ActorSubject, version = this.current): Buffer {
    return Buffer.from(
      this.digest(
        version,
        invitationRecipientIndexDigestInput(subject).canonicalInput,
      ),
    );
  }
}

const me = ActorSubject.from('reader-352-me');
const owner = ActorSubject.from('reader-352-owner');
const other = ActorSubject.from('reader-352-other');
const groupIdOf = (n: number) =>
  GroupId.from(
    `00000000-0000-4000-8000-${String(352_000 + n).padStart(12, '0')}`,
  );
const participantOf = (n: number) =>
  ParticipantId.from(
    `00000000-0000-4000-9000-${String(352_000 + n).padStart(12, '0')}`,
  );
const invitationOf = (n: number) =>
  InvitationId.from(
    `00000000-0000-4000-a000-${String(352_000 + n).padStart(12, '0')}`,
  );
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
    operationId: OperationId.from(`operation-352-${group.id.value}`),
    fingerprint: CommandFingerprint.from('fingerprint-352'),
  },
  result: {
    kind: 'GroupCreated',
    groupId: group.id,
    participantId: participantOf(0),
  },
});

/** ownerが作ったGroup。ownerはGroupの作成時刻（11月1日）に参加する。 */
const groupOf = (n: number): Group =>
  Group.create({
    id: groupIdOf(n),
    creatorSubject: owner,
    initialParticipantId: participantOf(n * 10),
    createdAt: at(1),
  });

/** ownerがtargetを招待する。期限は作成の7日後。 */
const invite = (
  group: Group,
  target: ActorSubject,
  invitation: number,
  day = 2,
): Group =>
  group.inviteParticipant({
    actorSubject: owner,
    targetSubject: target,
    invitationId: invitationOf(invitation),
    createdAt: at(day),
  }).group;

describe('PostgresMyPendingInvitationListReader（#352）', () => {
  const admin = new Pool({ connectionString: TEST_DATABASE_URL });
  let sequence = 0;
  let schemaName = '';
  let pool: Pool;
  let keys: FakeRecipientIndexKeys;
  let writer: PostgresGroupStateWriter;
  let reader: PostgresMyPendingInvitationListReader;
  let readKeyCalls = 0;
  let readKeyFailure = false;
  let unavailableSignals = 0;
  let writtenAt = new Date('2026-11-02T00:00:00.000Z');
  let recordId = 0;

  beforeAll(async () => {
    await admin.query('SELECT 1');
  });

  beforeEach(async () => {
    schemaName = `test_issue_352_${process.pid}_${sequence++}`;
    await admin.query(`CREATE SCHEMA ${schemaName}`);
    const setup = new Client({ connectionString: TEST_DATABASE_URL });
    await setup.connect();
    try {
      await setup.query(`SET search_path TO ${schemaName}`);
      await applySqlMigrations(setup, [
        await migration(1, '0001_group_management_storage'),
        await migration(2, '0002_group_locator_v2'),
        await groupActorMembershipIndexMigration(),
        await groupInvitationRecipientIndexMigration(),
      ]);
    } finally {
      await setup.end();
    }
    pool = new Pool({
      connectionString: TEST_DATABASE_URL,
      options: `-c search_path=${schemaName}`,
    });
    keys = new FakeRecipientIndexKeys();
    readKeyCalls = 0;
    readKeyFailure = false;
    unavailableSignals = 0;
    recordId = 0;
    writtenAt = new Date('2026-11-02T00:00:00.000Z');
    const dataKey = importProtectedRecordKey(new Uint8Array(32).fill(52));
    let sealCount = 0;
    const codec = createProtectedRecordCodec({
      keyPort: {
        allocateForSeal() {
          sealCount += 1;
          return Promise.resolve({
            status: 'allocated' as const,
            key: dataKey,
            keyVersion: 'test-data-v1',
            nonce: randomBytes(12),
            sealCount: BigInt(sealCount),
          });
        },
        readKey() {
          readKeyCalls += 1;
          return Promise.resolve(
            readKeyFailure
              ? { status: 'key-lost' as const }
              : {
                  status: 'available' as const,
                  key: dataKey,
                  lifecycle: 'current' as const,
                },
          );
        },
        async requestRotation() {},
      },
    });
    writer = new PostgresGroupStateWriter({
      codec,
      accessIndexDigests: accessDigests,
      membershipIndexKeys: createTestGroupActorMembershipIndexKeys(),
      recipientIndexKeys: keys,
      now: () => writtenAt,
      nextRecordId: () => {
        recordId += 1;
        return `00000000-0000-4000-8000-${String(recordId).padStart(12, '0')}`;
      },
    });
    reader = new PostgresMyPendingInvitationListReader({
      pool,
      codec,
      encodeAad: encodeCanonicalAad,
      recipientIndexKeys: keys,
      onUnavailable: () => {
        unavailableSignals += 1;
      },
    });
  });

  afterEach(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
  });

  afterAll(async () => {
    await admin.end();
  });

  const persistWith = async (
    client: PoolClient,
    group: Group,
    expectedVersion: number | 'Absent',
  ) => {
    const outcome = await writer.persist(client, plan(group, expectedVersion));
    expect(outcome.kind).toBe('Committed');
  };

  /** Groupを保存し、保存時刻（宛先索引の並びKey）を指定する。 */
  const save = async (
    group: Group,
    expectedVersion: number | 'Absent' = 'Absent',
    options: Readonly<{ at?: string }> = {},
  ) => {
    if (options.at !== undefined) writtenAt = new Date(options.at);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await persistWith(client, group, expectedVersion);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  };

  const readMine = (limit = 50) =>
    reader.readCandidates({ recipientSubject: me, limit });

  const readIds = async (limit = 50) => {
    const result = await readMine(limit);
    if (result.kind !== 'Read') throw new Error('expected Read');
    return {
      ids: result.groups.map(({ group }) => group.id.value),
      moreCandidates: result.moreCandidates,
    };
  };

  /** Clockを固定し、Alertを記録するUse Caseを実Readerで組み立てる。 */
  const serviceAt = (now: UtcInstant, alerts: string[] = []) =>
    new MyPendingInvitationQueryService(
      reader,
      {
        reportDeniedIndexHit: ({ groupId }) => {
          alerts.push(groupId.value);
          return Promise.resolve();
        },
      },
      { now: () => now },
    );

  /** 別接続のTransactionがLockを持つ間に読取を始め、読取がLock待ちになるまで待つ。 */
  const startWhileLocked = async <T>(
    lockHolder: PoolClient,
    start: () => Promise<T>,
  ): Promise<{ pending: Promise<T> }> => {
    const holderPid = (
      await lockHolder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    ).rows[0].pid;
    const pending = start();
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const waiting = await admin.query(
        'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
        [holderPid],
      );
      // async関数からPromiseを直接返すと読取の完了まで待ってしまうので包む。
      if (waiting.rowCount === 1) return { pending };
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
    throw new Error('the reader never waited for the Group lock');
  };

  /** 対象GroupをFOR UPDATEで固定した別接続のTransactionを開始する。 */
  const lockGroup = async (groupId: GroupId): Promise<PoolClient> => {
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query(
      'SELECT 1 FROM group_aggregate_record WHERE group_id = $1 FOR UPDATE',
      [groupId.value],
    );
    return holder;
  };

  const expectConnectionsReleased = () => {
    expect(pool.totalCount).toBe(pool.idleCount);
  };

  /**
   * 読取が失敗した後、対象GroupのLockが残っていないことを確かめる。Poolは返された接続を
   * 再利用するので、読取と同じSessionで確かめるとrollbackの欠落を見逃す。Poolを通さない
   * 別Sessionで`FOR UPDATE NOWAIT`する。
   */
  const expectNoLockLeft = async (groupId: GroupId) => {
    const client = new Client({
      connectionString: TEST_DATABASE_URL,
      options: `-c search_path=${schemaName}`,
    });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'SELECT 1 FROM group_aggregate_record WHERE group_id = $1 FOR UPDATE NOWAIT',
        [groupId.value],
      );
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
  };

  /** 索引の不整合を再現するため、自分の宛先索引行を直接書く。 */
  const insertMyIndexRow = (groupId: GroupId, version = keys.current) =>
    pool.query(
      `INSERT INTO group_invitation_recipient_index
         (actor_digest, digest_key_version, group_id, created_at)
       VALUES ($1, $2, $3, now())`,
      [keys.digestFor(me, version), version, groupId.value],
    );

  describe('索引のmissと存在非開示（PL-1）', () => {
    it('自分の索引行がなければ空を返し、Group鍵の取得も復号もしない', async () => {
      await save(invite(groupOf(1), other, 1));
      readKeyCalls = 0;

      await expect(readMine()).resolves.toEqual({
        kind: 'Read',
        groups: [],
        moreCandidates: false,
      });
      await expect(
        serviceAt(at(5)).listMyPendingInvitations({ actorSubject: me }),
      ).resolves.toEqual({ items: [], hasMore: false });
      expect(readKeyCalls).toBe(0);
      expect(keys.candidateCalls).toBe(2);
      expectConnectionsReleased();
    });

    it('自分宛てのPendingがあるGroupだけを、自分の索引行でhitして復号する', async () => {
      await save(invite(groupOf(1), other, 1));
      await save(invite(groupOf(2), me, 2));
      await save(invite(invite(groupOf(3), other, 3), me, 4));
      readKeyCalls = 0;

      await expect(readIds()).resolves.toEqual({
        ids: [groupIdOf(2).value, groupIdOf(3).value],
        moreCandidates: false,
      });
      expect(readKeyCalls).toBe(2);
    });

    it('取消した招待と受諾した招待のGroupは索引にないので復号しない', async () => {
      const cancelled = invite(groupOf(1), me, 1);
      await save(cancelled);
      await save(
        cancelled.cancelInvitation({
          actorSubject: owner,
          invitationId: invitationOf(1),
          cancelledAt: at(3),
        }).group,
        1,
      );
      const accepted = invite(groupOf(2), me, 2);
      await save(accepted);
      await save(
        accepted.acceptInvitation({
          actorSubject: me,
          invitationId: invitationOf(2),
          participantId: participantOf(21),
          acceptedAt: at(3),
        }).group,
        1,
      );
      readKeyCalls = 0;

      await expect(readIds()).resolves.toEqual({
        ids: [],
        moreCandidates: false,
      });
      expect(readKeyCalls).toBe(0);
    });
  });

  describe('Use Caseとの再認可と項目（PL-2、PL-3の期限）', () => {
    it('固定した版で自分宛ての有効なPendingだけを6項目で返し、期限切れは黙って除く', async () => {
      const created = groupOf(1);
      await save(created);
      await save(invite(invite(created, me, 1, 4), other, 2, 4), 1);
      await save(invite(groupOf(2), me, 3, 5));
      await save(invite(groupOf(3), me, 4, 2));
      const alerts: string[] = [];

      // 11月10日: 11月2日作成の招待（期限は11月9日）は期限切れ、他は有効。
      const list = await serviceAt(at(10), alerts).listMyPendingInvitations({
        actorSubject: me,
      });

      expect(list).toEqual({
        items: [
          {
            invitationId: invitationOf(3),
            groupId: groupIdOf(2),
            groupVersion: 1,
            invitedAt: at(5),
            expiresAt: at(12),
            activeParticipantCount: 1,
          },
          {
            invitationId: invitationOf(1),
            groupId: groupIdOf(1),
            groupVersion: 2,
            invitedAt: at(4),
            expiresAt: at(11),
            activeParticipantCount: 1,
          },
        ],
        hasMore: false,
      });
      expect(alerts).toEqual([]);
    });

    it('返すGroupの版はLockで固定した保存済みの版と一致する', async () => {
      const created = groupOf(1);
      await save(created);
      await save(invite(created, me, 1), 1);

      const result = await readMine();
      expect(result.kind).toBe('Read');
      if (result.kind !== 'Read') return;
      const stored = await pool.query<{ aggregate_version: string }>(
        'SELECT aggregate_version FROM group_aggregate_record WHERE group_id = $1',
        [groupIdOf(1).value],
      );
      expect(String(result.groups[0]?.version)).toBe(
        stored.rows[0]?.aggregate_version,
      );
    });
  });

  describe('並び・上限・鍵世代（PL-4、PL-5）', () => {
    it('索引の保存時刻の新しい順に上限件数を選び、同時刻はGroupId昇順で選んで続きありを返す', async () => {
      await save(invite(groupOf(1), me, 1), 'Absent', {
        at: '2026-11-02T00:00:01.000Z',
      });
      await save(invite(groupOf(2), me, 2), 'Absent', {
        at: '2026-11-02T00:00:03.000Z',
      });
      await save(invite(groupOf(4), me, 4), 'Absent', {
        at: '2026-11-02T00:00:02.000Z',
      });
      await save(invite(groupOf(3), me, 3), 'Absent', {
        at: '2026-11-02T00:00:02.000Z',
      });
      readKeyCalls = 0;

      await expect(readIds(2)).resolves.toEqual({
        ids: [groupIdOf(2).value, groupIdOf(3).value],
        moreCandidates: true,
      });
      expect(readKeyCalls).toBe(2);
      await expect(readIds(4)).resolves.toEqual({
        ids: [1, 2, 3, 4].map((n) => groupIdOf(n).value),
        moreCandidates: false,
      });
    });

    it('51件hitすれば50件だけを復号し、Lock後に1件が競合で除かれても続きありを返す', async () => {
      for (let n = 1; n <= 51; n += 1) {
        await save(invite(groupOf(n), me, n), 'Absent', {
          at: new Date(Date.UTC(2026, 10, 2, 0, 0, n)).toISOString(),
        });
      }
      readKeyCalls = 0;
      // 最古の保存（groupOf(1)）は候補の上限を超えるので読まない。groupOf(51)は削除と競合する。
      const holder = await pool.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(
          'DELETE FROM group_aggregate_record WHERE group_id = $1',
          [groupIdOf(51).value],
        );
        const { pending } = await startWhileLocked(holder, () =>
          serviceAt(at(5)).listMyPendingInvitations({ actorSubject: me }),
        );
        await holder.query('COMMIT');

        const list = await pending;
        expect(list.items).toHaveLength(20);
        expect(list.hasMore).toBe(true);
        expect(readKeyCalls).toBe(49);
        expect(
          list.items.some(({ groupId }) => groupId.equals(groupIdOf(1))),
        ).toBe(false);
      } finally {
        holder.release();
      }
    });

    it('Retired鍵版の行もhitし、候補から外れた鍵版の行はhitしない', async () => {
      await save(invite(groupOf(1), me, 1));
      keys.current = 'recipient-v2';
      keys.retired = ['recipient-v1'];
      await save(invite(groupOf(2), me, 2));

      await expect(readIds()).resolves.toEqual({
        ids: [groupIdOf(1).value, groupIdOf(2).value],
        moreCandidates: false,
      });

      keys.retired = [];
      readKeyCalls = 0;
      await expect(readIds()).resolves.toEqual({
        ids: [groupIdOf(2).value],
        moreCandidates: false,
      });
      expect(readKeyCalls).toBe(1);
    });
  });

  describe('Lock後の索引行の再確認（PL-3）', () => {
    it.each([
      [
        '取消',
        (group: Group) =>
          group.cancelInvitation({
            actorSubject: owner,
            invitationId: invitationOf(1),
            cancelledAt: at(3),
          }).group,
      ],
      [
        '受諾',
        (group: Group) =>
          group.acceptInvitation({
            actorSubject: me,
            invitationId: invitationOf(1),
            participantId: participantOf(11),
            acceptedAt: at(3),
          }).group,
      ],
    ])(
      'Lock待ちの間に%sされた招待のGroupは、復号もAlertもせずに除く',
      async (_, change) => {
        const contested = invite(groupOf(1), me, 1);
        await save(contested);
        await save(invite(groupOf(2), me, 2));
        readKeyCalls = 0;
        const alerts: string[] = [];

        const holder = await lockGroup(groupIdOf(1));
        try {
          const { pending } = await startWhileLocked(holder, () =>
            serviceAt(at(5), alerts).listMyPendingInvitations({
              actorSubject: me,
            }),
          );
          await persistWith(holder, change(contested), 1);
          await holder.query('COMMIT');

          const list = await pending;
          expect(list.items.map(({ groupId }) => groupId.value)).toEqual([
            groupIdOf(2).value,
          ]);
          expect(list.hasMore).toBe(false);
          expect(alerts).toEqual([]);
          expect(readKeyCalls).toBe(1);
        } finally {
          holder.release();
        }
      },
    );

    it('Lock待ちの間に削除されたGroupは黙って除く', async () => {
      await save(invite(groupOf(1), me, 1));
      readKeyCalls = 0;

      const holder = await pool.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(
          'DELETE FROM group_aggregate_record WHERE group_id = $1',
          [groupIdOf(1).value],
        );
        const { pending } = await startWhileLocked(holder, () => readMine());
        await holder.query('COMMIT');

        await expect(pending).resolves.toEqual({
          kind: 'Read',
          groups: [],
          moreCandidates: false,
        });
        expect(readKeyCalls).toBe(0);
      } finally {
        holder.release();
      }
    });

    it('Lock待ちの間に他の招待が増えたGroupは、commit後の版で返す', async () => {
      const created = invite(groupOf(1), me, 1);
      await save(created);

      const holder = await lockGroup(groupIdOf(1));
      try {
        const { pending } = await startWhileLocked(holder, () => readMine());
        await persistWith(holder, invite(created, other, 2), 1);
        await holder.query('COMMIT');

        const result = await pending;
        expect(result.kind).toBe('Read');
        if (result.kind !== 'Read') return;
        expect(result.groups.map(({ version }) => version)).toEqual([2]);
      } finally {
        holder.release();
      }
    });
  });

  describe('索引の不整合はgroupIdだけを通知して除く（PL-3）', () => {
    it('自分宛てのPendingがないGroupに索引行が残っていれば、Alertして除く', async () => {
      await save(invite(groupOf(1), other, 1));
      await save(invite(groupOf(2), me, 2));
      await insertMyIndexRow(groupIdOf(1));
      const alerts: string[] = [];

      const list = await serviceAt(at(5), alerts).listMyPendingInvitations({
        actorSubject: me,
      });

      expect(list.items.map(({ groupId }) => groupId.value)).toEqual([
        groupIdOf(2).value,
      ]);
      expect(alerts).toEqual([groupIdOf(1).value]);
    });

    it('自分がActive ParticipantのGroupに索引行が残っていれば、Alertして除く', async () => {
      const invited = invite(groupOf(1), me, 1);
      await save(invited);
      await save(
        invited.acceptInvitation({
          actorSubject: me,
          invitationId: invitationOf(1),
          participantId: participantOf(11),
          acceptedAt: at(3),
        }).group,
        1,
      );
      await insertMyIndexRow(groupIdOf(1));
      const alerts: string[] = [];

      await expect(
        serviceAt(at(5), alerts).listMyPendingInvitations({
          actorSubject: me,
        }),
      ).resolves.toEqual({ items: [], hasMore: false });
      expect(alerts).toEqual([groupIdOf(1).value]);
    });
  });

  describe('障害は一覧全体を失敗にする（PL-5、PL-6）', () => {
    it.each([
      ['鍵Portの例外', 'throw'],
      ['候補鍵が0件', 'none-left'],
      ['空のdigest', 'empty'],
      ['不正な鍵版', 'badVersion'],
      ['同じ鍵版の重複', 'duplicate'],
    ] as const)('%sはUnavailableにし、Groupを読まない', async (_, failure) => {
      await save(invite(groupOf(1), me, 1));
      keys.candidateFailure = failure;
      readKeyCalls = 0;

      await expect(readMine()).resolves.toEqual({ kind: 'Unavailable' });
      expect(readKeyCalls).toBe(0);
      expect(unavailableSignals).toBe(1);
      expectConnectionsReleased();
    });

    it.each([0, 51, 1.5, -1])(
      '件数上限%sはUnavailableにし、鍵Portも呼ばない',
      async (limit) => {
        await expect(readMine(limit)).resolves.toEqual({ kind: 'Unavailable' });
        expect(keys.candidateCalls).toBe(0);
        expect(unavailableSignals).toBe(1);
      },
    );

    it('復号鍵を得られなければ一覧全体をUNAVAILABLEにし、Lockを残さない', async () => {
      await save(invite(groupOf(1), me, 1));
      await save(invite(groupOf(2), me, 2));
      readKeyFailure = true;

      await expect(
        serviceAt(at(5)).listMyPendingInvitations({ actorSubject: me }),
      ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
      expectConnectionsReleased();
      await expectNoLockLeft(groupIdOf(1));
    });

    it('版を書き換えたGroupは復号に失敗し、他のGroupも返さない', async () => {
      await save(invite(groupOf(1), me, 1));
      await save(invite(groupOf(2), me, 2));
      await pool.query(
        'UPDATE group_aggregate_record SET aggregate_version = aggregate_version + 1 WHERE group_id = $1',
        [groupIdOf(2).value],
      );

      await expect(readMine()).resolves.toEqual({ kind: 'Unavailable' });
      await expectNoLockLeft(groupIdOf(1));
    });

    it('1つのGroupが複数の鍵版でhitする不整合はUnavailableにし、復号しない', async () => {
      await save(invite(groupOf(1), me, 1));
      keys.retired = ['recipient-v0'];
      await insertMyIndexRow(groupIdOf(1), 'recipient-v0');
      readKeyCalls = 0;

      await expect(readMine()).resolves.toEqual({ kind: 'Unavailable' });
      expect(readKeyCalls).toBe(0);
    });

    it('SQL障害はUnavailableにし、接続を返す', async () => {
      await pool.query('DROP TABLE group_invitation_recipient_index');

      await expect(readMine()).resolves.toEqual({ kind: 'Unavailable' });
      expect(unavailableSignals).toBe(1);
      expectConnectionsReleased();
    });

    it('Alertの失敗は一覧全体をUNAVAILABLEにし、元の例外を原因に残さない', async () => {
      await save(invite(groupOf(1), other, 1));
      await insertMyIndexRow(groupIdOf(1));
      const service = new MyPendingInvitationQueryService(
        reader,
        {
          reportDeniedIndexHit: () =>
            Promise.reject(new Error(`sink down for ${me.value}`)),
        },
        { now: () => at(5) },
      );

      const failure = await service
        .listMyPendingInvitations({ actorSubject: me })
        .catch((error: unknown) => error);

      expect(failure).toMatchObject({ code: 'UNAVAILABLE' });
      expect(String((failure as Error).message)).not.toContain(me.value);
      expect((failure as Error).cause).toBeUndefined();
    });
  });
});
