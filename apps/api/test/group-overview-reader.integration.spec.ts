import { createHash, randomBytes } from 'node:crypto';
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

import type { GroupPolicyDigestPort } from '../src/group-management/application/group-policy-digest.js';
import {
  CommandFingerprint,
  OperationId,
  type CommitGroupRequest,
} from '../src/group-management/application/group-repository.js';
import {
  GroupOverviewApplicationError,
  GroupOverviewQueryService,
} from '../src/group-management/application/use-cases/get-group-overview.js';
import { actorAccessIndexDigestInput } from '../src/group-management/application/group-policy-digest.js';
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
import { PostgresGroupOverviewReader } from '../src/group-management/infrastructure/postgres/group-overview-reader.js';
import { PostgresGroupStateWriter } from '../src/group-management/infrastructure/postgres/group-state-writer.js';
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
import {
  createTestGroupInvitationRecipientIndexKeys,
  groupInvitationRecipientIndexMigration,
} from './support/group-invitation-recipient-index.js';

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

/** 書込と読取で共有するGroup単位の用途鍵のFake。用途・Group・入力に束縛する。 */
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

const me = ActorSubject.from('overview-358-me');
const owner = ActorSubject.from('overview-358-owner');
const other = ActorSubject.from('overview-358-other');
const groupIdOf = (n: number) =>
  GroupId.from(
    `00000000-0000-4000-8000-${String(358_000 + n).padStart(12, '0')}`,
  );
const participantOf = (n: number) =>
  ParticipantId.from(
    `00000000-0000-4000-9000-${String(358_000 + n).padStart(12, '0')}`,
  );
const invitationOf = (n: number) =>
  InvitationId.from(
    `00000000-0000-4000-a000-${String(358_000 + n).padStart(12, '0')}`,
  );
const closeIntent = CloseIntentId.from('00000000-0000-4000-b000-000000358000');
const at = (day: number): UtcInstant =>
  UtcInstant.from(new Date(Date.UTC(2026, 11, day)));
const NOW = at(5);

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
    operationId: OperationId.from(`operation-358-${group.id.value}`),
    fingerprint: CommandFingerprint.from('fingerprint-358'),
  },
  result: {
    kind: 'GroupCreated',
    groupId: group.id,
    participantId: participantOf(0),
  },
});

/** ownerが12月1日に作ったGroup。ownerの参加時刻が作成時刻になる。 */
const groupOf = (n: number): Group =>
  Group.create({
    id: groupIdOf(n),
    creatorSubject: owner,
    initialParticipantId: participantOf(n * 10),
    createdAt: at(1),
  });

/** 現在Ownerが`target`を招待する。期限は作成の7日後。 */
const invite = (
  group: Group,
  target: ActorSubject,
  invitation: number,
  day = 2,
  issuer: ActorSubject = owner,
): Group =>
  group.inviteParticipant({
    actorSubject: issuer,
    targetSubject: target,
    invitationId: invitationOf(invitation),
    createdAt: at(day),
  }).group;

/** `subject`が招待を受諾してParticipantになる。 */
const accept = (
  group: Group,
  subject: ActorSubject,
  invitation: number,
  participant: number,
  day = 3,
): Group =>
  group.acceptInvitation({
    actorSubject: subject,
    invitationId: invitationOf(invitation),
    participantId: participantOf(participant),
    acceptedAt: at(day),
  }).group;

/** ownerが作り、meが12月3日に参加したGroup。 */
const joinedGroupOf = (n: number): Group =>
  accept(invite(groupOf(n), me, n * 10 + 1), me, n * 10 + 1, n * 10 + 1);

const fenced = (group: Group): Group =>
  (['ExpenseRecording', 'Settlement'] as GroupCloseContext[]).reduce(
    (current, context) =>
      current.recordCloseFenceReceipt({
        kind: 'CloseFenceInstalled',
        groupId: current.id,
        closeIntentId: closeIntent,
        context,
        cutoff: at(4),
        fenceVersion: 1,
        eligible: true,
        completedAt: at(4),
      }).group,
    group,
  );

const closing = (group: Group): Group =>
  group.startClosing({
    actorSubject: owner,
    closeIntentId: closeIntent,
    cutoff: at(4),
  }).group;

