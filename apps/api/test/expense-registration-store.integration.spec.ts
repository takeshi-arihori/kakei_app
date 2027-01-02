import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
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

import type { ExpenseRegistrationOperation } from '../src/expense-recording/application/expense-registration-store.js';
import {
  RegisterManualExpenseService,
  type RegisterManualExpenseCommand,
} from '../src/expense-recording/application/use-cases/register-manual-expense.js';
import {
  EXPENSE_OPERATION_DIGEST_KEY_VERSION,
  type ExpenseOperationDigestKeyPort,
  type ExpenseOperationDigestRequest,
} from '../src/expense-recording/infrastructure/expense-operation-digest.js';
import {
  openExpenseRecord,
  type ProtectedExpenseRecord,
} from '../src/expense-recording/infrastructure/expense-record-protection.js';
import {
  ExpenseRegistrationUnavailable,
  PostgresExpenseRegistrationStore,
} from '../src/expense-recording/infrastructure/postgres/postgres-expense-registration-store.js';
import type { GroupPolicyDigestPort } from '../src/group-management/application/group-policy-digest.js';
import {
  ActorSubject,
  CloseIntentId,
  Group,
  GroupId,
  InvitationId,
  ParticipantId,
  UtcInstant,
} from '../src/group-management/domain/group.js';
import { PostgresExpenseRegistrationMembership } from '../src/group-management/infrastructure/postgres/expense-membership-confirmation.js';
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
  `00000000-0000-4000-8000-${String(385_000 + n).padStart(12, '0')}`;
const at = (day: number) => UtcInstant.from(new Date(Date.UTC(2026, 11, day)));
const owner = ActorSubject.from('expense-385-owner');
const me = ActorSubject.from('expense-385-me');
const other = ActorSubject.from('expense-385-other');
const groupId = GroupId.from(uuid(1));

const invite = (group: Group, target: ActorSubject, n: number): Group =>
  group.inviteParticipant({
    actorSubject: owner,
    targetSubject: target,
    invitationId: InvitationId.from(uuid(100 + n)),
    createdAt: at(1),
  }).group;
const accept = (group: Group, subject: ActorSubject, n: number): Group =>
  group.acceptInvitation({
    actorSubject: subject,
    invitationId: InvitationId.from(uuid(100 + n)),
    participantId: ParticipantId.from(uuid(10 + n)),
    acceptedAt: at(2),
  }).group;
/** ownerとmeがActiveで、otherは招待中のGroup。 */
const joined = invite(
  accept(
    invite(
      Group.create({
        id: groupId,
        creatorSubject: owner,
        initialParticipantId: ParticipantId.from(uuid(11)),
        createdAt: at(1),
      }),
      me,
      2,
    ),
    me,
    2,
  ),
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
  closeIntentId: CloseIntentId.from(uuid(2)),
  cutoff: at(3),
}).group;
const grown = accept(joined, other, 3);

const command = (
  overrides: Partial<RegisterManualExpenseCommand> = {},
): RegisterManualExpenseCommand => ({
  actorSubject: me.value,
  groupId: groupId.value,
  operationId: uuid(500),
  occurredOn: '2026-12-01',
  amount: 987_653,
  description: 'test-description-385',
  payerParticipantId: uuid(12),
  allocations: [
    { participantId: uuid(11), percentage: 50 },
    { participantId: uuid(12), percentage: 50 },
  ],
  ...overrides,
});
/** 保存のPortを直接呼ぶときの操作。 */
const operation: ExpenseRegistrationOperation = {
  groupId: groupId.value,
  actorSubject: me.value,
  operationId: uuid(500),
  content: {
    occurredOn: '2026-12-01',
    amount: 987_653,
    description: null,
    payerParticipantId: uuid(12),
    allocations: [{ participantId: uuid(12), percentage: 100 }],
  },
};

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

/** 発行済み・未発行・喪失を区別する、Group単位の再送照合用鍵の代役。 */
class TestOperationKeys implements ExpenseOperationDigestKeyPort {
  readonly issued = new Map<string, Buffer>();
  /** 発行済みの鍵をすべて失った状態にする。 */
  lost = false;
  version: string = EXPENSE_OPERATION_DIGEST_KEY_VERSION;

