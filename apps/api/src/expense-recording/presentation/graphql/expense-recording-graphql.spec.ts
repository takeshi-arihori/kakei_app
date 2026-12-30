import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GraphQLAuthenticationService } from '../../../presentation/graphql/authenticated-operation.js';
import {
  PUBLIC_ROOT_FIELDS,
  createGraphQLEntry,
} from '../../../presentation/graphql/graphql-entry.js';
import { PublicGraphQLError } from '../../../presentation/graphql/public-graphql-error.js';
import { createGraphQLSchema } from '../../../presentation/graphql/schema.js';
import type { AuthenticatedActor } from '../../../shared/application/authentication/authentication-ports.js';
import type { InvitationRate } from '../../../shared/application/authentication/invitation-rate-ports.js';
import { createAuthenticationTransactionScopes } from '../../../shared/infrastructure/authentication/postgres/authentication-transaction-scopes.js';
import {
  ListGroupExpensesApplicationError,
  ListGroupExpensesService,
  type GroupExpenseListItem,
  type ListGroupExpensesApplicationErrorCode,
} from '../../application/use-cases/list-group-expenses.js';
import {
  RegisterManualExpenseApplicationError,
  RegisterManualExpenseService,
  type RegisterManualExpenseApplicationErrorCode,
} from '../../application/use-cases/register-manual-expense.js';
import type { ExpenseRecordingGraphQLUseCases } from './expense-recording-resolvers.js';

const origin = 'http://localhost:3000';
const secret = (n: number) => Buffer.alloc(32, n).toString('base64url');
const actor: AuthenticatedActor = {
  actorSubject: '00000000-0000-4000-8000-000000000388',
  absoluteExpiresAt: 604_801_000,
  csrf: secret(5),
};
const groupId = '3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const operationId = '7d3f6c2a-1b4e-4f8a-9c0d-2e5f6a7b8c9d';
const expenseId = '9c8b7a6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';
const requestId = '6f1c2f8e-3b1a-4c5d-9e7f-0a1b2c3d4e5f';

type PublicCode = ConstructorParameters<typeof PublicGraphQLError>[0];
type UseCases = ExpenseRecordingGraphQLUseCases;

const register = vi.fn<UseCases['registrations']['register']>();
const list = vi.fn<UseCases['lists']['list']>();
const stubs: UseCases = { registrations: { register }, lists: { list } };

const setup = (
  options: { useCases?: UseCases | null; authCommit?: 'fail' } = {},
) => {
  const lease = vi.fn<(usage: string) => void>();
  const reserve = vi.fn<InvitationRate['reserve']>(() =>
    Promise.resolve({ status: 'limited' }),
  );
  const withAuthenticatedActor: GraphQLAuthenticationService['withAuthenticatedActor'] =
    async (sessionSecret, usage, callback) => {
      lease(usage);
      if (sessionSecret === undefined) return { status: 'unauthenticated' };
      const scopes = createAuthenticationTransactionScopes().open({
        query: () => Promise.reject(new Error('unused')),
      });
      try {
        const value = await callback(actor, scopes.scope);
        return options.authCommit === 'fail'
          ? { status: 'unavailable' }
          : { status: 'authenticated', value };
      } catch {
        return { status: 'unavailable' };
      } finally {
        scopes.close();
      }
    };
  const handler = createGraphQLEntry({
    schema: createGraphQLSchema(
      options.useCases === null
        ? {}
        : { expenseRecording: options.useCases ?? stubs },
    ),
    publicRootFields: PUBLIC_ROOT_FIELDS,
    capability: {
      origin,
      profile: 'local-development',
      service: { withAuthenticatedActor },
      security: {
        createRequestId: () => requestId,
        equalSecrets: (left, right) => left === right,
      },
      rate: { reserve },
    },
  });
  return { handler, lease, reserve };
};

const session = { cookie: `kakei_dev_auth_session=${secret(9)}` };
const mutationHeaders = { ...session, origin, 'x-csrf-token': secret(5) };
const post = (
  query: string,
  headers: Record<string, string>,
  variables?: Record<string, unknown>,
): Request =>
  new Request('http://127.0.0.1:3001/graphql', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-kakei-request': '1',
      ...headers,
    },
    body: JSON.stringify({ query, variables }),
  });

