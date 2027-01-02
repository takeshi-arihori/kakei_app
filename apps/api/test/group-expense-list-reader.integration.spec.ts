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

import type { ExpenseDetailViewingMembershipPort } from '../src/expense-recording/application/expense-detail-viewing-membership-port.js';
import type { ExpenseViewingMembershipPort } from '../src/expense-recording/application/expense-viewing-membership-port.js';
import {
  GetGroupExpenseApplicationError,
  GetGroupExpenseService,
} from '../src/expense-recording/application/use-cases/get-group-expense.js';
import {
  ListGroupExpensesApplicationError,
  ListGroupExpensesService,
  type GroupExpenseList,
} from '../src/expense-recording/application/use-cases/list-group-expenses.js';
import { GroupExpense } from '../src/expense-recording/domain/group-expense.js';
import {
  sealExpenseRecord,
  sealRevisedExpenseRecord,
  type ProtectedExpenseRecord,
} from '../src/expense-recording/infrastructure/expense-record-protection.js';
import type { ExpenseSqlQuery } from '../src/expense-recording/infrastructure/postgres/expense-viewing-transaction.js';
import {
  PostgresGroupExpenseDetailReader,
  type GroupExpenseDetailUnavailableSignal,
} from '../src/expense-recording/infrastructure/postgres/postgres-group-expense-detail-reader.js';
import {
  PostgresGroupExpenseListReader,
  type GroupExpenseListUnavailableSignal,
} from '../src/expense-recording/infrastructure/postgres/postgres-group-expense-list-reader.js';
import type { GroupPolicyDigestPort } from '../src/group-management/application/group-policy-digest.js';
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
import {
  PostgresExpenseDetailViewingMembership,
  PostgresExpenseViewingMembership,
} from '../src/group-management/infrastructure/postgres/expense-membership-confirmation.js';
import { PostgresGroupStateWriter } from '../src/group-management/infrastructure/postgres/group-state-writer.js';
import { applySqlMigrations } from '../src/group-management/infrastructure/postgres/sql-migration.js';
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

