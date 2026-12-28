import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Client, Pool } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { migrateAuthenticationDevelopmentDatabase } from '../dev/authentication-development-migrations.js';
import {
  expenseRecordingDevelopmentTables,
  openAuthenticationDevelopmentRuntime,
} from '../dev/authentication-development-runtime.js';
import { createAuthenticationDevelopmentServer } from '../dev/authentication-development-server.js';
import { businessPoolSettings } from '../dev/development-business-pool.js';
import type { ExpenseRecordingDevelopmentKeys } from '../dev/expense-recording-development-keys.js';
import { createGroupManagementDevelopmentRecords } from '../dev/group-management-development-composition.js';
import type { GroupManagementDevelopmentKeys } from '../dev/group-management-development-keys.js';
import { GroupCommandService } from '../src/group-management/application/group-command-service.js';
import { actorAccessIndexDigestInput } from '../src/group-management/application/group-policy-digest.js';
import { OperationId } from '../src/group-management/application/group-repository.js';
import {
  ActorSubject,
  GroupId,
  ParticipantId,
  UtcInstant,
} from '../src/group-management/domain/group.js';
import { PostgresGroupRepository } from '../src/group-management/infrastructure/postgres/group-repository.js';
import { GoogleIdTokenVerifier } from '../src/shared/infrastructure/authentication/google-id-token-verifier.js';

// 開発Runtimeが生成した使い捨て鍵を観測する。Provider自体は実物のまま使う。
const created = vi.hoisted(() => ({
  groupKeys: [] as GroupManagementDevelopmentKeys[],
  expenseKeys: [] as ExpenseRecordingDevelopmentKeys[],
}));
vi.mock(
  '../dev/group-management-development-keys.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../dev/group-management-development-keys.js')
      >();
    return {
      ...actual,
      createGroupManagementDevelopmentKeys: () => {
        const keys = actual.createGroupManagementDevelopmentKeys();
        created.groupKeys.push(keys);
        return keys;
      },
    };
  },
);
vi.mock(
  '../dev/expense-recording-development-keys.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../dev/expense-recording-development-keys.js')
      >();
    return {
      ...actual,
      createExpenseRecordingDevelopmentKeys: () => {
        const keys = actual.createExpenseRecordingDevelopmentKeys();
        created.expenseKeys.push(keys);
        return keys;
      },
    };
  },
);

const url =
  process.env.TEST_DATABASE_URL ??
  'postgresql://kakei:kakei_local_password@localhost:5432/kakei_test';
const origin = 'http://localhost:3000';
const businessApplication = 'kakei-group-disposable-development';
const canonicalUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Body = {
  data?: Record<string, unknown> | null;
  errors?: { message?: string; extensions?: { code?: string } }[];
};
type Actor = { cookie: string; csrfToken: string };
type Participant = { participantId: string; joinOrder: number; isMe: boolean };
type Allocation = { participantId: string; percentage: number };
type Expense = { expenseId: string } & Record<string, unknown>;

const operations = {
  register:
    'mutation Register($input: RegisterExpenseInput!) { registerExpense(input: $input) { expenseId } }',
  list: 'query List($groupId: ID!, $after: ID) { groupExpenses(groupId: $groupId, after: $after) { items { expenseId occurredOn registeredAt amount description payer { participantId joinOrder } allocations { participant { participantId joinOrder } percentage burden } } hasMore } }',
  createGroup:
    'mutation Create($input: CreateGroupInput!) { createGroup(input: $input) { groupId } }',
  overview:
    'query Overview($groupId: ID!) { group(groupId: $groupId) { version activeParticipants { participantId joinOrder isMe } } }',
  issue: 'mutation Issue { issueRecipientCode { code } }',
  enter:
    'mutation Enter($input: CreateInvitationFromRecipientCodeInput!) { createInvitationFromRecipientCode(input: $input) { invitationId } }',
  accept:
    'mutation Accept($input: AcceptInvitationInput!) { acceptInvitation(input: $input) { groupId } }',
} as const;

