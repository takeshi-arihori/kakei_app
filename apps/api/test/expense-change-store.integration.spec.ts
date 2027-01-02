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

import type { ExpenseChangeOperation } from '../src/expense-recording/application/expense-change-store.js';
import {
  ChangeManualExpenseService,
  type CancelManualExpenseCommand,
  type CorrectManualExpenseCommand,
} from '../src/expense-recording/application/use-cases/change-manual-expense.js';
import { RegisterManualExpenseService } from '../src/expense-recording/application/use-cases/register-manual-expense.js';
import {
  EXPENSE_OPERATION_DIGEST_KEY_VERSION,
  type ExpenseOperationDigestKeyPort,
  type ExpenseOperationDigestRequest,
} from '../src/expense-recording/infrastructure/expense-operation-digest.js';
import {
  openExpenseRecord,
  sealRevisedExpenseRecord,
} from '../src/expense-recording/infrastructure/expense-record-protection.js';
import {
  expenseRecordOf,
  type ExpenseRecordRow,
} from '../src/expense-recording/infrastructure/postgres/expense-record-row.js';
import {
  ExpenseChangeUnavailable,
  PostgresExpenseChangeStore,
} from '../src/expense-recording/infrastructure/postgres/postgres-expense-change-store.js';
import { PostgresExpenseRegistrationStore } from '../src/expense-recording/infrastructure/postgres/postgres-expense-registration-store.js';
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
import {
  PostgresExpenseChangeMembership,
  PostgresExpenseRegistrationMembership,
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
  `00000000-0000-4000-8000-${String(430_000 + n).padStart(12, '0')}`;
const at = (day: number) => UtcInstant.from(new Date(Date.UTC(2026, 11, day)));
const owner = ActorSubject.from('expense-430-owner');
/** 支出の登録者。 */
const me = ActorSubject.from('expense-430-me');
/** 登録者でもOwnerでもない参加者。 */
const other = ActorSubject.from('expense-430-other');

const join = (group: Group, subject: ActorSubject, n: number): Group =>
  group
    .inviteParticipant({
      actorSubject: owner,
      targetSubject: subject,
      invitationId: InvitationId.from(uuid(100 + n)),
      createdAt: at(1),
    })
    .group.acceptInvitation({
      actorSubject: subject,
      invitationId: InvitationId.from(uuid(100 + n)),
      participantId: ParticipantId.from(uuid(n)),
      acceptedAt: at(2),
    }).group;
const joined = join(
  join(
    Group.create({
      id: GroupId.from(uuid(1)),
      creatorSubject: owner,
      initialParticipantId: ParticipantId.from(uuid(11)),
      createdAt: at(1),
    }),
    me,
    12,
  ),
  other,
  13,
);
const left = joined.leave({
  actorSubject: me,
  participantId: ParticipantId.from(uuid(12)),
  leftAt: at(3),
}).group;
const transferred = joined.transferOwnership({
  actorSubject: owner,
  targetParticipantId: ParticipantId.from(uuid(13)),
}).group;
const closing = joined.startClosing({
  actorSubject: owner,
  closeIntentId: CloseIntentId.from(uuid(2)),
  cutoff: at(3),
}).group;
/** meだけが参加する、別のGroup。 */
const elsewhere = Group.create({
  id: GroupId.from(uuid(3)),
  creatorSubject: me,
  initialParticipantId: ParticipantId.from(uuid(31)),
  createdAt: at(1),
});

const EXPENSE = uuid(700);
const SECOND_EXPENSE = uuid(701);
const REGISTRATION_OPERATION = uuid(500);
const cancellation: CancelManualExpenseCommand = {
  actorSubject: me.value,
  groupId: uuid(1),
  expenseId: EXPENSE,
  operationId: uuid(600),
  expectedVersion: 1,
  reason: 'test-reason-430',
};
const registered = {
  occurredOn: '2026-12-01',
  amount: 100,
  description: 'test-description-430',
  payerParticipantId: uuid(12),
  allocations: [
    { participantId: uuid(11), percentage: 50 },
    { participantId: uuid(12), percentage: 30 },
    { participantId: uuid(13), percentage: 20 },
  ],
};
const correction: CorrectManualExpenseCommand = {
  ...cancellation,
  ...registered,
  amount: 987_653,
  payerParticipantId: uuid(11),
};
/** 保存のPortを直接呼ぶときの操作。 */
const operation: ExpenseChangeOperation = {
  groupId: uuid(1),
  actorSubject: me.value,
  operationId: uuid(600),
  expenseId: EXPENSE,
  change: { kind: 'Cancel', expectedVersion: 1, reason: null },
};
const REGISTERED_AT = '2026-12-05T01:02:03.456Z';
const CHANGED_AT = '2026-12-06T04:05:06.789Z';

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
  issueCalls = 0;
  lost = false;
  version: string = EXPENSE_OPERATION_DIGEST_KEY_VERSION;

  find({ groupId, locator, fingerprint }: ExpenseOperationDigestRequest) {
    const material = this.issued.get(groupId);
    if (material === undefined) return Promise.resolve(null);
    if (this.lost) return Promise.reject(new Error('key lost'));
    const digest = (input: { purpose: string; canonicalInput: Uint8Array }) =>
      createHmac('sha256', material)
        .update(input.purpose)
        .update(input.canonicalInput)
        .digest();
    return Promise.resolve({
      locator: digest(locator),
      fingerprint: digest(fingerprint),
      digestKeyVersion: this.version,
    });
  }

  async findOrIssue(request: ExpenseOperationDigestRequest) {
    this.issueCalls += 1;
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

describe('PostgresExpenseChangeStore（#430）', () => {
  const admin = new Pool({ connectionString: TEST_DATABASE_URL });
  let sequence = 0;
  let schemaName = '';
  let pool: Pool;
  let writer: PostgresGroupStateWriter;
  let keys: TestOperationKeys;
  let alerts = 0;
  /** 変更で送ったSQLと、支出の復号・暗号化を、起きた順に記録する。 */
  let events: string[] = [];
  let broken: 'group' | 'open' | 'seal' | null = null;

  const codecWith = (
    material: number,
    onUse: (use: 'open' | 'seal') => boolean,
  ) => {
    const key = importProtectedRecordKey(new Uint8Array(32).fill(material));
    let sealCount = 0n;
    return createProtectedRecordCodec({
      keyPort: {
        allocateForSeal: () =>
          onUse('seal')
            ? Promise.resolve({
                status: 'allocated' as const,
                key,
                keyVersion: 'test-data-v1',
                nonce: randomBytes(12),
                sealCount: (sealCount += 1n),
              })
            : Promise.reject(new Error('seal failed')),
        readKey: () =>
          Promise.resolve(
            onUse('open')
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
  const groupCodec = codecWith(43, () => broken !== 'group');
  const expenseCodec = codecWith(44, (use) => {
    events.push(use);
    return broken !== use;
  });

  const openPool = (settings = '') =>
    new Pool({
      connectionString: TEST_DATABASE_URL,
      options: `-c search_path=${schemaName} ${settings}`,
      application_name: schemaName,
    });

  const membership = {
    codec: groupCodec,
    encodeAad: encodeCanonicalAad,
    accessIndexDigests: accessDigests,
    onDeniedIndexHit: () => undefined,
  };

  /** 実物の登録で支出を作る。 */
  const register = (
    expenseId: string,
    operationId = REGISTRATION_OPERATION,
    overrides: object = {},
  ): Promise<string> =>
    new RegisterManualExpenseService(
      new PostgresExpenseRegistrationStore({
        pool,
        codec: expenseCodec,
        operationDigestKeys: keys,
        onUnavailable: () => undefined,
      }),
      new PostgresExpenseRegistrationMembership(membership),
      {
        now: () => new Date(REGISTERED_AT),
        nextExpenseId: () => expenseId,
      },
    )
      .register({
        actorSubject: me.value,
        groupId: uuid(1),
        operationId,
        ...registered,
        ...overrides,
      })
      .then(
        (result) => result.expenseId,
        (error: { code: string }) => error.code,
      );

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
        groupId: group.id,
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
  const saveGroup = (group: Group, expectedVersion: number | 'Absent') =>
    inTransaction(async (client) => {
      await persist(client, group, expectedVersion);
      await client.query('COMMIT');
    });

  beforeAll(async () => {
    await admin.query('SELECT 1');
  });

  beforeEach(async () => {
    schemaName = `test_issue_430_${process.pid}_${sequence++}`;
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
    broken = null;
    keys = new TestOperationKeys();
    let recordId = 1_000;
    writer = new PostgresGroupStateWriter({
      codec: groupCodec,
      accessIndexDigests: accessDigests,
      membershipIndexKeys: createTestGroupActorMembershipIndexKeys(),
      recipientIndexKeys: createTestGroupInvitationRecipientIndexKeys(),
      now: () => new Date('2026-12-02T00:00:00.000Z'),
      nextRecordId: () => uuid((recordId += 1)),
    });
    await saveGroup(joined, 'Absent');
    await expect(register(EXPENSE)).resolves.toBe(EXPENSE);
    alerts = 0;
    events = [];
    keys.issueCalls = 0;
  });

  afterEach(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
  });

  afterAll(async () => {
    await admin.end();
  });

  const storeWith = (around: Around = (_, run) => run(), base = pool) =>
    new PostgresExpenseChangeStore({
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
        // 通知の失敗は、変更の結果にもErrorにも影響しない。
        throw new Error('alert failed');
      },
    });
  /** 変更Use Case、Group Managementの在籍確認、このAdapterを、実物どうしで組み合わせる。 */
  const change = (
    overrides: Partial<CorrectManualExpenseCommand> = {},
    around?: Around,
    base?: Pool,
    kind: 'correct' | 'cancel' = 'correct',
  ): Promise<string> => {
    const service = new ChangeManualExpenseService(
      storeWith(around, base),
      new PostgresExpenseChangeMembership(membership),
      { now: () => new Date(CHANGED_AT) },
    );
    return (
      kind === 'correct'
        ? service.correct({ ...correction, ...overrides })
        : service.cancel({ ...cancellation, ...overrides })
    ).then(
      ({ expenseId }) => expenseId,
      (error: { code: string }) => error.code,
    );
  };
  const cancel = (overrides: Partial<CancelManualExpenseCommand> = {}) =>
    change(overrides, undefined, undefined, 'cancel');

  const stored = async (expenseId = EXPENSE) => {
    const { rows } = await pool.query<ExpenseRecordRow>(
      'SELECT * FROM expense_aggregate_record WHERE expense_id = $1',
      [expenseId],
    );
    return rows[0];
  };
  /** 支出の版と、その支出の成功記録の数。 */
  const state = async (expenseId = EXPENSE) => {
    const { rowCount } = await pool.query(
      'SELECT 1 FROM expense_operation_locator WHERE expense_id = $1',
      [expenseId],
    );
    return [Number((await stored(expenseId)).aggregate_version), rowCount];
  };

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
  /** `matches`の文の直前で止まる訂正。`reached`で到達を、`resume`で再開を扱う。 */
  const changePausedBefore = (
    matches: RegExp,
    overrides: Partial<CorrectManualExpenseCommand> = {},
    then: Around = (_, run) => run(),
  ) => {
    const reached = gate();
    const resumed = gate();
    const result = change(overrides, async (sql, run, client) => {
      if (!matches.test(sql)) return run();
      reached.open();
      await resumed.opened;
      return then(sql, run, client);
    });
    return { result, reached: reached.opened, resume: resumed.open };
  };

  describe('保存と復元', () => {
    it('訂正と取消を同じ行へ保存し、復号すると全履歴と登録時の内容が戻る', async () => {
      const before = await stored();
      await expect(change()).resolves.toBe(EXPENSE);
      expect((await stored()).settlement_selectable).toBe(true);
      expect(events[0]).toBe('BEGIN ISOLATION LEVEL READ COMMITTED');
      expect(events.filter((sql) => sql === 'COMMIT')).toHaveLength(1);
      await expect(
        cancel({
          actorSubject: owner.value,
          operationId: uuid(601),
          expectedVersion: 2,
          reason: null,
        }),
      ).resolves.toBe(EXPENSE);

      const row = await stored();
      expect(await state()).toEqual([3, 3]);
      expect(row.schema_version).toBe('2');
      expect(row.created_at).toEqual(before.created_at);
      expect(row.settlement_selectable).toBe(false);
      const { expense, registeredAt } = await openExpenseRecord(
        expenseCodec,
        expenseRecordOf(row),
      );
      expect(registeredAt).toBe(REGISTERED_AT);
      expect(expense.status).toBe('Cancelled');
      expect(expense.snapshot().total.amount).toBe(987_653);
      expect(expense.snapshot().sourceOwnerSubject).toBe(me.value);
      expect(expense.initialSnapshot.total.amount).toBe(100);
      expect(
        expense.preSettlementRevisions.map((revision) => [
          revision.kind,
          revision.version,
          revision.at,
          revision.actorSubject,
          revision.actorParticipantId,
          revision.actorJoinOrder,
          revision.reason,
        ]),
      ).toEqual([
        ['Corrected', 2, CHANGED_AT, me.value, uuid(12), 2, 'test-reason-430'],
        ['Cancelled', 3, CHANGED_AT, owner.value, uuid(11), 1, null],
      ]);
      expect(keys.issueCalls).toBe(0);
      expect(alerts).toBe(0);
    });

    it('精算から外れた支出の訂正と取消を、精算の出来事を残したまま版3で保存する', async () => {
      const at = new Date(CHANGED_AT);
      const caseId = uuid(700);
      const before = await openExpenseRecord(
        expenseCodec,
        expenseRecordOf(await stored()),
      );
      const released = await sealRevisedExpenseRecord(expenseCodec, {
        ...before,
        expense: before.expense
          .startSettlement({ expectedVersion: 1, caseId, at })
          .releaseFromSettlement({ caseId, at }),
      });
      // 精算の操作のAdapterは#456で作るので、行を直接置き換える。
      await pool.query(
        `UPDATE expense_aggregate_record
            SET aggregate_version = $1, schema_version = $2, ciphertext = $3,
                nonce = $4, authentication_tag = $5, settlement_selectable = $6
          WHERE expense_id = $7`,
        [
          released.aggregateVersion,
          released.schemaVersion,
          released.ciphertext,
          released.nonce,
          released.authenticationTag,
          released.settlementSelectable,
          EXPENSE,
        ],
      );

      await expect(change({ expectedVersion: 3 })).resolves.toBe(EXPENSE);
      expect(await stored()).toMatchObject({
        aggregate_version: '4',
        schema_version: '3',
        settlement_selectable: true,
      });
      await expect(
        cancel({ operationId: uuid(601), expectedVersion: 4 }),
      ).resolves.toBe(EXPENSE);

      const row = await stored();
      expect(row).toMatchObject({
        aggregate_version: '5',
        schema_version: '3',
        settlement_selectable: false,
      });
      const { expense } = await openExpenseRecord(
        expenseCodec,
        expenseRecordOf(row),
      );
      expect(
        expense.settlementEvents.map((event) => [event.kind, event.version]),
      ).toEqual([
        ['Started', 2],
        ['Released', 3],
      ]);
      expect(
        expense.preSettlementRevisions.map(({ version }) => version),
      ).toEqual([4, 5]);
    });

    it('どの列にも、操作者・操作ID・理由・業務の値を平文で残さない', async () => {
      await change();

      const { rows } = await pool.query<{ content: string }>(
        `SELECT concat_ws('|', to_jsonb(e)::text, encode(ciphertext, 'escape'),
                  to_jsonb(l)::text, encode(locator_digest, 'escape'),
                  encode(request_fingerprint, 'escape')) AS content
           FROM expense_aggregate_record e
           JOIN expense_operation_locator l USING (group_id, expense_id)`,
      );
      expect(rows).toHaveLength(2);
      for (const { content } of rows)
        for (const secret of [
          me.value,
          uuid(600),
          uuid(11),
          'test-reason-430',
          '987653',
          'test-description-430',
          'Corrected',
        ])
          expect(content).not.toContain(secret);
    });

    it('Groupの行、支出の行の順に固定し、再送を照合し終えてから復号する', async () => {
      await change();

      const order = ['FOR SHARE', 'FOR UPDATE', 'open', 'seal'].map((step) =>
        events.findIndex((event) => event.includes(step)),
      );
      expect(order).not.toContain(-1);
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(
        events.findLastIndex((sql) => sql.includes('locator_digest = $2')),
      ).toBeLessThan(events.indexOf('open'));
    });

    it('登録者でもOwnerでもない参加者は、何も保存せずに断る', async () => {
      await expect(change({ actorSubject: other.value })).resolves.toBe(
        'NOT_FOUND',
      );
      expect(await state()).toEqual([1, 1]);
      expect(alerts).toBe(0);
    });

    it.each([
      ['鍵が未発行', false],
      ['鍵が発行済み', true],
    ])(
      '別のGroupの支出は、ない支出と同じく復号せずに断る（%s）',
      async (_, issued) => {
        await saveGroup(elsewhere, 'Absent');
        if (issued)
          await register(SECOND_EXPENSE, uuid(501), {
            groupId: uuid(3),
            payerParticipantId: uuid(31),
            allocations: [{ participantId: uuid(31), percentage: 100 }],
          });
        events = [];

        for (const expenseId of [EXPENSE, uuid(799)])
          await expect(cancel({ groupId: uuid(3), expenseId })).resolves.toBe(
            'NOT_FOUND',
          );
        expect(events.join()).toContain('FOR UPDATE');
        expect(events).not.toContain('open');
        expect(await state()).toEqual([1, 1]);
        expect(alerts).toBe(0);
      },
    );
  });

  describe('再送', () => {
    it('版が進んだ後も、退出した後も、復号せずに最初と同じ結果を返す', async () => {
      await change();
      await cancel({ operationId: uuid(601), expectedVersion: 2 });
      events = [];

      await expect(change()).resolves.toBe(EXPENSE);
      await saveGroup(left, 1);
      await expect(change()).resolves.toBe(EXPENSE);
      expect(await state()).toEqual([3, 3]);
      expect(events).not.toContain('open');
      expect(events).not.toContain('COMMIT');
    });

    it('内容・種別・支出が違う再送と、登録に使った操作IDを区別する', async () => {
      await register(SECOND_EXPENSE, uuid(501));
      await change();

      for (const refused of [
        change({ amount: 1 }),
        change({ reason: null }),
        cancel(),
        change({ expenseId: SECOND_EXPENSE }),
        change({ operationId: REGISTRATION_OPERATION, expectedVersion: 2 }),
      ])
        await expect(refused).resolves.toBe('OPERATION_MISMATCH');
      expect(await state()).toEqual([2, 2]);
      expect(await state(SECOND_EXPENSE)).toEqual([1, 1]);
    });

    it('訂正の後も、登録の再送は同じ支出を返し、変更に使った操作IDでは登録できない', async () => {
      await change();

      await expect(register(uuid(702))).resolves.toBe(EXPENSE);
      await expect(register(uuid(702), uuid(600))).resolves.toBe(
        'OPERATION_MISMATCH',
      );
      expect(await stored(uuid(702))).toBeUndefined();
      expect(await state()).toEqual([2, 2]);
    });

    it('同じ支出IDの2件目の登録は、障害にして成功記録も残さない', async () => {
      await expect(register(EXPENSE, uuid(501))).resolves.toBe('UNAVAILABLE');
      expect(await state()).toEqual([1, 1]);
    });
  });

  describe('同時の操作', () => {
    it.each<[string, () => Promise<string>, string]>([
      [
        '別の操作IDの訂正はCONFLICT',
        () => change({ operationId: uuid(601) }),
        'CONFLICT',
      ],
      [
        '別の操作IDの取消はCONFLICT',
        () => cancel({ operationId: uuid(601) }),
        'CONFLICT',
      ],
      ['同じ操作は同じ結果', () => change(), EXPENSE],
      [
        '同じ操作IDで違う内容はOPERATION_MISMATCH',
        () => change({ amount: 1 }),
        'OPERATION_MISMATCH',
      ],
    ])(
      '同じ支出へは1件だけを確定させ、待った側の%sになる',
      async (_, late, expected) => {
        const winner = changePausedBefore(/^COMMIT$/);
        await winner.reached;
        const loser = late();
        await waitUntilBlocked();
        winner.resume();

        await expect(winner.result).resolves.toBe(EXPENSE);
        await expect(loser).resolves.toBe(expected);
        expect(await state()).toEqual([2, 2]);
        expect(alerts).toBe(0);
      },
    );

    it('同じ操作IDを別の支出へ使うと1件だけが確定し、負けた側は何も残さない', async () => {
      await register(SECOND_EXPENSE, uuid(501));
      const winner = changePausedBefore(/^COMMIT$/);
      await winner.reached;
      const loser = change({ expenseId: SECOND_EXPENSE });
      await waitUntilBlocked();
      winner.resume();

      await expect(winner.result).resolves.toBe(EXPENSE);
      await expect(loser).resolves.toBe('OPERATION_MISMATCH');
      expect(await state()).toEqual([2, 2]);
      expect(await state(SECOND_EXPENSE)).toEqual([1, 1]);
      expect(alerts).toBe(0);
    });

    it('同じ操作IDの登録が変更の確定を待った場合は、支出を増やさない', async () => {
      const winner = changePausedBefore(/^COMMIT$/);
      await winner.reached;
      const loser = register(uuid(702), uuid(600));
      await waitUntilBlocked();
      winner.resume();

      await expect(winner.result).resolves.toBe(EXPENSE);
      await expect(loser).resolves.toBe('OPERATION_MISMATCH');
      expect(await stored(uuid(702))).toBeUndefined();
      expect(await state()).toEqual([2, 2]);
    });

    it('先に進んだ側がrollbackすれば、待っていた側が確定する', async () => {
      const failing = changePausedBefore(
        /^COMMIT$/,
        {},
        async (_, __, client) => {
          await client.query('ROLLBACK');
          throw new Error('commit refused');
        },
      );
      await failing.reached;
      const waiting = change({ operationId: uuid(601) });
      await waitUntilBlocked();
      failing.resume();

      await expect(failing.result).resolves.toBe('UNAVAILABLE');
      await expect(waiting).resolves.toBe(EXPENSE);
      expect(await state()).toEqual([2, 2]);
    });
  });

  describe('退出・Owner移譲・Group終了との競合', () => {
    it.each([
      ['退出した登録者', left, me, 'NOT_FOUND', 1],
      ['移譲した元のOwner', transferred, owner, 'NOT_FOUND', 1],
      ['移譲された新しいOwner', transferred, other, EXPENSE, 2],
      ['Closing開始後の登録者', closing, me, 'NOT_FOUND', 1],
    ])(
      '先に確定した変更を反映する（%s）',
      async (_, changed, actor, expected, version) => {
        await inTransaction(async (client) => {
          await persist(client, changed, 1);
          const pending = change({ actorSubject: actor.value });
          await waitUntilBlocked();
          await client.query('COMMIT');
          await expect(pending).resolves.toBe(expected);
        });
        expect(await state()).toEqual([version, version]);
        expect(alerts).toBe(0);
      },
    );

    it.each([
      ['退出', left],
      ['Owner移譲', transferred],
      ['Closing開始', closing],
    ])('訂正が先なら、%sは訂正のcommitまで待つ', async (_, changed) => {
      const changing = changePausedBefore(/^COMMIT$/);
      await changing.reached;
      let saved = false;
      const saving = saveGroup(changed, 1).then(() => (saved = true));
      await waitUntilBlocked();
      expect(saved).toBe(false);
      changing.resume();

      await expect(changing.result).resolves.toBe(EXPENSE);
      await saving;
      expect(await state()).toEqual([2, 2]);
    });

    it('待つ間に同じ操作が確定していれば、先に退出していても同じ結果を返す', async () => {
      const late = changePausedBefore(/FOR SHARE/);
      await late.reached;
      await change();
      await inTransaction(async (client) => {
        await persist(client, left, 1);
        late.resume();
        await waitUntilBlocked();
        await client.query('COMMIT');
      });

      await expect(late.result).resolves.toBe(EXPENSE);
      expect(await state()).toEqual([2, 2]);
    });
  });

  describe('再送照合用の鍵', () => {
    it('不在のGroupは障害にせず、鍵も発行しない', async () => {
      await expect(cancel({ groupId: uuid(9) })).resolves.toBe('NOT_FOUND');
      expect(keys.issueCalls).toBe(0);
      expect(alerts).toBe(0);
    });

    it('待つ間に最初の登録が鍵を発行した支出も、変更できる', async () => {
      await saveGroup(elsewhere, 'Absent');
      const content = {
        groupId: uuid(3),
        payerParticipantId: uuid(31),
        allocations: [{ participantId: uuid(31), percentage: 100 }],
      };
      const late = changePausedBefore(/FOR SHARE/, {
        ...content,
        expenseId: SECOND_EXPENSE,
      });
      await late.reached;
      await register(SECOND_EXPENSE, uuid(501), content);
      late.resume();

      await expect(late.result).resolves.toBe(SECOND_EXPENSE);
      expect(await state(SECOND_EXPENSE)).toEqual([2, 2]);
    });

    it.each<[string, () => unknown]>([
      ['発行済みの鍵の喪失', () => (keys.lost = true)],
      ['知らない鍵版', () => (keys.version = 'expense-operation-v2')],
      ['成功記録があるのに未発行と答える鍵', () => keys.issued.clear()],
      [
        '支出だけがあるのに未発行と答える鍵',
        async () => {
          keys.issued.clear();
          await pool.query('DELETE FROM expense_operation_locator');
        },
      ],
    ])('%sは障害にし、何も変えない', async (_, breakKeys) => {
      await breakKeys();

      // 版が違う操作でも、競合ではなく障害として知らせる。
      await expect(change({ expectedVersion: 9 })).resolves.toBe('UNAVAILABLE');
      expect((await stored()).aggregate_version).toBe('1');
      expect(keys.issueCalls).toBe(0);
      expect(alerts).toBe(1);
    });
  });

  describe('途中の失敗', () => {
    /** DBでも失敗させ、Transactionを中断状態にする。 */
    const failAt =
      (matches: string): Around =>
      (sql, run, client) =>
        sql.includes(matches) ? client.query('SELECT 1 / 0') : run();
    /** 行の更新の直前に、固定した行を同じTransactionの中で書き換える。 */
    const tamperWith =
      (assignment: string): Around =>
      async (sql, run, client) => {
        if (sql.includes('UPDATE expense_aggregate_record'))
          await client.query(
            `UPDATE expense_aggregate_record SET ${assignment}`,
          );
        return run();
      };

    it.each<[string, typeof broken, Around | undefined]>([
      ['在籍確認の復号', 'group', undefined],
      ['支出の復号', 'open', undefined],
      ['支出の暗号化', 'seal', undefined],
      ['Transactionの開始', null, failAt('BEGIN')],
      ['支出の固定', null, failAt('FOR UPDATE')],
      ['支出の更新', null, failAt('UPDATE expense_aggregate_record')],
      ['成功記録の保存', null, failAt('INSERT INTO')],
      ['直前の版の不一致', null, tamperWith('aggregate_version = 5')],
      [
        '登録時刻の不一致',
        null,
        tamperWith("created_at = created_at + interval '1 ms'"),
      ],
    ])(
      '%sで失敗したら全体を取り消し、同じ操作の再試行で確定する',
      async (_, part, around) => {
        const before = await stored();
        broken = part;
        await expect(change({}, around)).resolves.toBe('UNAVAILABLE');
        expect(await stored()).toEqual(before);
        expect(await state()).toEqual([1, 1]);
        expect(alerts).toBe(1);

        broken = null;
        await expect(change()).resolves.toBe(EXPENSE);
        expect(await state()).toEqual([2, 2]);
      },
    );

    it('支出の行のLock timeoutは障害にし、自動で再実行しない', async () => {
      const impatient = openPool('-c lock_timeout=100');
      try {
        const holder = changePausedBefore(/^COMMIT$/);
        await holder.reached;
        events = [];
        await expect(
          change({ operationId: uuid(601) }, undefined, impatient),
        ).resolves.toBe('UNAVAILABLE');
        expect(events.filter((sql) => sql.startsWith('BEGIN'))).toHaveLength(1);
        expect(events).not.toContain('COMMIT');
        expect(alerts).toBe(1);
        holder.resume();
        await expect(holder.result).resolves.toBe(EXPENSE);
        expect(await state()).toEqual([2, 2]);
      } finally {
        await impatient.end();
      }
    });

    it('COMMITの応答を失ったら障害にして接続を破棄し、再試行で確定済みの結果を返す', async () => {
      const separate = openPool();
      try {
        const lostResponse: Around = async (sql, run) => {
          const result = await run();
          if (sql === 'COMMIT') throw new Error('connection lost');
          return result;
        };
        await expect(change({}, lostResponse, separate)).resolves.toBe(
          'UNAVAILABLE',
        );
        expect(separate.totalCount).toBe(0);
        expect(events.filter((sql) => sql === 'COMMIT')).toHaveLength(1);
        expect(events.at(-1)).toBe('COMMIT');
        expect(alerts).toBe(1);

        await expect(change()).resolves.toBe(EXPENSE);
        expect(await state()).toEqual([2, 2]);
      } finally {
        await separate.end();
      }
    });

    it('操作と違う支出を保存する決定は、障害にして何も変えない', async () => {
      await register(SECOND_EXPENSE, uuid(501));
      const { expense, registeredAt } = await openExpenseRecord(
        expenseCodec,
        expenseRecordOf(await stored(SECOND_EXPENSE)),
      );
      const cancelled = expense.cancelBeforeSettlement({
        actor: {
          subject: me.value,
          participantId: uuid(12),
          joinOrder: 2,
          isCurrentOwner: false,
        },
        expectedVersion: 1,
        at: new Date(CHANGED_AT),
        reason: null,
      });

      await expect(
        storeWith().transact(operation, () =>
          Promise.resolve({
            kind: 'Commit',
            registration: { expense: cancelled, registeredAt },
            result: null,
          }),
        ),
      ).rejects.toBeInstanceOf(ExpenseChangeUnavailable);
      expect(await state()).toEqual([1, 1]);
      expect(await state(SECOND_EXPENSE)).toEqual([1, 1]);
    });

    it('失敗は固定のErrorにし、判断と通知の例外を引き継がない', async () => {
      const failure: unknown = await storeWith()
        .transact(operation, () =>
          Promise.reject(new Error(`secret ${me.value}`)),
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ExpenseChangeUnavailable);
      expect((failure as Error).message).toBe('Expense change unavailable');
      expect((failure as Error).cause).toBeUndefined();
      expect(alerts).toBe(1);
    });

    it('判断が終わった後は、渡した能力をどれも使えない', async () => {
      const outcome = await storeWith().transact(operation, async (scope) => ({
        kind: 'Rollback',
        result: { scope, locked: await scope.lockExpense() },
      }));
      if (outcome.kind !== 'Completed') return expect.unreachable();
      const { scope, locked } = outcome.result;
      const sent = events.length;

      for (const use of [
        () => scope.query.query('SELECT 1'),
        () => scope.findReplay(),
        () => scope.lockExpense(),
        () => locked!.restore(),
      ])
        await expect(use()).rejects.toThrow();
      expect(events).toHaveLength(sent);
    });
  });
});