const input = {
  groupId,
  operationId,
  occurredOn: '2026-12-24',
  amount: 1001,
  description: '架空の食材',
  payerParticipantId: 'participant-b',
  allocations: [
    { participantId: 'participant-a', percentage: 50 },
    { participantId: 'participant-b', percentage: 50 },
  ],
};
const registering = (
  overrides: Record<string, unknown> = {},
  headers: Record<string, string> = mutationHeaders,
) =>
  post(
    'mutation M($input: RegisterExpenseInput!) { registerExpense(input: $input) { expenseId } }',
    headers,
    { input: { ...input, ...overrides } },
  );
const listing = (
  variables: Record<string, unknown> = { groupId },
  headers: Record<string, string> = session,
) =>
  post(
    /* GraphQL */ `
      query Q($groupId: ID!, $after: ID) {
        groupExpenses(groupId: $groupId, after: $after) {
          items {
            expenseId
            occurredOn
            registeredAt
            amount
            description
            payer {
              participantId
              joinOrder
            }
            allocations {
              participant {
                participantId
                joinOrder
              }
              percentage
              burden
            }
          }
          hasMore
        }
      }
    `,
    headers,
    variables,
  );

/** 公開している項目。状態の項目は、公開するまで応答へ出さない（#432）。 */
type PublicItem = Omit<GroupExpenseListItem, 'status' | 'isCorrected'>;
const listed = (publicItem: PublicItem): GroupExpenseListItem => ({
  ...publicItem,
  status: 'Cancelled',
  isCorrected: true,
});
const item = (overrides: Partial<PublicItem> = {}): PublicItem => {
  const first = { participantId: 'participant-b', joinOrder: 1 };
  const second = { participantId: 'participant-a', joinOrder: 3 };
  return {
    expenseId,
    occurredOn: '2026-12-24',
    registeredAt: '2026-12-25T03:04:05.678Z',
    amount: 1001,
    description: '架空の食材',
    payer: first,
    allocations: [
      { participant: first, percentage: 50, burden: 501 },
      { participant: second, percentage: 50, burden: 500 },
    ],
    ...overrides,
  };
};

const bodyOf = async (response: Response): Promise<unknown> => {
  expect(response.headers.get('cache-control')).toBe('no-store');
  return response.json();
};
/** 応答の全体を固定形と比べる。余分な情報があれば失敗する。 */
const expectPublicError = async (
  response: Response,
  code: PublicCode,
  status = 200,
) => {
  expect(response.status).toBe(status);
  expect(await bodyOf(response)).toStrictEqual({
    errors: [
      {
        message: new PublicGraphQLError(code).message,
        extensions: { code, requestId },
      },
    ],
    ...(status === 200 ? { data: null } : {}),
  });
};

const consoleMethods = ['log', 'info', 'warn', 'error', 'debug'] as const;
let consoleSpies: ReturnType<typeof vi.spyOn>[] = [];
beforeEach(() => {
  consoleSpies = consoleMethods.map((method) =>
    vi.spyOn(console, method).mockImplementation(() => undefined),
  );
});
afterEach(() => {
  // 成功でも失敗でも、支出の値や原因をLogへ出さない。
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  register.mockReset();
  list.mockReset();
});