  constructor(private readonly onIssue: () => Promise<void>) {}

  find(request: ExpenseOperationDigestRequest) {
    const material = this.issued.get(request.groupId);
    if (material === undefined) return Promise.resolve(null);
    if (this.lost) return Promise.reject(new Error('key lost'));
    const digest = (input: { purpose: string; canonicalInput: Uint8Array }) =>
      createHmac('sha256', material)
        .update(input.purpose)
        .update(input.canonicalInput)
        .digest();
    return Promise.resolve({
      locator: digest(request.locator),
      fingerprint: digest(request.fingerprint),
      digestKeyVersion: this.version,
    });
  }

  async findOrIssue(request: ExpenseOperationDigestRequest) {
    await this.onIssue();
    if (!this.issued.has(request.groupId))
      this.issued.set(request.groupId, randomBytes(32));
    const digests = await this.find(request);
    if (digests === null) throw new Error('key unavailable');
    return digests;
  }
}

/** 1文の実行を包む。`run`を呼ばなければDBへ送らない。 */
type Around = (
  sql: string,
  run: () => Promise<unknown>,
  client: PoolClient,
) => Promise<unknown>;

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((done) => (open = done));
  return { open, opened };
};

describe('PostgresExpenseRegistrationStore（#385）', () => {
  const admin = new Pool({ connectionString: TEST_DATABASE_URL });
  let sequence = 0;
  let schemaName = '';
  let pool: Pool;
  let writer: PostgresGroupStateWriter;
  let keys: TestOperationKeys;
  let alerts = 0;
  /** SQL、鍵の発行、DEKの割当てを、起きた順に記録する。 */
  let events: string[] = [];
  let onIssue: () => Promise<void>;
  let onSeal: () => Promise<void>;
  let groupKeyLost = false;

  const codecWith = (material: number, onAllocate: () => Promise<void>) => {
    const key = importProtectedRecordKey(new Uint8Array(32).fill(material));
    let sealCount = 0n;
    return createProtectedRecordCodec({
      keyPort: {
        allocateForSeal: async () => {
          await onAllocate();
          return {
            status: 'allocated' as const,
            key,
            keyVersion: 'test-data-v1',
            nonce: randomBytes(12),
            sealCount: (sealCount += 1n),
          };
        },
        readKey: () =>
          Promise.resolve(
            groupKeyLost
              ? { status: 'key-lost' as const }
              : {
                  status: 'available' as const,
                  key,
                  lifecycle: 'current' as const,
                },
          ),
        requestRotation: () => Promise.resolve(),
      },
    });
  };
  const groupCodec = codecWith(85, () => Promise.resolve());
  const expenseCodec = codecWith(86, async () => {
    events.push('seal');
    await onSeal();
  });

  const openPool = (settings = '') =>
    new Pool({
      connectionString: TEST_DATABASE_URL,
      options: `-c search_path=${schemaName} ${settings}`,
      application_name: schemaName,
    });

  beforeAll(async () => {
    await admin.query('SELECT 1');
  });

  beforeEach(async () => {
    schemaName = `test_issue_385_${process.pid}_${sequence++}`;
    await admin.query(`CREATE SCHEMA ${schemaName}`);
    const setup = new Client({
      connectionString: TEST_DATABASE_URL,
      options: `-c search_path=${schemaName}`,
    });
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
    pool = openPool();
    alerts = 0;
    events = [];
    groupKeyLost = false;
    onIssue = () => Promise.resolve();
    onSeal = () => Promise.resolve();
    keys = new TestOperationKeys(async () => {
      events.push('issue');
      await onIssue();
    });
    let recordId = 1_000;
    writer = new PostgresGroupStateWriter({
      codec: groupCodec,
      accessIndexDigests: accessDigests,
      membershipIndexKeys: createTestGroupActorMembershipIndexKeys(),
      recipientIndexKeys: createTestGroupInvitationRecipientIndexKeys(),
      now: () => new Date('2026-12-02T00:00:00.000Z'),
      nextRecordId: () => uuid((recordId += 1)),
    });
  });

  afterEach(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
  });

  afterAll(async () => {
    await admin.end();
  });

  const storeWith = (around: Around = (_, run) => run(), base = pool) =>
    new PostgresExpenseRegistrationStore({
      pool: {
        connect: async () => {
          const client = await base.connect();
          return new Proxy(client, {
            get(target, key) {
              if (key === 'query')
                return (sql: string, values?: unknown[]) => {
                  events.push(sql.trim());
                  return around(sql, () => target.query(sql, values), target);
                };
              const value: unknown = Reflect.get(target, key);
              return typeof value === 'function'
                ? (value.bind(target) as unknown)
                : value;
            },
          });
        },
      },
      codec: expenseCodec,
      operationDigestKeys: keys,
      onUnavailable: () => {
        alerts += 1;
        // 通知の失敗は、登録の結果にもErrorにも影響しない。
        throw new Error('alert failed');
      },
    });
  /** 登録Use Case、Group Managementの在籍確認、このAdapterを、実物どうしで組み合わせる。 */
  const register = (
    overrides: Partial<RegisterManualExpenseCommand> = {},
    around?: Around,
    base?: Pool,
  ): Promise<string> =>
    new RegisterManualExpenseService(
      storeWith(around, base),
      new PostgresExpenseRegistrationMembership({
        codec: groupCodec,
        encodeAad: encodeCanonicalAad,
        accessIndexDigests: accessDigests,
        onDeniedIndexHit: () => undefined,
      }),
      {
        now: () => new Date('2026-12-05T01:02:03.456Z'),
        nextExpenseId: randomUUID,
      },
    )
      .register(command(overrides))
      .then(
        ({ expenseId }) => expenseId,
        (error: { code: string }) => error.code,
      );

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
  const persist = async (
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
  const saveGroup = (group: Group, expectedVersion: number | 'Absent') =>
    inTransaction(async (client) => {
      await persist(client, group, expectedVersion);
      await client.query('COMMIT');
    });

  const count = async (table: string): Promise<number> =>
    (await pool.query(`SELECT 1 FROM ${table}`)).rowCount ?? 0;
  /** 支出とlocatorの件数。常に同じ数になる。 */
  const counts = async () => [
    await count('expense_aggregate_record'),
    await count('expense_operation_locator'),
  ];
  const lockGroup = (client: PoolClient) =>
    client.query(
      'SELECT 1 FROM group_aggregate_record WHERE group_id = $1 FOR UPDATE NOWAIT',
      [groupId.value],
    );

  /** このTestの接続のどれかがLock待ちになるまで待つ。 */
  const waitUntilBlocked = async () => {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const waiting = await admin.query(
        `SELECT 1 FROM pg_stat_activity
          WHERE application_name = $1 AND cardinality(pg_blocking_pids(pid)) > 0`,
        [schemaName],
      );
      if (waiting.rowCount === 1) return;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error('no connection waited for the lock');
  };

  /** `matches`の文の直前で止まる登録。`reached`で到達を、`resume`で再開を扱う。 */
  const registerPausedBefore = (
    matches: RegExp,
    overrides: Partial<RegisterManualExpenseCommand> = {},
    then: Around = (_, run) => run(),
  ) => {
    const reached = gate();
    const resumed = gate();
    const result = register(overrides, async (sql, run, client) => {
      if (!matches.test(sql)) return run();
      reached.open();
      await resumed.opened;
      return then(sql, run, client);
    });
    return { result, reached: reached.opened, resume: resumed.open };
  };

  const storedRecord = async (): Promise<ProtectedExpenseRecord> => {
    const { rows } = await pool.query<
      Record<string, string> & {
        ciphertext: Buffer;
        nonce: Buffer;
        authentication_tag: Buffer;
        created_at: Date;
        settlement_selectable: boolean;
      }
    >('SELECT * FROM expense_aggregate_record');
    const [row] = rows;
    return {
      expenseId: row.expense_id,
      groupId: row.group_id,
      aggregateVersion: BigInt(row.aggregate_version),
      envelopeVersion: BigInt(row.envelope_version),
      algorithmId: row.algorithm_id,
      schemaVersion: BigInt(row.schema_version),
      keyVersion: row.key_version,
      ciphertext: row.ciphertext,
      nonce: row.nonce,
      authenticationTag: row.authentication_tag,
      createdAt: row.created_at,
      settlementSelectable: row.settlement_selectable,
    };
  };

  describe('登録と再送', () => {
    beforeEach(() => saveGroup(joined, 'Absent'));

    it('支出とlocatorを1つのcommitで保存し、復号すると登録した支出に戻る', async () => {
      const expenseId = await register();

      expect(await counts()).toEqual([1, 1]);
      const record = await storedRecord();
      expect(record.settlementSelectable).toBe(true);
      const { expense, registeredAt } = await openExpenseRecord(
        expenseCodec,
        record,
        () => expect.unreachable(),
      );
      const saved = expense.snapshot();
      expect(registeredAt).toBe('2026-12-05T01:02:03.456Z');
      expect(saved.id.value).toBe(expenseId);
      expect(saved.sourceOwnerSubject).toBe(me.value);
      expect(
        saved.allocations.map((a) => [a.participantId, a.joinOrder]),
      ).toEqual([
        [uuid(11), 1],
        [uuid(12), 2],
      ]);
      expect(events[0]).toBe('BEGIN ISOLATION LEVEL READ COMMITTED');
      expect(events.filter((sql) => sql === 'COMMIT')).toHaveLength(1);
      expect(alerts).toBe(0);
    });

    it('どの列にも、操作者・操作ID・業務の値を平文で残さない', async () => {
      await register();

      const { rows } = await pool.query<{ content: string }>(
        `SELECT concat_ws('|', to_jsonb(e)::text, encode(ciphertext, 'escape'),
                  to_jsonb(l)::text, encode(locator_digest, 'escape'),
                  encode(request_fingerprint, 'escape')) AS content
           FROM expense_aggregate_record e
           JOIN expense_operation_locator l USING (group_id, expense_id)`,
      );
      expect(rows).toHaveLength(1);
      for (const secret of [
        me.value,
        uuid(500),
        uuid(11),
        uuid(12),
        '987653',
        'test-description-385',
        '2026-12-01',
      ])
        expect(rows[0].content).not.toContain(secret);
    });

    it('同じ内容の再送は同じ支出IDを返し、何も増やさない', async () => {
      const first = await register();
      events = [];

      await expect(register()).resolves.toBe(first);
      expect(await counts()).toEqual([1, 1]);
      expect(events).not.toContain('seal');
      expect(events).not.toContain('COMMIT');
    });

    it('同じ操作IDで内容が違えば、保存せずに区別する', async () => {
      await register();

      await expect(register({ amount: 1 })).resolves.toBe('OPERATION_MISMATCH');
      expect(await counts()).toEqual([1, 1]);
      expect(alerts).toBe(0);
    });

    it('操作者または操作IDが違えば、同じ内容でも別の登録にする', async () => {
      const ids = [
        await register(),
        await register({ actorSubject: owner.value }),
        await register({ operationId: uuid(501) }),
      ];

      expect(new Set(ids).size).toBe(3);
      expect(await counts()).toEqual([3, 3]);
    });

    it('登録した後に退出した人の再送にも、同じ支出IDを返す', async () => {
      const first = await register();
      await saveGroup(left, 1);

      await expect(register()).resolves.toBe(first);
      await expect(register({ operationId: uuid(501) })).resolves.toBe(
        'NOT_FOUND',
      );
    });
  });

  describe('同じ操作の同時実行', () => {
    beforeEach(() => saveGroup(joined, 'Absent'));

    it.each([
      ['同じ内容なら両方が同じ支出IDを返す', 987_653, null],
      [
        '内容が違えば負けた側だけがOPERATION_MISMATCHになる',
        1,
        'OPERATION_MISMATCH',
      ],
    ])('1件だけを確定させ、%s', async (_, amount, expected) => {
      const winner = registerPausedBefore(/^COMMIT$/);
      await winner.reached;
      const loser = register({ amount });
      await waitUntilBlocked();
      winner.resume();

      const expenseId = await winner.result;
      await expect(loser).resolves.toBe(expected ?? expenseId);
      expect((await storedRecord()).expenseId).toBe(expenseId);
      expect(await counts()).toEqual([1, 1]);
      expect(alerts).toBe(0);
    });

    it('先に進んだ側がrollbackすれば、待っていた側が登録する', async () => {
      const failing = registerPausedBefore(
        /^COMMIT$/,
        {},
        async (_, __, client) => {
          await client.query('ROLLBACK');
          throw new Error('commit refused');
        },
      );
      await failing.reached;
      const waiting = register();
      await waitUntilBlocked();
      failing.resume();

      await expect(failing.result).resolves.toBe('UNAVAILABLE');
      const expenseId = await waiting;
      expect((await storedRecord()).expenseId).toBe(expenseId);
      expect(await counts()).toEqual([1, 1]);
    });

    it.each([
      ['鍵が未発行で、在籍は続いている', false, false],
      ['鍵が未発行で、先に退出した', false, true],
      ['鍵が発行済みで、先に退出した', true, true],
    ])(
      '在籍確認の前に同じ操作が確定していれば、その支出IDを返す（%s）',
      async (_, keyIssued, leaves) => {
        if (keyIssued) await register({ operationId: uuid(501) });
        const late = registerPausedBefore(/FOR SHARE/);
        await late.reached;
        const first = await register();

        if (leaves) {
          await inTransaction(async (client) => {
            await persist(client, left, 1);
            late.resume();
            await waitUntilBlocked();
            await client.query('COMMIT');
          });
        } else {
          late.resume();
        }

        await expect(late.result).resolves.toBe(first);
        const total = keyIssued ? 2 : 1;
        expect(await counts()).toEqual([total, total]);
        expect(alerts).toBe(0);
      },
    );
  });

  describe('退出・Group終了・参加との競合', () => {
    beforeEach(() => saveGroup(joined, 'Absent'));

    it.each([
      ['退出', left, 'NOT_FOUND'],
      ['Closing開始', closing, 'NOT_FOUND'],
      ['参加者の増加', grown, 'CONFLICT'],
    ])(
      '先に確定した%sを反映し、何も保存しない',
      async (_, changed, expected) => {
        await inTransaction(async (client) => {
          await persist(client, changed, 1);
          const pending = register();
          await waitUntilBlocked();
          await client.query('COMMIT');
          await expect(pending).resolves.toBe(expected);
        });

        expect(await counts()).toEqual([0, 0]);
      },
    );

    it.each([
      ['退出', left],
      ['Closing開始', closing],
    ])('登録が先なら、%sは登録のcommitまで待つ', async (_, changed) => {
      const registering = registerPausedBefore(/^COMMIT$/);
      await registering.reached;
      let changedAt = 0;
      const changing = saveGroup(changed, 1).then(() => (changedAt = 1));
      await waitUntilBlocked();
      expect(changedAt).toBe(0);
      registering.resume();

      await expect(registering.result).resolves.toMatch(/^[0-9a-f-]{36}$/);
      await changing;
      expect(await counts()).toEqual([1, 1]);
    });
  });

  describe('再送照合用の鍵', () => {
    it('不在のGroupと、支出のないGroupの非参加者は、障害にせず同じ結果にする', async () => {
      await expect(register()).resolves.toBe('NOT_FOUND');
      await saveGroup(joined, 'Absent');
      await expect(register({ actorSubject: other.value })).resolves.toBe(
        'NOT_FOUND',
      );
      expect(alerts).toBe(0);
    });

    it('在籍を確認して保存を決めた後にだけ、鍵を発行し暗号化する', async () => {
      await register();
      await saveGroup(joined, 'Absent');
      await register({ actorSubject: other.value });
      await register({
        allocations: [{ participantId: uuid(12), percentage: 100 }],
      });
      expect(events).not.toContain('issue');
      expect(events).not.toContain('seal');
      expect(keys.issued.size).toBe(0);

      events = [];
      await register();
      const confirmed = events.findIndex((sql) => sql.includes('FOR SHARE'));
      expect(confirmed).toBeGreaterThan(0);
      expect(events.indexOf('issue')).toBeGreaterThan(confirmed);
      expect(events.indexOf('seal')).toBeGreaterThan(confirmed);
    });

    it.each<[string, () => void]>([
      ['発行済みの鍵の喪失', () => (keys.lost = true)],
      ['知らない鍵版', () => (keys.version = 'expense-operation-v2')],
      [
        '成功記録があるのに未発行と答え、発行し直す鍵',
        () => keys.issued.clear(),
      ],
    ])('%sは、再送も新しい登録も障害にする', async (_, breakKeys) => {
      await saveGroup(joined, 'Absent');
      await register();
      breakKeys();

      await expect(register()).resolves.toBe('UNAVAILABLE');
      await expect(register({ operationId: uuid(501) })).resolves.toBe(
        'UNAVAILABLE',
      );
      expect(await counts()).toEqual([1, 1]);
      expect(alerts).toBe(2);
    });

    it('知らない鍵版の成功記録は、再送とみなさず障害にする', async () => {
      await saveGroup(joined, 'Absent');
      await register();
      await pool.query(
        `ALTER TABLE expense_operation_locator
           DROP CONSTRAINT expense_operation_locator_digest_key_version_check`,
      );
      await pool.query(
        "UPDATE expense_operation_locator SET digest_key_version = 'other-v1'",
      );

      await expect(register()).resolves.toBe('UNAVAILABLE');
    });
  });

  describe('途中の失敗', () => {
    beforeEach(() => saveGroup(joined, 'Absent'));

    /** DBでも失敗させ、Transactionを中断状態にする。 */
    const failAt =
      (matches: string): Around =>
      (sql, run, client) =>
        sql.includes(matches) ? client.query('SELECT 1 / 0') : run();

    it.each<[string, () => Around | undefined]>([
      [
        '在籍確認の復号',
        () => {
          groupKeyLost = true;
          return undefined;
        },
      ],
      [
        '鍵の発行',
        () => {
          onIssue = () => Promise.reject(new Error('issue failed'));
          return undefined;
        },
      ],
      [
        '支出の暗号化',
        () => {
          onSeal = () => Promise.reject(new Error('seal failed'));
          return undefined;
        },
      ],
      ['Transactionの開始', () => failAt('BEGIN')],
      ['支出の保存', () => failAt('INSERT INTO expense_aggregate_record')],
      ['locatorの保存', () => failAt('INSERT INTO expense_operation_locator')],
    ])(
      '%sで失敗したら全体を取り消し、同じ操作の再試行で登録できる',
      async (_, breakStep) => {
        await expect(register({}, breakStep())).resolves.toBe('UNAVAILABLE');
        expect(await counts()).toEqual([0, 0]);
        expect(alerts).toBe(1);
        await expect(inTransaction(lockGroup)).resolves.toBeDefined();

        groupKeyLost = false;
        onIssue = () => Promise.resolve();
        onSeal = () => Promise.resolve();
        await expect(register()).resolves.toMatch(/^[0-9a-f-]{36}$/);
        expect(await counts()).toEqual([1, 1]);
      },
    );

    it.each([
      ['Groupの行', false],
      ['同じ操作の確定', true],
    ])(
      '%sのLock timeoutは障害にし、自動で再実行しない',
      async (_, sameOperation) => {
        const impatient = openPool('-c lock_timeout=100');
        try {
          const holder = sameOperation
            ? registerPausedBefore(/^COMMIT$/)
            : null;
          await holder?.reached;
          await inTransaction(async (client) => {
            if (!holder) await lockGroup(client);
            events = [];
            await expect(register({}, undefined, impatient)).resolves.toBe(
              'UNAVAILABLE',
            );
          });
          expect(events.filter((sql) => sql.startsWith('BEGIN'))).toHaveLength(
            1,
          );
          expect(events).not.toContain('COMMIT');
          expect(await counts()).toEqual([0, 0]);
          expect(alerts).toBe(1);

          holder?.resume();
          const first = await holder?.result;
          const retried = await register();
          expect(retried).toBe(first ?? retried);
          expect(await counts()).toEqual([1, 1]);
        } finally {
          await impatient.end();
        }
      },
    );

    it('COMMITの応答を失ったら障害にして接続を破棄し、再試行で確定済みの支出IDを返す', async () => {
      const separate = openPool();
      try {
        const lostResponse: Around = async (sql, run) => {
          const result = await run();
          if (sql === 'COMMIT') throw new Error('connection lost');
          return result;
        };
        await expect(register({}, lostResponse, separate)).resolves.toBe(
          'UNAVAILABLE',
        );
        expect(separate.totalCount).toBe(0);
        expect(events.filter((sql) => sql === 'COMMIT')).toHaveLength(1);
        expect(events.at(-1)).toBe('COMMIT');
        expect(alerts).toBe(1);

        await expect(register()).resolves.toBe(
          (await storedRecord()).expenseId,
        );
        expect(await counts()).toEqual([1, 1]);
      } finally {
        await separate.end();
      }
    });

    it('SQLを待たない間に接続が切れても、Processを落とさず障害にする', async () => {
      const separate = openPool();
      try {
        onSeal = async () => {
          const killed = await admin.query(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
              WHERE application_name = $1 AND state = 'idle in transaction'`,
            [schemaName],
          );
          expect(killed.rowCount).toBe(1);
          await new Promise((done) => setTimeout(done, 100));
        };
        await expect(register({}, undefined, separate)).resolves.toBe(
          'UNAVAILABLE',
        );
        expect(separate.totalCount).toBe(0);
        expect(await counts()).toEqual([0, 0]);
      } finally {
        await separate.end();
      }
    });

    it('拒否した後のROLLBACKに失敗しても、結果を変えずに接続を破棄する', async () => {
      const separate = openPool();
      try {
        await expect(
          register({ actorSubject: other.value }, failAt('ROLLBACK'), separate),
        ).resolves.toBe('NOT_FOUND');
        expect(separate.totalCount).toBe(0);
        expect(alerts).toBe(0);
      } finally {
        await separate.end();
      }
    });

    it('失敗は固定のErrorにし、判断と通知の例外を引き継がない', async () => {
      const failure: unknown = await storeWith()
        .transact(operation, () =>
          Promise.reject(new Error(`secret ${me.value}`)),
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ExpenseRegistrationUnavailable);
      expect((failure as Error).message).toBe(
        'Expense registration unavailable',
      );
      expect((failure as Error).cause).toBeUndefined();
      expect(alerts).toBe(1);
    });
  });

  describe('在籍確認へ貸すquery能力', () => {
    const lend = async () =>
      storeWith().transact(operation, async (scope) => {
        await scope.query.query('SELECT 1');
        return { kind: 'Rollback', result: scope };
      });

    it.each([
      'COMMIT',
      'ROLLBACK',
      'SELECT 1; COMMIT',
      'DELETE FROM group_aggregate_record',
    ])('SELECTの1文でない「%s」を送らない', async (sql) => {
      await expect(
        storeWith().transact(operation, async ({ query }) => {
          await query.query(sql);
          return { kind: 'Rollback', result: null };
        }),
      ).rejects.toBeInstanceOf(ExpenseRegistrationUnavailable);
      expect(events.filter((sent) => sent === sql)).toHaveLength(
        sql === 'ROLLBACK' ? 1 : 0,
      );
    });

    it('判断が終わった後は、queryも再送照合も使えない', async () => {
      const outcome = await lend();
      if (outcome.kind !== 'Completed') return expect.unreachable();
      const sent = events.length;

      await expect(outcome.result.query.query('SELECT 1')).rejects.toThrow();
      await expect(outcome.result.findReplay()).rejects.toThrow();
      expect(events).toHaveLength(sent);
    });
  });
});