describe('開発Compositionの支出の登録と一覧（#389、実PG17・/graphql経由）', () => {
  const observer = new Client({ connectionString: url });
  let databaseName = '';
  let connectionString = '';
  let database: Client;
  let logs: unknown[][] = [];
  let spies: MockInstance[] = [];
  const env = () => ({
    NODE_ENV: 'development',
    AUTH_DEV_DATABASE_URL: connectionString,
    GOOGLE_CLIENT_ID: 'synthetic-client.apps.googleusercontent.com',
  });
  const count = async (table: string) =>
    (
      await database.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM ${table}`,
      )
    ).rows[0].count;
  /** 業務Poolの接続のうち、Lockを待つものの数。 */
  const waitingForLock = async () =>
    (
      await observer.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=$1 AND application_name=$2 AND wait_event_type='Lock'",
        [databaseName, businessApplication],
      )
    ).rows[0].count;

  beforeAll(async () => {
    await observer.connect();
    const info = (
      await observer.query<{ name: string; version: string }>(
        "SELECT current_database() AS name,current_setting('server_version_num') AS version",
      )
    ).rows[0];
    if (
      !info.name.endsWith('_test') ||
      Number(info.version) < 170000 ||
      Number(info.version) >= 180000
    )
      throw new Error('専用PG17 Test DBが必要');
  });
  beforeEach(async () => {
    databaseName =
      'synthetic_389_' + randomUUID().replaceAll('-', '') + '_auth_dev';
    await observer.query('CREATE DATABASE ' + databaseName);
    const target = new URL(url);
    target.pathname = '/' + databaseName;
    connectionString = target.toString();
    database = new Client({ connectionString });
    await database.connect();
    await migrateAuthenticationDevelopmentDatabase(env());
    logs = [];
    spies = (['error', 'warn', 'log', 'info', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args);
      }),
    );
  });
  afterEach(async () => {
    for (const spy of spies) spy.mockRestore();
    vi.restoreAllMocks();
    await database.end();
    await observer.query('DROP DATABASE ' + databaseName + ' WITH (FORCE)');
  });
  afterAll(async () => {
    await observer.end();
  });

  /** 実Runtimeと実Node Serverを起動し、終了時に必ず閉じる。 */
  const withServer = async (
    work: (base: string) => Promise<void>,
    lost: () => void = vi.fn(),
  ) => {
    const runtime = await openAuthenticationDevelopmentRuntime(env(), lost);
    const server = createAuthenticationDevelopmentServer(runtime);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    vi.spyOn(GoogleIdTokenVerifier.prototype, 'verify').mockImplementation(
      (input) =>
        Promise.resolve({
          status: 'verified',
          identity: {
            issuer: 'https://accounts.google.com',
            subject: String(input.idToken),
          },
        }),
    );
    try {
      const { port } = server.address() as AddressInfo;
      await work('http://127.0.0.1:' + port);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      await runtime.close();
    }
  };
  /** 合成のGoogle本人でログインし、Session CookieとCSRF Tokenを返す。 */
  const login = async (base: string, who: string): Promise<Actor> => {
    const headers = {
      Origin: origin,
      'X-Kakei-Request': '1',
      'Content-Type': 'application/json',
    };
    const begin = await fetch(base + '/auth/google/attempt', {
      method: 'POST',
      headers,
      body: '{}',
    });
    const attempt = (await begin.json()) as { csrfToken: string };
    const done = await fetch(base + '/auth/google/login', {
      method: 'POST',
      headers: {
        ...headers,
        Cookie: begin.headers.getSetCookie()[0].split(';')[0],
        'X-CSRF-Token': attempt.csrfToken,
      },
      body: JSON.stringify({ credential: 'synthetic-389-' + who }),
    });
    expect(done.status).toBe(204);
    const cookie = done.headers
      .getSetCookie()
      .find((value) => value.startsWith('kakei_dev_auth_session='))!
      .split(';')[0];
    const session = await fetch(base + '/auth/session', {
      headers: { 'X-Kakei-Request': '1', Cookie: cookie },
    });
    return {
      cookie,
      csrfToken: ((await session.json()) as { csrfToken: string }).csrfToken,
    };
  };
  const post = async (
    base: string,
    query: string,
    actor: Partial<Actor>,
    variables?: object,
  ): Promise<Body> => {
    const response = await fetch(base + '/graphql', {
      method: 'POST',
      headers: {
        Origin: origin,
        'X-Kakei-Request': '1',
        'Content-Type': 'application/json',
        ...(actor.cookie ? { Cookie: actor.cookie } : {}),
        ...(actor.csrfToken ? { 'X-CSRF-Token': actor.csrfToken } : {}),
      },
      body: JSON.stringify({ query, variables }),
    });
    expect(response.headers.get('cache-control')).toBe('no-store');
    return (await response.json()) as Body;
  };
  const data = <T>(body: Body, field: string): T => {
    expect(body.errors).toBeUndefined();
    return body.data![field] as T;
  };
  const code = (body: Body) => body.errors?.[0]?.extensions?.code;
  /** `requestId`以外の公開Errorの形。区別しない拒否が同じ形かを比べる。 */
  const shape = (body: Body) => ({
    data: body.data,
    errors: body.errors?.map(({ message, extensions }) => ({
      message,
      code: extensions?.code,
    })),
  });

  const createGroup = async (base: string, owner: Actor) =>
    data<{ groupId: string }>(
      await post(base, operations.createGroup, owner, {
        input: { operationId: randomUUID() },
      }),
      'createGroup',
    ).groupId;
  const overview = async (base: string, actor: Actor, groupId: string) =>
    data<{ version: number; activeParticipants: Participant[] }>(
      await post(base, operations.overview, actor, { groupId }),
      'group',
    );
  /** 公開された招待の操作で参加させる。 */
  const join = async (
    base: string,
    owner: Actor,
    recipient: Actor,
    groupId: string,
  ) => {
    const issued = data<{ code: string }>(
      await post(base, operations.issue, recipient),
      'issueRecipientCode',
    );
    const { invitationId } = data<{ invitationId: string }>(
      await post(base, operations.enter, owner, {
        input: {
          code: issued.code,
          groupId,
          expectedVersion: (await overview(base, owner, groupId)).version,
          operationId: randomUUID(),
        },
      }),
      'createInvitationFromRecipientCode',
    );
    data(
      await post(base, operations.accept, recipient, {
        input: {
          groupId,
          invitationId,
          expectedVersion: (await overview(base, owner, groupId)).version,
          operationId: randomUUID(),
        },
      }),
      'acceptInvitation',
    );
  };
  /** 退出はまだ公開していないので、Runtimeと同じ鍵で内部Commandを使う。 */
  const leave = async (
    groupId: string,
    participantId: string,
    expectedVersion: number,
  ) => {
    const pool = new Pool({ connectionString, max: 1 });
    try {
      const repository = new PostgresGroupRepository({
        pool,
        ...createGroupManagementDevelopmentRecords(created.groupKeys.at(-1)!),
      });
      const loaded = await repository.load(GroupId.from(groupId));
      const { subject: actorSubject } = loaded!.group.participants.find(
        ({ id }) => id.value === participantId,
      )!;
      const unused = () => {
        throw new Error('退出では使わない');
      };
      await new GroupCommandService(repository, {
        nextGroupId: unused,
        nextParticipantId: unused,
        nextInvitationId: unused,
        nextCloseIntentId: unused,
        now: () => UtcInstant.from(new Date()),
      }).leaveGroup({
        actorSubject,
        operationId: OperationId.from(randomUUID()),
        groupId: GroupId.from(groupId),
        participantId: ParticipantId.from(participantId),
        expectedVersion,
      });
    } finally {
      await pool.end();
    }
  };

  /** 1人なら100%、2人なら70%と30%。 */
  const split = (ids: readonly string[]): Allocation[] =>
    ids.map((participantId, index) => ({
      participantId,
      percentage: ids.length === 1 ? 100 : [70, 30][index],
    }));
  const inputFor = (
    groupId: string,
    participantIds: readonly string[],
    overrides: object = {},
  ) => ({
    groupId,
    operationId: randomUUID(),
    occurredOn: '2026-12-01',
    amount: 1001,
    description: '合成の買い物',
    payerParticipantId: participantIds[0],
    allocations: split(participantIds),
    ...overrides,
  });
  const register = (base: string, actor: Partial<Actor>, input: object) =>
    post(base, operations.register, actor, { input });
  const registered = async (base: string, actor: Actor, input: object) =>
    data<{ expenseId: string }>(
      await register(base, actor, input),
      'registerExpense',
    ).expenseId;
  const list = (
    base: string,
    actor: Partial<Actor>,
    groupId: string,
    after?: string,
  ) => post(base, operations.list, actor, { groupId, after });
  const listed = async (
    base: string,
    actor: Actor,
    groupId: string,
    after?: string,
  ) =>
    data<{ items: Expense[]; hasMore: boolean }>(
      await list(base, actor, groupId, after),
      'groupExpenses',
    );
  /** Owner1人のGroupと、そのOwnerの参加者ID。 */
  const soloGroup = async (base: string, owner: Actor) => {
    const groupId = await createGroup(base, owner);
    const [me] = (await overview(base, owner, groupId)).activeParticipants;
    return { groupId, participantId: me.participantId };
  };
  /** OwnerとMemberのGroupと、参加順の参加者ID。 */
  const sharedGroup = async (base: string, owner: Actor, member: Actor) => {
    const groupId = await createGroup(base, owner);
    await join(base, owner, member, groupId);
    const { version, activeParticipants } = await overview(
      base,
      owner,
      groupId,
    );
    const ids = activeParticipants.map(({ participantId }) => participantId);
    expect(ids).toHaveLength(2);
    return { groupId, version, ids };
  };
  /** 別の接続でLockを持つ間に処理を始め、待ったことを確かめてから続ける。 */
  const whileLocked = async <T>(
    sql: string,
    values: unknown[],
    work: (release: () => Promise<unknown>) => Promise<T>,
  ): Promise<T> => {
    const blocker = new Client({ connectionString });
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(sql, values);
      return await work(() => blocker.query('ROLLBACK'));
    } finally {
      await blocker.end();
    }
  };

  it('登録した支出を同じGroupの参加者が一覧で読め、再送は増やさず、保存した行とLogへ値を残さない', async () => {
    await withServer(async (base) => {
      const owner = await login(base, 'owner');
      const member = await login(base, 'member');
      const { groupId, ids } = await sharedGroup(base, owner, member);
      const input = inputFor(groupId, ids, { payerParticipantId: ids[1] });

      // 本人性とCSRFを確かめる前には保存しない。
      expect(
        code(await register(base, { csrfToken: owner.csrfToken }, input)),
      ).toBe('AUTHENTICATION_REQUIRED');
      expect(code(await list(base, {}, groupId))).toBe(
        'AUTHENTICATION_REQUIRED',
      );
      expect(
        code(
          await register(
            base,
            { cookie: owner.cookie, csrfToken: member.csrfToken },
            input,
          ),
        ),
      ).toBe('REQUEST_REJECTED');
      expect(await count('expense_aggregate_record')).toBe(0);
      expect(await listed(base, owner, groupId)).toEqual({
        items: [],
        hasMore: false,
      });

      const expenseId = await registered(base, owner, input);
      expect(expenseId).toMatch(canonicalUuid);
      const page = await listed(base, member, groupId);
      expect(page).toEqual({
        items: [
          {
            expenseId,
            occurredOn: '2026-12-01',
            registeredAt: expect.stringMatching(
              /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
            ) as string,
            amount: 1001,
            description: '合成の買い物',
            payer: { participantId: ids[1], joinOrder: 2 },
            allocations: [
              {
                participant: { participantId: ids[0], joinOrder: 1 },
                percentage: 70,
                burden: 701,
              },
              {
                participant: { participantId: ids[1], joinOrder: 2 },
                percentage: 30,
                burden: 300,
              },
            ],
          },
        ],
        hasMore: false,
      });
      expect(await listed(base, owner, groupId)).toEqual(page);

      // 割合の並び順は内容の違いにしない。別の操作者の同じ操作IDは別の操作である。
      expect(
        await registered(base, owner, {
          ...input,
          allocations: [...input.allocations].reverse(),
        }),
      ).toBe(expenseId);
      expect(
        code(await register(base, owner, { ...input, amount: 1002 })),
      ).toBe('OPERATION_MISMATCH');
      expect(await count('expense_aggregate_record')).toBe(1);
      expect(await registered(base, member, input)).not.toBe(expenseId);
      expect(await count('expense_aggregate_record')).toBe(2);

      const stored = await database.query<{ row: string }>(
        "SELECT to_jsonb(e)::text || encode(e.ciphertext, 'escape') AS row FROM expense_aggregate_record e UNION ALL SELECT to_jsonb(l)::text FROM expense_operation_locator l",
      );
      const actors = await database.query<{ actor_id: string }>(
        'SELECT actor_id FROM authentication.actor',
      );
      const text = stored.rows.map(({ row }) => row).join();
      for (const secret of [
        ...ids,
        ...actors.rows.map(({ actor_id }) => actor_id),
        input.operationId,
        'occurredOn',
        '合成の買い物',
      ])
        expect(text).not.toContain(secret);
      expect(logs).toEqual([]);
    });
  }, 30_000);

  it('不在・非在籍・退出済みは同じNOT_FOUNDで、参加者IDを知っていても別のGroupや退出者を含む登録はできない', async () => {
    await withServer(async (base) => {
      const owner = await login(base, 'owner');
      const member = await login(base, 'member');
      const stranger = await login(base, 'stranger');
      const { groupId, version, ids } = await sharedGroup(base, owner, member);
      const foreign = await soloGroup(base, stranger);
      const beforeLeaving = inputFor(groupId, ids);
      const expenseId = await registered(base, member, beforeLeaving);

      const conflicts = [
        // 別のGroupの参加者を含む、参加者が足りない、別のGroupの参加者だけ。
        inputFor(groupId, [ids[0], foreign.participantId]),
        inputFor(groupId, [ids[0]]),
        inputFor(groupId, [foreign.participantId]),
      ];
      for (const input of conflicts)
        expect(code(await register(base, owner, input))).toBe('CONFLICT');

      await leave(groupId, ids[1], version);
      // 退出した参加者は、割合にも実支払者にも指定できない。
      expect(
        code(
          await register(
            base,
            owner,
            inputFor(groupId, ids, { payerParticipantId: ids[1] }),
          ),
        ),
      ).toBe('CONFLICT');

      const absent = randomUUID();
      const missing = shape(
        await register(base, stranger, inputFor(absent, ids)),
      );
      expect(missing.errors?.map((error) => error.code)).toEqual(['NOT_FOUND']);
      for (const actor of [stranger, member])
        for (const participantIds of [ids, [ids[0]]])
          expect(
            shape(
              await register(base, actor, inputFor(groupId, participantIds)),
            ),
          ).toEqual(missing);
      const unseen = shape(await list(base, stranger, absent));
      expect(unseen.errors?.map((error) => error.code)).toEqual(['NOT_FOUND']);
      for (const actor of [stranger, member])
        for (const after of [undefined, expenseId, randomUUID()])
          expect(shape(await list(base, actor, groupId, after))).toEqual(
            unseen,
          );

      // 確定済みの操作は、退出した後の再送でも同じ結果を返す（ADR-1 §2）。
      expect(await registered(base, member, beforeLeaving)).toBe(expenseId);
      expect(await count('expense_aggregate_record')).toBe(1);
      expect((await listed(base, owner, groupId)).items).toHaveLength(1);
      expect(logs).toEqual([]);
    });
  }, 30_000);

  it('入力違反を保存せず、20件を超える一覧の続きを重複も欠けもなく読める', async () => {
    await withServer(async (base) => {
      const owner = await login(base, 'owner');
      const { groupId, participantId } = await soloGroup(base, owner);
      const other = await soloGroup(base, owner);
      const only = [participantId];
      for (const overrides of [
        { groupId: 'not-a-uuid' },
        { operationId: 'not-a-uuid' },
        { amount: 0 },
        { occurredOn: '2026-02-30' },
        { occurredOn: '2999-01-01' },
        { description: ' 前の空白' },
        { payerParticipantId: other.participantId },
        { allocations: [{ participantId, percentage: 90 }] },
      ])
        expect(
          code(await register(base, owner, inputFor(groupId, only, overrides))),
        ).toBe('INVALID_INPUT');
      expect(
        code(
          await register(
            base,
            owner,
            inputFor(groupId, only, { amount: 2_147_483_648 }),
          ),
        ),
      ).toBe('INVALID_REQUEST');
      expect(await count('expense_aggregate_record')).toBe(0);

      const ids: string[] = [];
      for (let index = 0; index < 21; index++)
        ids.push(
          await registered(
            base,
            owner,
            inputFor(groupId, only, { amount: index + 1, description: null }),
          ),
        );
      const elsewhere = await registered(
        base,
        owner,
        inputFor(other.groupId, [other.participantId]),
      );

      const first = await listed(base, owner, groupId);
      expect(first.items).toHaveLength(20);
      expect(first.hasMore).toBe(true);
      const rest = await listed(
        base,
        owner,
        groupId,
        first.items.at(-1)!.expenseId,
      );
      expect(rest.items).toHaveLength(1);
      expect(rest.hasMore).toBe(false);
      const all = [...first.items, ...rest.items];
      expect(new Set(all.map((item) => item.expenseId))).toEqual(new Set(ids));
      const times = all.map((item) => item.registeredAt as string);
      expect(times).toEqual([...times].sort().reverse());

      for (const after of [elsewhere, randomUUID(), 'not-a-uuid'])
        expect(code(await list(base, owner, groupId, after))).toBe(
          'INVALID_INPUT',
        );
      expect(logs).toEqual([]);
    });
  }, 30_000);

  it.each([
    ['別の操作なら、鍵が1つに確定して両方を保存する', false],
    ['同じ操作なら、1件に確定して同じ結果を返す', true],
  ])(
    '最初の支出を2つ同時に登録し、%s',
    async (_case, same) => {
      await withServer(async (base) => {
        const owner = await login(base, 'owner');
        // 同じSessionの要求は認証leaseで直列になるので、同じ本人の別のSessionから同時に送る。
        const sessions = [owner, await login(base, 'owner')];
        const { groupId, participantId } = await soloGroup(base, owner);
        const first = inputFor(groupId, [participantId]);
        const inputs = [
          first,
          same ? first : { ...first, operationId: randomUUID() },
        ];
        const { operationDigestKeys } = created.expenseKeys.at(-1)!;
        const found = vi.spyOn(operationDigestKeys, 'find');
        const issued = vi.spyOn(operationDigestKeys, 'findOrIssue');
        // どちらも鍵が未発行と分かった後で止め、同時に発行へ進ませる。
        const results = await whileLocked(
          'LOCK TABLE expense_operation_locator IN ACCESS EXCLUSIVE MODE',
          [],
          async (release) => {
            const pending = Promise.all(
              inputs.map((input, index) =>
                registered(base, sessions[index], input),
              ),
            );
            await vi.waitFor(async () =>
              expect(await waitingForLock()).toBe(2),
            );
            const before = await Promise.all(
              found.mock.results.map(({ value }) => value as unknown),
            );
            expect(before).toEqual([null, null]);
            await release();
            return pending;
          },
        );
        // 別の操作なら、未発行と答えた後に、両方が発行を求めた。
        if (!same) expect(issued).toHaveBeenCalledTimes(2);
        expect(new Set(results).size).toBe(same ? 1 : 2);
        const total = same ? 1 : 2;
        expect(await count('expense_aggregate_record')).toBe(total);
        expect(await count('expense_operation_locator')).toBe(total);
        // 1つの鍵に確定したので、どちらの再送も記録と一致し、どちらの支出も読める。
        for (const [index, input] of inputs.entries())
          expect(await registered(base, owner, input)).toBe(results[index]);
        expect(await count('expense_aggregate_record')).toBe(total);
        expect(
          new Set(
            (await listed(base, owner, groupId)).items.map(
              (item) => item.expenseId,
            ),
          ),
        ).toEqual(new Set(results));
        expect(logs).toEqual([]);
      });
    },
    30_000,
  );

  it('GroupのLockを待つ登録と一覧は業務PoolのLock timeoutで終わり、支出を保存せず、同じ操作で再試行できる', async () => {
    await withServer(async (base) => {
      const owner = await login(base, 'owner');
      const { groupId, participantId } = await soloGroup(base, owner);
      const input = inputFor(groupId, [participantId]);
      await whileLocked(
        'SELECT 1 FROM group_aggregate_record WHERE group_id=$1 FOR UPDATE',
        [groupId],
        async () => {
          for (const [work, alert] of [
            [
              () => register(base, owner, input),
              'EXPENSE_REGISTRATION_UNAVAILABLE',
            ],
            [() => list(base, owner, groupId), 'EXPENSE_LIST_UNAVAILABLE'],
          ] as const) {
            logs = [];
            const started = performance.now();
            const body = await work();
            const elapsed = performance.now() - started;
            expect(code(body)).toBe('SERVICE_UNAVAILABLE');
            expect(elapsed).toBeGreaterThanOrEqual(
              businessPoolSettings.lockTimeoutMillis - 100,
            );
            expect(elapsed).toBeLessThan(
              businessPoolSettings.statementTimeoutMillis,
            );
            expect(logs).toEqual([[alert]]);
          }
        },
      );
      expect(await count('expense_aggregate_record')).toBe(0);
      const expenseId = await registered(base, owner, input);
      expect((await listed(base, owner, groupId)).items[0].expenseId).toBe(
        expenseId,
      );
    });
  }, 30_000);

  it('待機中の業務接続が切れてもProcessは落ちず、次の登録と一覧が成功する', async () => {
    await withServer(async (base) => {
      const owner = await login(base, 'owner');
      const { groupId, participantId } = await soloGroup(base, owner);
      await registered(base, owner, inputFor(groupId, [participantId]));
      const severed = await observer.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND application_name=$2',
        [databaseName, businessApplication],
      );
      expect(severed.rowCount).toBeGreaterThan(0);
      // 切断がPoolへ届くまでの短い間だけ、切れた接続を借りうる。
      const input = inputFor(groupId, [participantId]);
      await vi.waitFor(async () => {
        await registered(base, owner, input);
      });
      expect((await listed(base, owner, groupId)).items).toHaveLength(2);
    });
  }, 30_000);

  it('読めない支出・在籍確認の準備の障害・在籍の不整合を、別の固定Codeで通知し、Group ID以外を出さない', async () => {
    await withServer(async (base) => {
      const owner = await login(base, 'owner');
      const { groupId, participantId } = await soloGroup(base, owner);
      await registered(base, owner, inputFor(groupId, [participantId]));

      await database.query(
        "UPDATE expense_aggregate_record SET created_at = created_at - interval '1 second'",
      );
      expect(code(await list(base, owner, groupId))).toBe(
        'SERVICE_UNAVAILABLE',
      );
      expect(logs).toEqual([['EXPENSE_RECORD_UNAVAILABLE']]);

      // 在籍確認の鍵の障害は、Groupの有無によらず同じ結果と通知になる。
      const digest = vi
        .spyOn(created.groupKeys.at(-1)!.policyDigests, 'digest')
        .mockRejectedValue(new Error('synthetic/secret-detail'));
      for (const target of [groupId, randomUUID()]) {
        logs = [];
        const bodies = [
          await register(base, owner, inputFor(target, [participantId])),
          await list(base, owner, target),
        ];
        expect(bodies.map(code)).toEqual([
          'SERVICE_UNAVAILABLE',
          'SERVICE_UNAVAILABLE',
        ]);
        expect(JSON.stringify(bodies)).not.toContain('synthetic');
        expect(logs).toEqual([
          ['EXPENSE_MEMBERSHIP_UNAVAILABLE'],
          ['EXPENSE_MEMBERSHIP_UNAVAILABLE'],
        ]);
      }
      digest.mockRestore();

      // 在籍しない本人の索引行を、Runtimeと同じ鍵で書く（索引の不整合を再現する合成行）。
      const known = await database.query<{ actor_id: string }>(
        'SELECT actor_id FROM authentication.actor',
      );
      const stranger = await login(base, 'stranger');
      const { actor_id: strangerId } = (
        await database.query<{ actor_id: string }>(
          'SELECT actor_id FROM authentication.actor WHERE actor_id<>$1',
          [known.rows[0].actor_id],
        )
      ).rows[0];
      const index = await created.groupKeys
        .at(-1)!
        .policyDigests.digest(
          actorAccessIndexDigestInput(
            GroupId.from(groupId),
            ActorSubject.from(strangerId),
          ),
        );
      await database.query(
        'INSERT INTO group_actor_access_index(group_id,actor_digest,digest_key_version,created_at,updated_at) VALUES ($1,$2,$3,now(),now())',
        [groupId, Buffer.from(index.digest), index.digestKeyVersion],
      );
      logs = [];
      expect(
        code(
          await register(base, stranger, inputFor(groupId, [participantId])),
        ),
      ).toBe('NOT_FOUND');
      expect(code(await list(base, stranger, groupId))).toBe('NOT_FOUND');
      expect(logs).toEqual([
        ['EXPENSE_MEMBERSHIP_INTEGRITY_ALERT', groupId],
        ['EXPENSE_MEMBERSHIP_INTEGRITY_ALERT', groupId],
      ]);
    });
  }, 30_000);

  it.each([
    [
      '支出が残る',
      `INSERT INTO expense_aggregate_record VALUES (gen_random_uuid(),gen_random_uuid(),1,1,'AES-256-GCM',1,'synthetic','\\x01',decode(repeat('00',12),'hex'),decode(repeat('00',16),'hex'),now())`,
    ],
    [
      '再送照合の記録だけが残る',
      // FKを外さずに、照合の記録だけの残存を再現する（使い捨てDBの合成行）。
      `SET session_replication_role = replica; INSERT INTO expense_operation_locator VALUES (gen_random_uuid(),decode(repeat('00',32),'hex'),decode(repeat('00',32),'hex'),'expense-operation-v1',gen_random_uuid()); SET session_replication_role = origin`,
    ],
    ['支出の表がない', 'DROP TABLE expense_operation_locator'],
  ])(
    '%sDBでは固定文言で起動を拒否し、作った鍵を破棄する',
    async (_case, sql) => {
      await database.query(sql);
      await expect(
        openAuthenticationDevelopmentRuntime(env(), vi.fn()),
      ).rejects.toThrow('開発認証を起動できません');
      expect(await count('authentication.key_generation')).toBe(0);
      await expectExpenseKeysDisposed();
    },
  );

  /** 破棄後は未発行と答えず、障害にする。 */
  const expectExpenseKeysDisposed = async () => {
    const keys = created.expenseKeys.at(-1)!;
    const groupId = randomUUID();
    const canonicalInput = new Uint8Array([3, 8, 9]);
    await expect(
      keys.operationDigestKeys.find({
        groupId,
        locator: { purpose: 'expense-operation-locator/v1', canonicalInput },
        fingerprint: {
          purpose: 'expense-operation-fingerprint/v1',
          canonicalInput,
        },
      }),
    ).rejects.toThrow();
    expect(
      (
        await keys.recordKeys.allocateForSeal({
          contextName: 'expense-recording',
          groupId,
        })
      ).status,
    ).toBe('key-lost');
  };

  it('lease喪失で支出の鍵を破棄して登録と一覧を封鎖し、同じDBでの再起動を拒否する', async () => {
    const lost = vi.fn();
    await withServer(async (base) => {
      const owner = await login(base, 'owner');
      const { groupId, participantId } = await soloGroup(base, owner);
      await registered(base, owner, inputFor(groupId, [participantId]));
      await observer.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND application_name='kakei-auth-development-lease'",
        [databaseName],
      );
      await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
      // 終了を待たず、喪失の時点で破棄する。
      await expectExpenseKeysDisposed();
      expect(
        code(await register(base, owner, inputFor(groupId, [participantId]))),
      ).toBe('SERVICE_UNAVAILABLE');
      expect(code(await list(base, owner, groupId))).toBe(
        'SERVICE_UNAVAILABLE',
      );
      expect(await count('expense_aggregate_record')).toBe(1);
    }, lost);
    await expect(
      openAuthenticationDevelopmentRuntime(env(), vi.fn()),
    ).rejects.toThrow('開発認証を起動できません');
  }, 30_000);

  it('終了で支出の鍵を破棄し、空の確認の対象はMigration 0015が作る表のすべてにする', async () => {
    const runtime = await openAuthenticationDevelopmentRuntime(env(), vi.fn());
    await runtime.close();
    await expectExpenseKeysDisposed();
    const tables = await database.query<{ name: string }>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'expense%' ORDER BY 1",
    );
    expect([...expenseRecordingDevelopmentTables].sort()).toEqual(
      tables.rows.map(({ name }) => name),
    );
  });
});