describe('Mutation.registerExpense（ADR manual-expense-public-contract §4・§5）', () => {
  it('認証leaseの操作者と入力だけを渡し、expenseIdだけを返す。招待Rateは予約しない', async () => {
    register.mockResolvedValue({ expenseId });
    const { handler, lease, reserve } = setup();

    const response = await handler(registering());

    expect(await bodyOf(response)).toStrictEqual({
      data: { registerExpense: { expenseId } },
    });
    expect(lease).toHaveBeenCalledExactlyOnceWith('activity');
    expect(register).toHaveBeenCalledOnce();
    expect(register.mock.calls[0]).toStrictEqual([
      { actorSubject: actor.actorSubject, ...input },
    ]);
    expect(reserve).not.toHaveBeenCalled();
  });

  it.each([
    ['省略', undefined],
    ['null', null],
  ])('内容の%sは内容なしとして渡す', async (_label, description) => {
    register.mockResolvedValue({ expenseId });

    await setup().handler(registering({ description }));

    expect(register.mock.calls[0][0].description ?? null).toBeNull();
  });

  it.each([
    ['操作者の申告', { actorSubject: 'someone-else' }],
    ['Intを超える金額', { amount: 2 ** 31 }],
    ['小数の金額', { amount: 1.5 }],
    [
      'Intを超える割合',
      {
        allocations: [{ participantId: 'participant-a', percentage: 2 ** 31 }],
      },
    ],
  ])('%sは実行前にINVALID_REQUESTで拒否する', async (_label, overrides) => {
    const { handler, lease } = setup();

    await expectPublicError(
      await handler(registering(overrides)),
      'INVALID_REQUEST',
      400,
    );
    expect(lease).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it('SessionがなければAUTHENTICATION_REQUIRED、CSRFが違えばREQUEST_REJECTEDで、Use Caseを呼ばない', async () => {
    const { handler } = setup();

    await expectPublicError(
      await handler(registering({}, { origin, 'x-csrf-token': secret(5) })),
      'AUTHENTICATION_REQUIRED',
    );
    await expectPublicError(
      await handler(
        registering({}, { ...mutationHeaders, 'x-csrf-token': secret(6) }),
      ),
      'REQUEST_REJECTED',
    );
    expect(register).not.toHaveBeenCalled();
  });

  it.each<[RegisterManualExpenseApplicationErrorCode, PublicCode]>([
    ['INVALID_INPUT', 'INVALID_INPUT'],
    ['NOT_FOUND', 'NOT_FOUND'],
    ['CONFLICT', 'CONFLICT'],
    ['OPERATION_MISMATCH', 'OPERATION_MISMATCH'],
    ['UNAVAILABLE', 'SERVICE_UNAVAILABLE'],
  ])('%sは%sへ写像する', async (code, expected) => {
    register.mockRejectedValue(new RegisterManualExpenseApplicationError(code));

    await expectPublicError(await setup().handler(registering()), expected);
  });

  it('想定外の例外は、公開codeを名乗っていてもSERVICE_UNAVAILABLEにする', async () => {
    register.mockRejectedValue(
      Object.assign(new Error('amount=1001 架空の食材'), { code: 'NOT_FOUND' }),
    );

    await expectPublicError(
      await setup().handler(registering()),
      'SERVICE_UNAVAILABLE',
    );
  });

  it('登録の後に認証のcommitが失敗したら、結果不明としてexpenseIdを返さない', async () => {
    register.mockResolvedValue({ expenseId });

    await expectPublicError(
      await setup({ authCommit: 'fail' }).handler(registering()),
      'SERVICE_UNAVAILABLE',
    );
    expect(register).toHaveBeenCalledOnce();
  });
});

describe('Query.groupExpenses（ADR manual-expense-public-contract §4・§5）', () => {
  it('認証leaseの閲覧者と引数だけを渡し、並び・件数・hasMoreを変えずに全項目を返す', async () => {
    const other = item({
      expenseId: '1c8b7a6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d',
      description: null,
      amount: 2 ** 31 - 1,
    });
    // Use Caseの値に余分な項目が付いても、公開しない。
    const extra = {
      ...listed(item()),
      sourceOwnerSubject: 'actor-registrant',
    };
    list.mockResolvedValue({ items: [extra, listed(other)], hasMore: true });
    const { handler, lease, reserve } = setup();

    const response = await handler(listing({ groupId, after: expenseId }));

    expect(await bodyOf(response)).toStrictEqual({
      data: { groupExpenses: { items: [item(), other], hasMore: true } },
    });
    expect(lease).toHaveBeenCalledExactlyOnceWith('activity');
    expect(list.mock.calls).toStrictEqual([
      [{ actorSubject: actor.actorSubject, groupId, after: expenseId }],
    ]);
    expect(reserve).not.toHaveBeenCalled();
  });

  it.each([
    ['省略', { groupId }],
    ['null', { groupId, after: null }],
  ])(
    'afterの%sは先頭から読み、空の一覧もErrorにしない',
    async (_label, args) => {
      list.mockResolvedValue({ items: [], hasMore: false });

      expect(await bodyOf(await setup().handler(listing(args)))).toStrictEqual({
        data: { groupExpenses: { items: [], hasMore: false } },
      });
      expect(list.mock.calls[0][0].after ?? null).toBeNull();
    },
  );

  it.each(['sourceOwnerSubject', 'groupId', 'version'])(
    '%sはSDLになく、選ぶとINVALID_REQUEST',
    async (field) => {
      const { handler } = setup();

      await expectPublicError(
        await handler(
          post(
            `{ groupExpenses(groupId: "${groupId}") { items { ${field} } } }`,
            session,
          ),
        ),
        'INVALID_REQUEST',
        400,
      );
      expect(list).not.toHaveBeenCalled();
    },
  );

  it('SessionがなければAUTHENTICATION_REQUIREDで、Use Caseを呼ばない', async () => {
    await expectPublicError(
      await setup().handler(listing({ groupId }, {})),
      'AUTHENTICATION_REQUIRED',
    );
    expect(list).not.toHaveBeenCalled();
  });

  it.each<[ListGroupExpensesApplicationErrorCode, PublicCode]>([
    ['INVALID_INPUT', 'INVALID_INPUT'],
    ['NOT_FOUND', 'NOT_FOUND'],
    ['UNAVAILABLE', 'SERVICE_UNAVAILABLE'],
  ])('%sは%sへ写像する', async (code, expected) => {
    list.mockRejectedValue(new ListGroupExpensesApplicationError(code));

    await expectPublicError(await setup().handler(listing()), expected);
  });

  it('想定外の例外はSERVICE_UNAVAILABLEにする', async () => {
    list.mockRejectedValue(new Error('decrypt failed 架空の食材'));

    await expectPublicError(
      await setup().handler(listing()),
      'SERVICE_UNAVAILABLE',
    );
  });

  it('Intで表せない金額が1件でもあれば、値を出さず一覧全体を失敗にする', async () => {
    list.mockResolvedValue({
      items: [item(), item({ amount: 2 ** 31 })].map(listed),
      hasMore: false,
    });

    await expectPublicError(
      await setup().handler(listing()),
      'SERVICE_UNAVAILABLE',
    );
  });
});

describe('実際のUse Caseとの組合せ', () => {
  /** 在籍を確認できない構成。保存と読取に進めば例外になる。 */
  const wired = () => {
    const prepare = vi.fn(() =>
      Promise.resolve({
        confirm: () => Promise.resolve({ kind: 'NotAvailable' } as const),
      }),
    );
    const unused = () => {
      throw new Error('unused');
    };
    const useCases: UseCases = {
      registrations: new RegisterManualExpenseService<null>(
        {
          transact: async (_operation, decide) => {
            const decision = await decide({
              query: null,
              findReplay: () => Promise.resolve({ kind: 'Missing' }),
            });
            return decision.kind === 'Rollback'
              ? { kind: 'Completed', result: decision.result }
              : unused();
          },
        },
        { prepare },
        { now: () => new Date('2026-12-27T00:00:00Z'), nextExpenseId: unused },
      ),
      lists: new ListGroupExpensesService<null>(
        {
          read: async (_request, confirm) =>
            (await confirm(null)).kind === 'NotAvailable'
              ? { kind: 'NotViewable' }
              : unused(),
        },
        { prepare },
      ),
    };
    return { ...setup({ useCases }), prepare };
  };

  it.each([
    ['groupIdの形式', { groupId: groupId.toUpperCase() }],
    ['operationIdの形式', { operationId: 'operation-1' }],
    ['0円', { amount: 0 }],
    ['実在しない日付', { occurredOn: '2026-02-30' }],
    ['未来の日付', { occurredOn: '2026-12-28' }],
    ['空の内容', { description: '' }],
    ['割合の合計', { allocations: [input.allocations[1]] }],
  ])('登録の%sの違反は、I/Oの前にINVALID_INPUTになる', async (_label, over) => {
    const { handler, prepare } = wired();

    await expectPublicError(await handler(registering(over)), 'INVALID_INPUT');
    expect(prepare).not.toHaveBeenCalled();
  });

  it.each([
    ['groupId', { groupId: 'group-1' }],
    ['after', { groupId, after: 'expense-1' }],
  ])('一覧の%sの形式違反は、I/Oの前にINVALID_INPUTになる', async (_l, args) => {
    const { handler, prepare } = wired();

    await expectPublicError(await handler(listing(args)), 'INVALID_INPUT');
    expect(prepare).not.toHaveBeenCalled();
  });

  it('在籍を確認できなければ、登録もafter付きの一覧も同じ形のNOT_FOUNDになる', async () => {
    const { handler, prepare } = wired();

    for (const request of [
      registering(),
      listing(),
      listing({ groupId, after: expenseId }),
    ])
      await expectPublicError(await handler(request), 'NOT_FOUND');
    expect(prepare).toHaveBeenCalledTimes(3);
  });
});

describe('Expense Recordingの能力が未注入の構成', () => {
  it('登録も一覧も、認証leaseを開かずSERVICE_UNAVAILABLEにする', async () => {
    const { handler, lease } = setup({ useCases: null });

    for (const request of [registering(), listing()])
      await expectPublicError(await handler(request), 'SERVICE_UNAVAILABLE');
    expect(lease).not.toHaveBeenCalled();
  });
});