const migration = async (version: number, path: string) => ({
  version,
  name: path,
  sql: await readFile(
    resolve(import.meta.dirname, `../migrations/${path}.sql`),
    'utf8',
  ),
});

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(386_000 + n).padStart(12, '0')}`;
const at = (day: number) => UtcInstant.from(new Date(Date.UTC(2026, 11, day)));
const owner = ActorSubject.from('expense-386-owner');
const me = ActorSubject.from('expense-386-me');
const other = ActorSubject.from('expense-386-other');
const groupId = GroupId.from(uuid(1));
const anotherGroupId = uuid(2);
const closeIntentId = CloseIntentId.from(uuid(3));

const invite = (group: Group, target: ActorSubject, n: number): Group =>
  group.inviteParticipant({
    actorSubject: owner,
    targetSubject: target,
    invitationId: InvitationId.from(uuid(100 + n)),
    createdAt: at(1),
  }).group;
const alone = Group.create({
  id: groupId,
  creatorSubject: owner,
  initialParticipantId: ParticipantId.from(uuid(11)),
  createdAt: at(1),
});
/** ownerとmeがActiveで、otherは招待中のGroup。meは12月2日に参加した。 */
const joined = invite(
  invite(alone, me, 2).acceptInvitation({
    actorSubject: me,
    invitationId: InvitationId.from(uuid(102)),
    participantId: ParticipantId.from(uuid(12)),
    acceptedAt: at(2),
  }).group,
  other,
  3,
);
const left = joined.leave({
  actorSubject: me,
  participantId: ParticipantId.from(uuid(12)),
  leftAt: at(3),
}).group;
const closing = joined.startClosing({
  actorSubject: owner,
  closeIntentId,
  cutoff: at(3),
}).group;
const archived = (['ExpenseRecording', 'Settlement'] as GroupCloseContext[])
  .reduce(
    (group, context) =>
      group.recordCloseFenceReceipt({
        kind: 'CloseFenceInstalled',
        groupId,
        closeIntentId,
        context,
        cutoff: at(3),
        fenceVersion: 1,
        eligible: true,
        completedAt: at(3),
      }).group,
    closing,
  )
  .archive({ actorSubject: owner, closeIntentId, archivedAt: at(4) }).group;

/** 支出1件の並びのKey。`n`の昇順がIDの昇順になる。 */
type Seed = Readonly<{ n: number; registeredAt: string; group?: string }>;
const expenseIdOf = (n: number) => uuid(1_000 + n);
const seedAt = (n: number, second: number): Seed => ({
  n,
  registeredAt: new Date(Date.UTC(2026, 11, 1, 0, 0, second)).toISOString(),
});
/** `n`が大きいほど新しい、時刻の重ならない支出。 */
const seeds = (count: number): Seed[] =>
  Array.from({ length: count }, (_, n) => seedAt(n, n));
const newestFirst = (list: readonly Seed[]): string[] =>
  [...list]
    .sort((a, b) =>
      a.registeredAt === b.registeredAt
        ? a.n - b.n
        : a.registeredAt < b.registeredAt
          ? 1
          : -1,
    )
    .map(({ n }) => expenseIdOf(n));
const idsOf = (list: GroupExpenseList) =>
  list.items.map(({ expenseId }) => expenseId);

describe('Groupの支出の一覧（#386）と1件の詳細（#431）の読取', () => {
  const admin = new Pool({ connectionString: TEST_DATABASE_URL });
  let sequence = 0;
  let schemaName = '';
  let pool: Pool;
  /** 既定の分離levelを変えた、読取専用のPool。明示した指定が勝つことも確かめる。 */
  let readerPool: Pool;
  let writer: PostgresGroupStateWriter;
  // Expense RecordingのPortとしてそのまま使えることを、型検査と実行の両方で確かめる。
  let membership: ExpenseViewingMembershipPort<ExpenseSqlQuery>;
  let service: ListGroupExpensesService<ExpenseSqlQuery>;
  let detailMembership: ExpenseDetailViewingMembershipPort<ExpenseSqlQuery>;
  /** 読取の間に起きたことの順序。SQLは先頭の語と対象の表で表す。 */
  let events: string[] = [];
  let signals: (
    GroupExpenseListUnavailableSignal | GroupExpenseDetailUnavailableSignal
  )[] = [];
  let groupKeyLost = false;
  let notificationFails = false;
  /** SQLを実行する前に失敗させる。 */
  let failBefore: (sql: string) => boolean = () => false;
  /** 最後に貸し出した実際の接続。 */
  let checkedOut: PoolClient | undefined;

  const accessDigests: GroupPolicyDigestPort = {
    digest: (input) => {
      events.push('digest');
      return Promise.resolve({
        digest: importPurposeSeparatedDigest(
          createHash('sha256')
            .update(input.purpose)
            .update(input.groupId)
            .update(input.canonicalInput)
            .digest(),
        ),
        digestKeyVersion: 'test-access-v1',
      });
    },
  };

  const codecOf = (fill: number, onRead: () => boolean) => {
    const key = importProtectedRecordKey(new Uint8Array(32).fill(fill));
    let sealCount = 0n;
    return createProtectedRecordCodec({
      keyPort: {
        allocateForSeal: () =>
          Promise.resolve({
            status: 'allocated' as const,
            key,
            keyVersion: 'test-data-v1',
            nonce: randomBytes(12),
            sealCount: (sealCount += 1n),
          }),
        readKey: () =>
          Promise.resolve(
            onRead()
              ? {
                  status: 'available' as const,
                  key,
                  lifecycle: 'current' as const,
                }
              : { status: 'key-lost' as const },
          ),
        requestRotation: () => Promise.resolve(),
      },
    });
  };
  const groupCodec = codecOf(83, () => !groupKeyLost);
  const expenseCodec = codecOf(86, () => {
    events.push('decrypt');
    return true;
  });

  const describeSql = (sql: string): string => {
    const text = sql.trim();
    if (!text.startsWith('SELECT')) return text;
    return text.includes('expense_aggregate_record') ? 'expense' : 'group';
  };

  /** 実際の接続を包み、発行したSQLと解放の仕方を記録する。 */
  const observedPool = {
    connect: async (): Promise<PoolClient> => {
      events.push('connect');
      const client = await readerPool.connect();
      checkedOut = client;
      return {
        query: (sql: string, values?: unknown[]) => {
          events.push(describeSql(sql));
          return failBefore(sql)
            ? Promise.reject(new Error(`sql failure ${me.value}`))
            : client.query(sql, values);
        },
        on: client.on.bind(client),
        off: client.off.bind(client),
        release: (destroy?: boolean) => {
          events.push(destroy ? 'destroy' : 'release');
          client.release(destroy);
        },
      } as unknown as PoolClient;
    },
  };

  const readerOptions = {
    pool: observedPool,
    codec: expenseCodec,
    onUnavailable: (signal: (typeof signals)[number]) => {
      signals.push(signal);
      if (notificationFails) throw new Error('notification failure');
    },
  };
  const reader = new PostgresGroupExpenseListReader(readerOptions);
  const detailReader = new PostgresGroupExpenseDetailReader(readerOptions);

  beforeAll(async () => {
    await admin.query('SELECT 1');
  });

  beforeEach(async () => {
    schemaName = `test_issue_386_${process.pid}_${sequence++}`;
    await admin.query(`CREATE SCHEMA ${schemaName}`);
    const options = `-c search_path=${schemaName}`;
    const setup = new Client({ connectionString: TEST_DATABASE_URL, options });
    await setup.connect();
    try {
      await applySqlMigrations(setup, [
        await migration(1, 'group-management/0001_group_management_storage'),
        await migration(2, 'group-management/0002_group_locator_v2'),
        await groupActorMembershipIndexMigration(),
        await groupInvitationRecipientIndexMigration(),
        await migration(15, 'expense-recording/0015_expense_recording_storage'),
        await migration(16, 'expense-recording/0016_expense_operation_records'),
        await migration(
          17,
          'expense-recording/0017_expense_settlement_selectable',
        ),
      ]);
    } finally {
      await setup.end();
    }
    pool = new Pool({ connectionString: TEST_DATABASE_URL, options });
    readerPool = new Pool({
      connectionString: TEST_DATABASE_URL,
      options: `${options} -c default_transaction_isolation=serializable`,
    });
    let recordId = 100_000;
    writer = new PostgresGroupStateWriter({
      codec: groupCodec,
      accessIndexDigests: accessDigests,
      membershipIndexKeys: createTestGroupActorMembershipIndexKeys(),
      recipientIndexKeys: createTestGroupInvitationRecipientIndexKeys(),
      now: () => new Date('2026-12-02T00:00:00.000Z'),
      nextRecordId: () => uuid((recordId += 1)),
    });
    const membershipDependencies = {
      codec: groupCodec,
      encodeAad: encodeCanonicalAad,
      accessIndexDigests: accessDigests,
      onDeniedIndexHit: () => {
        throw new Error('unexpected denied index hit');
      },
    };
    membership = new PostgresExpenseViewingMembership(membershipDependencies);
    detailMembership = new PostgresExpenseDetailViewingMembership(
      membershipDependencies,
    );
    service = new ListGroupExpensesService(reader, membership);
    signals = [];
    groupKeyLost = false;
    notificationFails = false;
    failBefore = () => false;
  });

  afterEach(async () => {
    await readerPool.end();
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
    const outcome = await writer.persist(client, {
      group,
      expectedVersion,
      stateChanged: true,
      membershipChanges: [],
      invitationChanges: [],
      groupCloseChanges: [],
      result: {
        kind: 'GroupCreated',
        groupId,
        participantId: ParticipantId.from(uuid(11)),
      },
    });
    expect(outcome.kind).toBe('Committed');
  };

  const inTransaction = async <T>(
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      return await work(client);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  };

  const saveGroups = async (...groups: Group[]) => {
    for (const [index, group] of groups.entries()) {
      await inTransaction(async (client) => {
        await persistWith(client, group, index === 0 ? 'Absent' : index);
        await client.query('COMMIT');
      });
    }
  };

  const insert = (record: ProtectedExpenseRecord) =>
    pool.query(
      `INSERT INTO expense_aggregate_record (
         expense_id, group_id, aggregate_version, envelope_version,
         algorithm_id, schema_version, key_version, ciphertext, nonce,
         authentication_tag, created_at, settlement_selectable
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        record.expenseId,
        record.groupId,
        record.aggregateVersion,
        record.envelopeVersion,
        record.algorithmId,
        record.schemaVersion,
        record.keyVersion,
        record.ciphertext,
        record.nonce,
        record.authenticationTag,
        record.createdAt,
        record.settlementSelectable,
      ],
    );

  /** 参加者は現在のGroupと無関係な登録時の値にし、保存した値から作ることを確かめる。 */
  const expenseOf = ({ n, group }: Seed, registrant = owner) =>
    GroupExpense.register({
      id: expenseIdOf(n),
      groupId: group ?? groupId.value,
      sourceOwnerSubject: registrant.value,
      occurredOn: '2026-11-30',
      amount: 1_000 + n,
      description: `test-description-${n}`,
      payerParticipantId: uuid(24),
      participants: [
        { participantId: uuid(24), joinOrder: 4, percentage: 70 },
        { participantId: uuid(21), joinOrder: 1, percentage: 30 },
      ],
    });

  const saveExpenses = async (list: readonly Seed[], registrant = owner) => {
    for (const seed of list) {
      await insert(
        await sealExpenseRecord(expenseCodec, {
          expense: expenseOf(seed, registrant),
          registeredAt: seed.registeredAt,
        }),
      );
    }
  };

  const change = (expense: GroupExpense, day: number) => ({
    actor: {
      subject: owner.value,
      participantId: uuid(11),
      joinOrder: 1,
      isCurrentOwner: true,
    },
    at: new Date(Date.UTC(2026, 11, day)),
    expectedVersion: expense.version,
    reason: `test-reason-${expense.version}`,
  });
  const corrected = (expense: GroupExpense) =>
    expense.correctBeforeSettlement({
      ...change(expense, 2),
      occurredOn: '2026-11-29',
      amount: 5_000,
      description: null,
      payerParticipantId: uuid(21),
      percentages: [
        { participantId: uuid(21), percentage: 50 },
        { participantId: uuid(24), percentage: 50 },
      ],
    });
  const cancelled = (expense: GroupExpense) =>
    expense.cancelBeforeSettlement(change(expense, 3));
  /** 保存Adapter（#430）を使わず、変更後の行を直接保存する。 */
  const saveRevised = async (
    seed: Seed,
    revise: (expense: GroupExpense) => GroupExpense,
  ) =>
    insert(
      await sealRevisedExpenseRecord(expenseCodec, {
        expense: revise(expenseOf(seed)),
        registeredAt: seed.registeredAt,
      }),
    );

  const list = (after?: string, actor = me) => {
    events = [];
    return service.list({
      actorSubject: actor.value,
      groupId: groupId.value,
      after,
    });
  };
  const failureOf = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ListGroupExpensesApplicationError);
    return error as ListGroupExpensesApplicationError;
  };
  const lockGroup = (client: PoolClient) =>
    client.query(
      'SELECT 1 FROM group_aggregate_record WHERE group_id = $1 FOR UPDATE NOWAIT',
      [groupId.value],
    );

  describe('並びと続き', () => {
    it.each([
      [0, 0, false],
      [20, 20, false],
      [21, 20, true],
    ])(
      '支出が%i件なら、新しい順に%i件を返し、続きの有無は%s',
      async (count, returned, hasMore) => {
        await saveGroups(joined);
        await saveExpenses(seeds(count));

        const page = await list();

        expect(idsOf(page)).toEqual(
          newestFirst(seeds(count)).slice(0, returned),
        );
        expect(page.hasMore).toBe(hasMore);
      },
    );

    it('同時刻の支出が境界をまたいでも、最後まで重複も漏れもなく読める', async () => {
      await saveGroups(joined);
      // 5件ずつ同時刻にし、20件目と40件目の前後が同時刻になるようにずらす。保存はIDとも時刻とも違う順。
      const all = Array.from({ length: 43 }, (_, i) => (i * 17) % 43).map((n) =>
        seedAt(n, Math.floor((n + 4) / 5)),
      );
      await saveExpenses(all);
      const expected = newestFirst(all);
      const times = new Map(
        all.map((s) => [expenseIdOf(s.n), s.registeredAt] as const),
      );
      for (const last of [19, 39]) {
        expect(times.get(expected[last])).toBe(times.get(expected[last + 1]));
      }

      const first = await list();
      const second = await list(idsOf(first).at(-1));
      const third = await list(idsOf(second).at(-1));

      expect([first, second, third].map(idsOf)).toEqual([
        expected.slice(0, 20),
        expected.slice(20, 40),
        expected.slice(40),
      ]);
      expect([first, second, third].map(({ hasMore }) => hasMore)).toEqual([
        true,
        true,
        false,
      ]);
      expect(idsOf(await list(expected.at(-1)))).toEqual([]);
    });

    it('保存した値のまま返し、別のGroupの支出を混ぜない', async () => {
      await saveGroups(joined);
      await saveExpenses([
        seedAt(1, 1),
        { ...seedAt(2, 2), group: anotherGroupId },
      ]);

      await expect(list()).resolves.toStrictEqual({
        items: [
          {
            expenseId: expenseIdOf(1),
            occurredOn: '2026-11-30',
            registeredAt: '2026-12-01T00:00:01.000Z',
            amount: 1001,
            description: 'test-description-1',
            payer: { participantId: uuid(24), joinOrder: 4 },
            allocations: [
              {
                participant: { participantId: uuid(21), joinOrder: 1 },
                percentage: 30,
                burden: 300,
              },
              {
                participant: { participantId: uuid(24), joinOrder: 4 },
                percentage: 70,
                burden: 701,
              },
            ],
            status: 'Registered',
            isCorrected: false,
          },
        ],
        hasMore: false,
      });
    });

    it('訂正・取消した支出は、登録順の位置のまま、現在の内容と状態を返す', async () => {
      await saveGroups(joined);
      await saveExpenses([seedAt(1, 1), seedAt(4, 4)]);
      await saveRevised(seedAt(2, 2), corrected);
      await saveRevised(seedAt(3, 3), (expense) =>
        cancelled(corrected(expense)),
      );

      const { items } = await list();

      expect(
        items.map(({ expenseId, amount, status, isCorrected }) => [
          expenseId,
          amount,
          status,
          isCorrected,
        ]),
      ).toEqual([
        [expenseIdOf(4), 1_004, 'Registered', false],
        [expenseIdOf(3), 5_000, 'Cancelled', true],
        [expenseIdOf(2), 5_000, 'Registered', true],
        [expenseIdOf(1), 1_001, 'Registered', false],
      ]);
    });

    it('別のGroupの支出も存在しない支出も、同じINVALID_INPUTにして何も復号しない', async () => {
      await saveGroups(joined);
      await saveExpenses([
        seedAt(1, 1),
        { ...seedAt(2, 2), group: anotherGroupId },
      ]);

      const foreign = await failureOf(list(expenseIdOf(2)));
      expect(events).not.toContain('decrypt');
      const missing = await failureOf(list(expenseIdOf(99)));

      expect(foreign.code).toBe('INVALID_INPUT');
      expect(missing).toEqual(foreign);
      expect(signals).toEqual([]);
    });
  });

  describe('閲覧の可否', () => {
    it.each<[string, Group[], ActorSubject]>([
      ['Active参加者（参加前の支出）', [joined], me],
      ['Closing中の参加者', [joined, closing], me],
      ['ArchivedのownerAtArchive', [joined, archived], owner],
    ])('%sは支出を見られる', async (_, groups, actor) => {
      await saveGroups(...groups);
      await saveExpenses([seedAt(1, 1)]);

      expect(idsOf(await list(undefined, actor))).toEqual([expenseIdOf(1)]);
    });

    it.each<[string, Group[], ActorSubject]>([
      ['不在のGroup', [], me],
      ['参加していない人', [alone], me],
      ['招待中の人', [joined], other],
      ['退出した人', [joined, left], me],
      ['Archivedの元参加者', [joined, archived], me],
    ])(
      '%sは、afterによらず同じNOT_FOUNDになり、支出の表を読まない',
      async (_, groups, actor) => {
        await saveGroups(...groups);
        await saveExpenses([
          seedAt(1, 1),
          { ...seedAt(2, 2), group: anotherGroupId },
        ]);

        const failures = [];
        for (const n of [null, 1, 2, 99]) {
          const after = n === null ? undefined : expenseIdOf(n);
          failures.push(await failureOf(list(after, actor)));
          expect(events).not.toContain('expense');
          expect(events).not.toContain('decrypt');
        }

        expect(failures[0]?.code).toBe('NOT_FOUND');
        expect(failures.slice(1)).toEqual(Array(3).fill(failures[0]));
        expect(signals).toEqual([]);
      },
    );

    it('Lock待ちの間に確定した退出を反映し、支出を読まない', async () => {
      await saveGroups(joined);
      await saveExpenses([seedAt(1, 1)]);

      const failure = await inTransaction(async (leaving) => {
        const pid = (
          await leaving.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        ).rows[0].pid;
        await persistWith(leaving, left, 1);
        const pending = failureOf(list());
        pending.catch(() => undefined);
        for (let attempt = 0; ; attempt += 1) {
          const waiting = await admin.query(
            'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
            [pid],
          );
          if (waiting.rowCount === 1) break;
          if (attempt === 300) throw new Error('the reader did not wait');
          await new Promise((done) => setTimeout(done, 10));
        }
        await leaving.query('COMMIT');
        return pending;
      });

      expect(failure.code).toBe('NOT_FOUND');
      expect(events).not.toContain('expense');
    });
  });

  describe('Transaction', () => {
    it('準備、在籍確認、支出の読取、commit、接続の返却、復号の順に進む', async () => {
      await saveGroups(joined);
      await saveExpenses(seeds(3));

      await list(expenseIdOf(2));

      expect(events).toEqual([
        'digest',
        'connect',
        'BEGIN ISOLATION LEVEL READ COMMITTED',
        // 索引、Group行のLock、索引の再照合、Group本文。1回の在籍確認の分だけ。
        'group',
        'group',
        'group',
        'group',
        'expense',
        'expense',
        'COMMIT',
        'release',
        'decrypt',
        'decrypt',
      ]);
    });

    it.each<[string, () => void]>([
      ['在籍確認', () => (groupKeyLost = true)],
      ['支出の読取', () => (failBefore = (sql) => /expense_/.test(sql))],
      ['commit', () => (failBefore = (sql) => sql === 'COMMIT')],
    ])(
      '%sの障害は全体をrollbackし、Lockを残さず1回だけ通知する',
      async (_, breakRead) => {
        await saveGroups(joined);
        await saveExpenses([seedAt(1, 1)]);
        breakRead();

        const failure = await failureOf(list());

        expect(failure.code).toBe('UNAVAILABLE');
        expect(failure.cause).toBeUndefined();
        expect(events.slice(-2)).toEqual(['ROLLBACK', 'release']);
        expect(signals).toEqual([{ kind: 'ExpenseListReadUnavailable' }]);
        await expect(inTransaction(lockGroup)).resolves.toBeDefined();
      },
    );

    it('rollbackもできない接続は、Poolへ戻さず破棄する', async () => {
      await saveGroups(joined);
      failBefore = (sql) => /expense_|ROLLBACK/.test(sql);

      expect((await failureOf(list())).code).toBe('UNAVAILABLE');

      expect(events.at(-1)).toBe('destroy');
      await expect(inTransaction(lockGroup)).resolves.toBeDefined();
    });

    it('接続できないことも障害として通知する', async () => {
      await saveGroups(joined);
      const unconnected = new PostgresGroupExpenseListReader({
        pool: { connect: () => Promise.reject(new Error('no connection')) },
        codec: expenseCodec,
        onUnavailable: (signal) => signals.push(signal),
      });

      await expect(
        unconnected.read(
          { groupId: groupId.value, after: null, limit: 20 },
          () => Promise.resolve({ kind: 'Confirmed' }),
        ),
      ).rejects.toThrow('Group expense list is unavailable');
      expect(signals).toEqual([{ kind: 'ExpenseListReadUnavailable' }]);
    });
  });

  describe('貸出し中の接続の切断', () => {
    const request = { groupId: groupId.value, after: null, limit: 20 };
    const uncaught: unknown[] = [];
    let crash: (error: unknown) => void = () => undefined;
    const record = (error: unknown) => {
      uncaught.push(error);
      crash(error);
    };

    beforeEach(() => {
      events = [];
      uncaught.length = 0;
      process.on('uncaughtException', record);
    });
    afterEach(() => {
      process.off('uncaughtException', record);
      // 監視がない実装では読取が終わらず接続が戻らない。後片付けが止まらないよう、ここで返す。
      const returned = events.some((e) => e === 'release' || e === 'destroy');
      if (uncaught.length > 0 && !returned) checkedOut?.release(true);
    });

    const pidOf = async (query: ExpenseSqlQuery) => {
      const { rows } = await query.query<{ pid: number }>(
        'SELECT pg_backend_pid() AS pid',
      );
      return rows[0].pid;
    };
    const terminate = async (pid: number) => {
      const killed = await admin.query('SELECT pg_terminate_backend($1)', [
        pid,
      ]);
      expect(killed.rowCount).toBe(1);
    };
    /** 切断をこのProcessが受け取るまで待つ。`error` Eventは`end`より前に届く。 */
    const disconnected = () =>
      new Promise<void>((done) => checkedOut?.once('end', () => done()));

    it.each<[string, (query: ExpenseSqlQuery) => Promise<void>]>([
      [
        'queryを実行していない間',
        async (query) => {
          const pid = await pidOf(query);
          const ended = disconnected();
          await terminate(pid);
          await ended;
        },
      ],
      [
        'queryの実行中',
        async (query) => {
          const pid = await pidOf(query);
          const running = query.query('SELECT pg_sleep(30)');
          running.catch(() => undefined);
          await terminate(pid);
          await running;
        },
      ],
    ])(
      '%sに切れても、Processを落とさず障害にして接続を破棄する',
      async (_, cut) => {
        let ended: Promise<void> | undefined;
        const crashed = new Promise<never>((_resolve, reject) => {
          crash = reject;
        });

        await expect(
          Promise.race([
            crashed,
            reader.read(request, async (query) => {
              ended = disconnected();
              await cut(query);
              return { kind: 'Confirmed' };
            }),
          ]),
        ).rejects.toThrow('Group expense list is unavailable');
        await ended;

        expect(uncaught).toEqual([]);
        expect(events.at(-1)).toBe('destroy');
        expect(signals).toEqual([{ kind: 'ExpenseListReadUnavailable' }]);
        await expect(
          reader.read(request, () => Promise.resolve({ kind: 'Confirmed' })),
        ).resolves.toMatchObject({ kind: 'Read' });
      },
    );

    it('Poolへ戻した接続に、監視を残さない', async () => {
      const read = () =>
        reader.read(request, () => Promise.resolve({ kind: 'Confirmed' }));

      await read();
      const first = checkedOut;
      const listeners = first?.listenerCount('error');
      await read();

      expect(checkedOut).toBe(first);
      expect(checkedOut?.listenerCount('error')).toBe(listeners);
    });
  });

  describe('復号できない支出', () => {
    it.each([
      [
        '別の支出の暗号文に入れ替えた',
        `UPDATE expense_aggregate_record AS target
            SET ciphertext = source.ciphertext, nonce = source.nonce,
                authentication_tag = source.authentication_tag
           FROM expense_aggregate_record AS source
          WHERE target.expense_id = '${expenseIdOf(1)}'
            AND source.expense_id = '${expenseIdOf(2)}'`,
      ],
      [
        'created_atを書き換えた',
        `UPDATE expense_aggregate_record
            SET created_at = created_at + interval '1 millisecond'
          WHERE expense_id = '${expenseIdOf(1)}'`,
      ],
      [
        '選べるかを書き換えた',
        `UPDATE expense_aggregate_record SET settlement_selectable = false
          WHERE expense_id = '${expenseIdOf(1)}'`,
      ],
    ])('%s行が1件でもあれば、一部も返さず1回だけ通知する', async (_, sql) => {
      await saveGroups(joined);
      await saveExpenses(seeds(3));
      expect((await pool.query(sql)).rowCount).toBe(1);

      for (const fails of [false, true]) {
        // 通知の失敗でも、結果は変わらない。
        notificationFails = fails;
        signals = [];
        expect((await failureOf(list())).code).toBe('UNAVAILABLE');
        expect(signals).toEqual([{ kind: 'ExpenseRecordUnavailable' }]);
      }
    });

    it('21件目の異常は、それを返すページで見つける', async () => {
      await saveGroups(joined);
      await saveExpenses(seeds(21));
      await pool.query(
        `UPDATE expense_aggregate_record SET key_version = 'unknown'
          WHERE expense_id = $1`,
        [expenseIdOf(0)],
      );

      const first = await list();

      expect(first.items).toHaveLength(20);
      expect(first.hasMore).toBe(true);
      expect((await failureOf(list(idsOf(first).at(-1)))).code).toBe(
        'UNAVAILABLE',
      );
      expect(signals).toEqual([{ kind: 'ExpenseRecordUnavailable' }]);
    });
  });

  describe('在籍確認へ貸す能力', () => {
    const request = { groupId: groupId.value, after: null, limit: 20 };

    it.each([
      'DELETE FROM expense_aggregate_record',
      'COMMIT',
      'SELECT 1; COMMIT',
    ])('SELECT 1文でない「%s」を通さない', async (sql) => {
      await saveExpenses([seedAt(1, 1)]);
      events = [];

      await expect(
        reader.read(request, async (query) => {
          await query.query(sql);
          return { kind: 'Confirmed' };
        }),
      ).rejects.toThrow('Group expense list is unavailable');

      expect(events).toEqual([
        'connect',
        'BEGIN ISOLATION LEVEL READ COMMITTED',
        'ROLLBACK',
        'release',
      ]);
    });

    it('query以外を持たず、確認が終わった後は使えない', async () => {
      let kept: ExpenseSqlQuery | undefined;

      await reader.read(request, (query) => {
        kept = query;
        return Promise.resolve({ kind: 'Confirmed' });
      });

      expect(Object.keys(kept ?? {})).toEqual(['query']);
      events = [];
      await expect(kept?.query('SELECT 1')).rejects.toThrow();
      expect(events).toEqual([]);
    });
  });

  describe('1件の詳細（#431）', () => {
    const get = (n = 1, actor = me) => {
      events = [];
      return new GetGroupExpenseService(detailReader, detailMembership).get({
        actorSubject: actor.value,
        groupId: groupId.value,
        expenseId: expenseIdOf(n),
      });
    };
    const detailFailureOf = async (promise: Promise<unknown>) => {
      const error = await promise.then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(GetGroupExpenseApplicationError);
      return error as GetGroupExpenseApplicationError;
    };

    it('保存した行から、現在の内容と全履歴を返し、安定識別子を含めない', async () => {
      await saveGroups(joined);
      await saveRevised(seedAt(1, 1), (expense) =>
        cancelled(corrected(expense)),
      );

      const detail = await get();

      expect(detail).toMatchObject({
        expense: {
          expenseId: expenseIdOf(1),
          registeredAt: '2026-12-01T00:00:01.000Z',
          occurredOn: '2026-11-29',
          amount: 5_000,
          status: 'Cancelled',
          isCorrected: true,
        },
        version: 3,
        revisions: [
          {
            version: 1,
            kind: 'Registered',
            at: '2026-12-01T00:00:01.000Z',
            actor: null,
            reason: null,
            occurredOn: '2026-11-30',
            amount: 1_001,
            description: 'test-description-1',
            payer: { participantId: uuid(24), joinOrder: 4 },
          },
          {
            version: 2,
            kind: 'Corrected',
            at: '2026-12-02T00:00:00.000Z',
            actor: { participantId: uuid(11), joinOrder: 1 },
            reason: 'test-reason-1',
            occurredOn: '2026-11-29',
            amount: 5_000,
            description: null,
            payer: { participantId: uuid(21), joinOrder: 1 },
          },
          {
            version: 3,
            kind: 'Cancelled',
            at: '2026-12-03T00:00:00.000Z',
            reason: 'test-reason-2',
            amount: 5_000,
          },
        ],
      });
      expect(JSON.stringify(detail)).not.toContain(owner.value);
    });

    it.each<[string, Group[], ActorSubject, ActorSubject, boolean]>([
      ['Active参加者の登録者', [joined], me, me, true],
      ['登録者でない現在のOwner', [joined], me, owner, true],
      ['登録者でもOwnerでもない参加者', [joined], owner, me, false],
      ['Closing中の登録者', [joined, closing], me, me, false],
      ['Closing中のOwner', [joined, closing], me, owner, false],
      ['ArchivedのownerAtArchive', [joined, archived], owner, owner, false],
    ])(
      '%sは詳細を見られ、訂正・取消の可否が付く',
      async (_, groups, registrant, actor, allowed) => {
        await saveGroups(...groups);
        await saveExpenses([seedAt(1, 1)], registrant);

        await expect(get(1, actor)).resolves.toMatchObject({
          version: 1,
          viewerCanCorrect: allowed,
          viewerCanCancel: allowed,
        });
      },
    );

    it.each<[string, Group[], ActorSubject]>([
      ['不在のGroup', [], me],
      ['参加していない人', [alone], me],
      ['招待中の人', [joined], other],
      ['退出した登録者', [joined, left], me],
      ['Archivedの元参加者', [joined, archived], me],
    ])(
      '%sには、支出の有無によらず同じNOT_FOUNDを返し、支出の表を読まない',
      async (_, groups, actor) => {
        await saveGroups(...groups);
        await saveExpenses([seedAt(1, 1)], actor);

        const failures = [];
        for (const n of [1, 99]) {
          failures.push(await detailFailureOf(get(n, actor)));
          expect(events).not.toContain('expense');
          expect(events).not.toContain('decrypt');
        }

        expect(failures[0]?.code).toBe('NOT_FOUND');
        expect(failures[1]).toEqual(failures[0]);
        expect(signals).toEqual([]);
      },
    );

    it('別のGroupの支出も存在しない支出も、閲覧できない場合と同じNOT_FOUNDにして復号しない', async () => {
      await saveGroups(joined);
      await saveExpenses([{ ...seedAt(2, 2), group: anotherGroupId }]);

      const foreign = await detailFailureOf(get(2));
      expect(events).not.toContain('decrypt');
      const missing = await detailFailureOf(get(99));
      const denied = await detailFailureOf(get(2, other));

      expect(foreign.code).toBe('NOT_FOUND');
      expect(missing).toEqual(foreign);
      expect(denied).toEqual(foreign);
      expect(signals).toEqual([]);
    });

    it('在籍確認、支出の読取、commit、接続の返却の後に、1件だけ復号する', async () => {
      await saveGroups(joined);
      await saveExpenses(seeds(3));

      await get();

      expect(events).toEqual([
        'digest',
        'connect',
        'BEGIN ISOLATION LEVEL READ COMMITTED',
        ...Array<string>(4).fill('group'),
        'expense',
        'COMMIT',
        'release',
        'decrypt',
      ]);
    });

    it.each<[string, () => void]>([
      ['在籍確認', () => (groupKeyLost = true)],
      ['支出の読取', () => (failBefore = (sql) => /expense_/.test(sql))],
      ['commit', () => (failBefore = (sql) => sql === 'COMMIT')],
    ])('%sの障害は、1回だけ通知してUNAVAILABLEにする', async (_, breakRead) => {
      await saveGroups(joined);
      await saveExpenses([seedAt(1, 1)]);
      breakRead();

      const failure = await detailFailureOf(get());

      expect(failure.code).toBe('UNAVAILABLE');
      expect(failure.cause).toBeUndefined();
      expect(events.slice(-2)).toEqual(['ROLLBACK', 'release']);
      expect(signals).toEqual([{ kind: 'ExpenseDetailReadUnavailable' }]);
    });

    it('復号できない支出は、通知の失敗によらず、1回だけ通知してUNAVAILABLEにする', async () => {
      await saveGroups(joined);
      await saveRevised(seedAt(1, 1), corrected);
      const tampered = await pool.query(
        'UPDATE expense_aggregate_record SET aggregate_version = 3',
      );
      expect(tampered.rowCount).toBe(1);

      for (const fails of [false, true]) {
        notificationFails = fails;
        signals = [];
        expect((await detailFailureOf(get())).code).toBe('UNAVAILABLE');
        expect(signals).toEqual([{ kind: 'ExpenseRecordUnavailable' }]);
      }
    });
  });
});