describe('PostgresGroupOverviewReader（#358）', () => {
  const admin = new Pool({ connectionString: TEST_DATABASE_URL });
  let sequence = 0;
  let schemaName = '';
  let pool: Pool;
  let writer: PostgresGroupStateWriter;
  let reader: PostgresGroupOverviewReader;
  let readKeyCalls = 0;
  let readKeyFailure = false;
  /** 設定すると、復号の鍵取得（固定版のLockと再照合の後）で読取を止める。 */
  let readKeyGate: { reached: () => void; released: Promise<void> } | null =
    null;
  let accessDigestCalls = 0;
  let accessDigestFailure = false;
  let readerConnectCalls = 0;
  let unavailableSignals = 0;
  let recordId = 0;

  beforeAll(async () => {
    await admin.query('SELECT 1');
  });

  beforeEach(async () => {
    schemaName = `test_issue_358_${process.pid}_${sequence++}`;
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
    readKeyCalls = 0;
    readKeyFailure = false;
    readKeyGate = null;
    accessDigestCalls = 0;
    accessDigestFailure = false;
    readerConnectCalls = 0;
    unavailableSignals = 0;
    recordId = 0;
    const dataKey = importProtectedRecordKey(new Uint8Array(32).fill(58));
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
        async readKey() {
          readKeyCalls += 1;
          if (readKeyGate !== null) {
            readKeyGate.reached();
            await readKeyGate.released;
          }
          return readKeyFailure
            ? { status: 'key-lost' as const }
            : {
                status: 'available' as const,
                key: dataKey,
                lifecycle: 'current' as const,
              };
        },
        async requestRotation() {},
      },
    });
    writer = new PostgresGroupStateWriter({
      codec,
      accessIndexDigests: accessDigests,
      membershipIndexKeys: createTestGroupActorMembershipIndexKeys(),
      recipientIndexKeys: createTestGroupInvitationRecipientIndexKeys(),
      now: () => new Date('2026-12-02T00:00:00.000Z'),
      nextRecordId: () => {
        recordId += 1;
        return `00000000-0000-4000-8000-${String(recordId).padStart(12, '0')}`;
      },
    });
    reader = new PostgresGroupOverviewReader({
      pool: {
        connect: () => {
          readerConnectCalls += 1;
          return pool.connect();
        },
      },
      codec,
      encodeAad: encodeCanonicalAad,
      accessIndexDigests: {
        digest: (input) => {
          accessDigestCalls += 1;
          return accessDigestFailure
            ? Promise.reject(new Error('access key provider down'))
            : accessDigests.digest(input);
        },
      },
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

  const save = async (
    group: Group,
    expectedVersion: number | 'Absent' = 'Absent',
  ) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await persistWith(client, group, expectedVersion);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  };

  /** Clockを固定し、Alertを記録するUse Caseを実Readerで組み立てる。 */
  const serviceWith = (alerts: string[] = []) =>
    new GroupOverviewQueryService(
      reader,
      {
        reportDeniedIndexHit: ({ groupId }) => {
          alerts.push(groupId.value);
          return Promise.resolve();
        },
      },
      { now: () => NOW },
    );

  const overviewOf = (
    actorSubject: ActorSubject,
    groupId: GroupId,
    alerts: string[] = [],
  ) => serviceWith(alerts).getGroupOverview({ actorSubject, groupId });

  /** 参加者一覧を比較できる値へ写す。 */
  const participantsOf = (overview: Awaited<ReturnType<typeof overviewOf>>) =>
    overview.activeParticipants.map(({ participantId, ...rest }) => ({
      participantId: participantId.value,
      ...rest,
    }));

  const failureOf = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error('expected the overview to fail');
      },
      (error: unknown) => error as GroupOverviewApplicationError,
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
   * 読取が失敗した後、対象GroupのLockが残っていないことを、Poolを通さない別Sessionの
   * `FOR UPDATE NOWAIT`で確かめる。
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

  /** 索引の不整合を再現するため、閲覧者のaccess索引行を直接書く。 */
  const insertAccessIndexRow = async (
    groupId: GroupId,
    subject: ActorSubject,
  ) => {
    const { digest, digestKeyVersion } = await accessDigests.digest(
      actorAccessIndexDigestInput(groupId, subject),
    );
    await pool.query(
      `INSERT INTO group_actor_access_index
         (group_id, actor_digest, digest_key_version, created_at, updated_at)
       VALUES ($1, $2, $3, now(), now())`,
      [groupId.value, Buffer.from(digest), digestKeyVersion],
    );
  };

  /** 業務状態（Groupの保存行と索引）の写し。読取の前後比較に使う。 */
  const storedState = async () => ({
    groups: (
      await pool.query(
        `SELECT group_id, aggregate_version, access_policy_version,
                encode(sha256(convert_to(row_to_json(g)::text, 'UTF8')), 'hex') AS row_hash
           FROM group_aggregate_record g ORDER BY group_id`,
      )
    ).rows,
    access: (
      await pool.query(
        `SELECT group_id, encode(actor_digest, 'hex') AS digest, digest_key_version, updated_at
           FROM group_actor_access_index ORDER BY group_id, actor_digest`,
      )
    ).rows,
  });

  describe('索引のmissと存在非開示（GO-INV-1、GO-FAIL-1）', () => {
    it.each([
      ['存在しないGroup', groupIdOf(9)],
      ['自分が在籍しない他人のGroup', groupIdOf(1)],
      ['自分宛てのPendingがあるだけの非在籍Group', groupIdOf(2)],
      ['自分が退出したGroup', groupIdOf(3)],
      [
        '自分が在籍しないArchivedのGroup（ownerAtArchiveでない元参加者）',
        groupIdOf(4),
      ],
    ])(
      '%sは、Lockも復号もせずに区別しないNOT_FOUNDを返す',
      async (_, groupId) => {
        await save(invite(groupOf(1), other, 11));
        await save(invite(groupOf(2), me, 21));
        const joined = joinedGroupOf(3);
        await save(joined);
        await save(
          joined.leave({
            actorSubject: me,
            participantId: participantOf(31),
            leftAt: at(4),
          }).group,
          1,
        );
        const archivedBase = joinedGroupOf(4);
        await save(archivedBase);
        await save(
          fenced(closing(archivedBase)).archive({
            actorSubject: owner,
            closeIntentId: closeIntent,
            archivedAt: at(4),
          }).group,
          1,
        );
        // 自分が在籍する別Groupがあっても、対象Groupの索引にはhitしない。
        await save(joinedGroupOf(5));
        readKeyCalls = 0;
        const alerts: string[] = [];

        await expect(
          reader.readForViewer({ groupId, actorSubject: me }),
        ).resolves.toEqual({ kind: 'NotIndexed' });
        const failure = await failureOf(overviewOf(me, groupId, alerts));

        expect(failure).toBeInstanceOf(GroupOverviewApplicationError);
        expect(failure.code).toBe('NOT_FOUND');
        expect(readKeyCalls).toBe(0);
        expect(alerts).toEqual([]);
        expect(unavailableSignals).toBe(0);
        expectConnectionsReleased();
      },
    );

    it('索引missの読取は、他の接続がGroupを固定していてもLockを待たずにNotIndexedを返す', async () => {
      await save(invite(groupOf(1), other, 11));
      const holder = await lockGroup(groupIdOf(1));
      try {
        const outcome = await Promise.race([
          reader.readForViewer({ groupId: groupIdOf(1), actorSubject: me }),
          new Promise<'waited'>((resolveWait) =>
            setTimeout(() => resolveWait('waited'), 2_000),
          ),
        ]);

        expect(outcome).toEqual({ kind: 'NotIndexed' });
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
    });

    it('存在しないGroupと権限外のGroupで、同じcodeとmessageを返す', async () => {
      await save(groupOf(1));

      const absent = await failureOf(overviewOf(me, groupIdOf(9)));
      const forbidden = await failureOf(overviewOf(me, groupIdOf(1)));

      expect([absent.code, absent.message]).toEqual([
        forbidden.code,
        forbidden.message,
      ]);
    });
  });

  describe('対象者へ固定版の要約とOwner向け一覧を返す（GO-POST-1、GO-POST-2、GO-INV-2、GO-INV-3）', () => {
    it('現在Ownerには7項目と保存済みの版、期限前のPendingだけを返す', async () => {
      let group = invite(groupOf(1), other, 11, 2);
      group = invite(group, me, 12, 3);
      group = group.cancelInvitation({
        actorSubject: owner,
        invitationId: invitationOf(12),
        cancelledAt: at(4),
      }).group;
      group = invite(group, ActorSubject.from('overview-358-third'), 13, 4);
      await save(group);
      const stored = await pool.query<{ aggregate_version: string }>(
        'SELECT aggregate_version FROM group_aggregate_record WHERE group_id = $1',
        [groupIdOf(1).value],
      );

      const overview = await overviewOf(owner, groupIdOf(1));

      expect(overview.version).toBe(Number(stored.rows[0]?.aggregate_version));
      expect({
        groupId: overview.groupId.value,
        lifecycle: overview.lifecycle,
        myRole: overview.myRole,
        activeParticipantCount: overview.activeParticipantCount,
        createdAt: overview.createdAt.value,
        joinedAt: overview.joinedAt.value,
        deleteEligibleAt: overview.deleteEligibleAt,
      }).toEqual({
        groupId: groupIdOf(1).value,
        lifecycle: 'Active',
        myRole: 'Owner',
        activeParticipantCount: 1,
        createdAt: at(1).value,
        joinedAt: at(1).value,
        deleteEligibleAt: null,
      });
      expect(
        overview.pendingInvitations?.items.map((item) => ({
          invitationId: item.invitationId.value,
          invitedAt: item.invitedAt.value,
          expiresAt: item.expiresAt.value,
        })),
      ).toEqual([
        {
          invitationId: invitationOf(13).value,
          invitedAt: at(4).value,
          expiresAt: at(11).value,
        },
        {
          invitationId: invitationOf(11).value,
          invitedAt: at(2).value,
          expiresAt: at(9).value,
        },
      ]);
      expect(overview.pendingInvitations?.hasMore).toBe(false);
    });

    it('Ownerでない参加者には、同じ固定版の要約を一覧なしで返す', async () => {
      await save(invite(joinedGroupOf(1), other, 12));

      const overview = await overviewOf(me, groupIdOf(1));

      expect(overview).toMatchObject({
        lifecycle: 'Active',
        myRole: 'Participant',
        activeParticipantCount: 2,
        pendingInvitations: null,
        version: 1,
      });
      expect(overview.joinedAt.value).toBe(at(3).value);
      expect(participantsOf(overview)).toEqual([
        {
          participantId: participantOf(10).value,
          joinOrder: 1,
          isMe: false,
          isOwner: true,
        },
        {
          participantId: participantOf(11).value,
          joinOrder: 2,
          isMe: true,
          isOwner: false,
        },
      ]);
    });

    it('退出後に再参加した人は、保存したGroupから新しい参加者として1件だけ返す', async () => {
      const left = joinedGroupOf(1).leave({
        actorSubject: me,
        participantId: participantOf(11),
        leftAt: at(3),
      }).group;
      await save(accept(invite(left, me, 12, 3), me, 12, 12, 4));

      const overview = await overviewOf(owner, groupIdOf(1));

      expect(overview.activeParticipantCount).toBe(2);
      expect(participantsOf(overview)).toEqual([
        {
          participantId: participantOf(10).value,
          joinOrder: 1,
          isMe: true,
          isOwner: true,
        },
        {
          participantId: participantOf(12).value,
          joinOrder: 3,
          isMe: false,
          isOwner: false,
        },
      ]);
    });

    it('Closing中は現在Ownerにも一覧を返さない', async () => {
      const base = invite(groupOf(1), other, 11);
      await save(base);
      await save(closing(base), 1);

      await expect(overviewOf(owner, groupIdOf(1))).resolves.toMatchObject({
        lifecycle: 'Closing',
        myRole: 'Owner',
        pendingInvitations: null,
        version: 2,
      });
    });

    it('ArchivedのGroupはownerAtArchiveにだけ削除可能時刻と一緒に返す', async () => {
      const base = joinedGroupOf(1);
      await save(base);
      const archived = fenced(closing(base)).archive({
        actorSubject: owner,
        closeIntentId: closeIntent,
        archivedAt: at(4),
      }).group;
      await save(archived, 1);

      const overview = await overviewOf(owner, groupIdOf(1));

      expect(overview).toMatchObject({
        lifecycle: 'Archived',
        myRole: 'Owner',
        pendingInvitations: null,
      });
      expect(overview.deleteEligibleAt?.value).toBe(
        archived.deleteEligibleAt?.value,
      );
      expect(participantsOf(overview)).toEqual([
        {
          participantId: participantOf(10).value,
          joinOrder: 1,
          isMe: true,
          isOwner: true,
        },
        {
          participantId: participantOf(11).value,
          joinOrder: 2,
          isMe: false,
          isOwner: false,
        },
      ]);
      await expect(
        failureOf(overviewOf(me, groupIdOf(1))),
      ).resolves.toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  describe('Lockと索引の再照合（GO-INV-2、GO-FAIL-2）', () => {
    it('Lock待ちの間に自分が退出したら、復号もAlertもせずにNOT_FOUNDを返す', async () => {
      const joined = joinedGroupOf(1);
      await save(joined);
      readKeyCalls = 0;
      const alerts: string[] = [];

      const holder = await lockGroup(groupIdOf(1));
      try {
        const { pending } = await startWhileLocked(holder, () =>
          failureOf(overviewOf(me, groupIdOf(1), alerts)),
        );
        await persistWith(
          holder,
          joined.leave({
            actorSubject: me,
            participantId: participantOf(11),
            leftAt: at(4),
          }).group,
          1,
        );
        await holder.query('COMMIT');

        await expect(pending).resolves.toMatchObject({ code: 'NOT_FOUND' });
        expect(alerts).toEqual([]);
        expect(readKeyCalls).toBe(0);
      } finally {
        holder.release();
      }
    });

    it('Lock待ちの間にGroupが削除されたら、復号せずにNotIndexedを返す', async () => {
      await save(joinedGroupOf(1));
      readKeyCalls = 0;

      const holder = await pool.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(
          'DELETE FROM group_aggregate_record WHERE group_id = $1',
          [groupIdOf(1).value],
        );
        const { pending } = await startWhileLocked(holder, () =>
          reader.readForViewer({ groupId: groupIdOf(1), actorSubject: me }),
        );
        await holder.query('COMMIT');

        await expect(pending).resolves.toEqual({ kind: 'NotIndexed' });
        expect(readKeyCalls).toBe(0);
      } finally {
        holder.release();
      }
    });

    it('Lock待ちの間に招待が増えたら、commit後の版と増えた招待を同じ固定版から返す', async () => {
      const created = invite(groupOf(1), other, 11, 2);
      await save(created);

      const holder = await lockGroup(groupIdOf(1));
      try {
        const { pending } = await startWhileLocked(holder, () =>
          overviewOf(owner, groupIdOf(1)),
        );
        await persistWith(holder, invite(created, me, 12, 3), 1);
        await holder.query('COMMIT');

        const overview = await pending;
        expect(overview.version).toBe(2);
        expect(
          overview.pendingInvitations?.items.map(
            ({ invitationId }) => invitationId.value,
          ),
        ).toEqual([invitationOf(12).value, invitationOf(11).value]);
      } finally {
        holder.release();
      }
    });

    it('読取が先に版を固定したら、後の変更は読取のcommitまで待ち、読取は旧版を返す', async () => {
      const created = invite(groupOf(1), other, 11, 2);
      await save(created);
      let reached!: () => void;
      const atDecrypt = new Promise<void>((resolveReached) => {
        reached = resolveReached;
      });
      let release!: () => void;
      readKeyGate = {
        reached,
        released: new Promise<void>((resolveReleased) => {
          release = resolveReleased;
        }),
      };

      const pending = overviewOf(owner, groupIdOf(1));
      await atDecrypt;
      const writerClient = await pool.connect();
      let writing: Promise<unknown> | undefined;
      let committed = false;
      try {
        const writerPid = (
          await writerClient.query<{ pid: number }>(
            'SELECT pg_backend_pid() AS pid',
          )
        ).rows[0].pid;
        await writerClient.query('BEGIN');
        writing = persistWith(writerClient, invite(created, me, 12, 3), 1);
        let blocked = false;
        for (let attempt = 0; attempt < 200 && !blocked; attempt += 1) {
          const waiting = await admin.query<{ blocked: boolean }>(
            'SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked',
            [writerPid],
          );
          blocked = waiting.rows[0]?.blocked === true;
          if (!blocked) {
            await new Promise((resolveWait) => setTimeout(resolveWait, 10));
          }
        }
        expect(blocked).toBe(true);
        readKeyGate = null;
        release();

        const overview = await pending;
        expect(overview.version).toBe(1);
        expect(
          overview.pendingInvitations?.items.map(
            ({ invitationId }) => invitationId.value,
          ),
        ).toEqual([invitationOf(11).value]);
        await writing;
        await writerClient.query('COMMIT');
        committed = true;
      } finally {
        // 途中で失敗しても、読取を鍵Gateで止めたままにせず、書込のTransactionも残さない。
        readKeyGate = null;
        release();
        await pending.catch(() => undefined);
        await writing?.catch(() => undefined);
        if (!committed) {
          await writerClient.query('ROLLBACK').catch(() => undefined);
        }
        writerClient.release();
      }
      await expect(overviewOf(owner, groupIdOf(1))).resolves.toMatchObject({
        version: 2,
      });
    });
  });

  describe('索引の不整合はgroupIdだけを通知する（GO-FAIL-2）', () => {
    it('索引行が残るのに自分が対象者でなければ、groupIdだけをAlertしてNOT_FOUNDを返す', async () => {
      await save(invite(groupOf(1), me, 11));
      await insertAccessIndexRow(groupIdOf(1), me);
      const alerts: string[] = [];

      const failure = await failureOf(overviewOf(me, groupIdOf(1), alerts));
      const absent = await failureOf(overviewOf(me, groupIdOf(9)));

      expect(failure.code).toBe('NOT_FOUND');
      expect(failure.message).toBe(absent.message);
      expect(alerts).toEqual([groupIdOf(1).value]);
      expectConnectionsReleased();
    });
  });

  describe('業務状態を変えない（GO-INV-4）', () => {
    it('Owner・参加者・索引missの読取の前後で、Groupの保存行と索引が変わらない', async () => {
      await save(invite(joinedGroupOf(1), other, 12));
      await save(groupOf(2));
      const before = await storedState();

      await overviewOf(owner, groupIdOf(1));
      await overviewOf(me, groupIdOf(1));
      await failureOf(overviewOf(me, groupIdOf(2)));

      expect(await storedState()).toEqual(before);
    });
  });

  describe('障害は全体を失敗にする（GO-FAIL-3）', () => {
    it('access索引の鍵の失敗では業務接続を取らず、復号もせずにUNAVAILABLEを返す', async () => {
      await save(joinedGroupOf(1));
      accessDigestFailure = true;
      readKeyCalls = 0;

      await expect(
        failureOf(overviewOf(me, groupIdOf(1))),
      ).resolves.toMatchObject({ code: 'UNAVAILABLE' });
      expect(accessDigestCalls).toBe(1);
      expect(readerConnectCalls).toBe(0);
      expect(readKeyCalls).toBe(0);
      expect(unavailableSignals).toBe(1);
    });

    it('復号鍵を得られなければUNAVAILABLEにし、Lockを残さない', async () => {
      await save(joinedGroupOf(1));
      readKeyFailure = true;

      await expect(
        failureOf(overviewOf(me, groupIdOf(1))),
      ).resolves.toMatchObject({ code: 'UNAVAILABLE' });
      expect(unavailableSignals).toBe(1);
      expectConnectionsReleased();
      await expectNoLockLeft(groupIdOf(1));
    });

    it('保存行の版を書き換えたGroupはUNAVAILABLEにし、Lockを残さない', async () => {
      await save(joinedGroupOf(1));
      await pool.query(
        'UPDATE group_aggregate_record SET aggregate_version = aggregate_version + 1 WHERE group_id = $1',
        [groupIdOf(1).value],
      );

      await expect(
        reader.readForViewer({ groupId: groupIdOf(1), actorSubject: me }),
      ).resolves.toEqual({ kind: 'Unavailable' });
      expectConnectionsReleased();
      await expectNoLockLeft(groupIdOf(1));
    });

    it('SQL障害はUnavailableにし、接続を返す', async () => {
      await pool.query('DROP TABLE group_actor_access_index');

      await expect(
        reader.readForViewer({ groupId: groupIdOf(1), actorSubject: me }),
      ).resolves.toEqual({ kind: 'Unavailable' });
      expect(unavailableSignals).toBe(1);
      expectConnectionsReleased();
    });

    it('Alertの失敗はUNAVAILABLEにし、元の例外を原因に残さない', async () => {
      await save(groupOf(1));
      await insertAccessIndexRow(groupIdOf(1), me);
      const service = new GroupOverviewQueryService(
        reader,
        {
          reportDeniedIndexHit: () =>
            Promise.reject(new Error(`sink down for ${me.value}`)),
        },
        { now: () => NOW },
      );

      const failure = await failureOf(
        service.getGroupOverview({ actorSubject: me, groupId: groupIdOf(1) }),
      );

      expect(failure.code).toBe('UNAVAILABLE');
      expect(failure.message).not.toContain(me.value);
      expect(failure.cause).toBeUndefined();
      await expectNoLockLeft(groupIdOf(1));
    });
  });
});
