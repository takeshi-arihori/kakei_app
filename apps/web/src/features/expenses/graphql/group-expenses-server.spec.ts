import { describe, expect, it, vi } from 'vitest';
import {
  loadExpenseGroup,
  loadGroupExpense,
  loadGroupExpenses,
} from './group-expenses-server';

const session = 'kakei_dev_auth_session=synthetic-session';
const groupId = '11111111-1111-4111-8111-111111111111';
const after = '22222222-2222-4222-8222-222222222222';
const list = { items: [], hasMore: false };
const group = {
  lifecycle: 'ACTIVE',
  activeParticipants: [
    { participantId: 'synthetic-p1', joinOrder: 1, isMe: true, isOwner: true },
  ],
};
const failure = (code: string) =>
  Response.json({ errors: [{ extensions: { code } }], data: null });
const answer = (...responses: Response[]) => {
  const fetcher = vi.fn<typeof fetch>();
  for (const response of responses) fetcher.mockResolvedValueOnce(response);
  return fetcher;
};
const load = (fetcher: typeof fetch, position?: string, id = groupId) =>
  loadGroupExpenses(session, id, position, { mode: 'development', fetcher });
const bodies = (fetcher: ReturnType<typeof answer>) =>
  fetcher.mock.calls.map(
    ([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>,
  );

describe('支出一覧のServer間Query', () => {
  it('支出、Group概要の順に別々のRequestで送り、両方の検査済みの値を返す', async () => {
    const fetcher = answer(
      Response.json({ data: { groupExpenses: list } }),
      Response.json({ data: { group } }),
    );
    expect(await load(fetcher, after)).toEqual({
      status: 'ok',
      value: { list, group },
    });
    expect(
      bodies(fetcher).map(({ operationName, variables }) => ({
        operationName,
        variables,
      })),
    ).toEqual([
      { operationName: 'GroupExpenses', variables: { groupId, after } },
      { operationName: 'ExpenseGroup', variables: { groupId } },
    ]);
  });

  it('先頭ではafterを送らない', async () => {
    const fetcher = answer(failure('NOT_FOUND'));
    await load(fetcher);
    expect(bodies(fetcher)[0].variables).toEqual({ groupId });
  });

  it.each([
    ['見られないGroup', 'NOT_FOUND', undefined, groupId, 'not-found'],
    [
      'Group IDの形式違反',
      'INVALID_INPUT',
      undefined,
      'synthetic',
      'not-found',
    ],
    [
      '続きのGroup IDの形式違反',
      'INVALID_INPUT',
      after,
      'synthetic',
      'not-found',
    ],
    ['続きの位置の不正', 'INVALID_INPUT', after, groupId, 'invalid-position'],
    [
      'Session失効',
      'AUTHENTICATION_REQUIRED',
      undefined,
      groupId,
      'authentication-required',
    ],
    ['障害', 'SERVICE_UNAVAILABLE', undefined, groupId, 'unavailable'],
    ['Requestの拒否', 'INVALID_REQUEST', undefined, groupId, 'unavailable'],
  ])(
    '%sは分類して返し、Group概要を読まない',
    async (_, code, position, id, status) => {
      const fetcher = answer(failure(code));
      expect(await load(fetcher, position, id)).toEqual({ status });
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ['NOT_FOUND', 'not-found'],
    ['AUTHENTICATION_REQUIRED', 'authentication-required'],
    ['SERVICE_UNAVAILABLE', 'unavailable'],
  ])(
    '支出を読めてもGroup概要が%sなら、一覧を返さない',
    async (code, status) => {
      const fetcher = answer(
        Response.json({ data: { groupExpenses: list } }),
        failure(code),
      );
      expect(await load(fetcher)).toEqual({ status });
    },
  );

  it.each([
    ['Cookieがなければ', null, 'development', 'authentication-required'],
    ['Productionでは', session, 'production', 'unavailable'],
  ])('%s送らない', async (_, cookie, mode, status) => {
    const fetcher = answer();
    expect(
      await loadGroupExpenses(cookie, groupId, undefined, { mode, fetcher }),
    ).toEqual({ status });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    [
      '読めた値',
      () => Response.json({ data: { group } }),
      { status: 'ok', value: group },
    ],
    ['見られないGroup', () => failure('NOT_FOUND'), { status: 'not-found' }],
    [
      'Group IDの形式違反',
      () => failure('INVALID_INPUT'),
      { status: 'not-found' },
    ],
    [
      'Session失効',
      () => failure('AUTHENTICATION_REQUIRED'),
      { status: 'authentication-required' },
    ],
    ['障害', () => failure('SERVICE_UNAVAILABLE'), { status: 'unavailable' }],
  ])(
    '登録画面の参加者だけを1回で読み、%sを分類する',
    async (_, response, expected) => {
      const fetcher = answer(response());
      expect(
        await loadExpenseGroup(session, groupId, {
          mode: 'development',
          fetcher,
        }),
      ).toEqual(expected);
      expect(bodies(fetcher)).toMatchObject([
        { operationName: 'ExpenseGroup', variables: { groupId } },
      ]);
    },
  );
});

describe('支出1件のServer間Query', () => {
  const expenseId = '33333333-3333-4333-8333-333333333333';
  const participant = { participantId: 'synthetic-p1', joinOrder: 1 };
  const content = {
    occurredOn: '2026-12-01',
    amount: 100,
    description: null,
    payer: participant,
    allocations: [{ participant, percentage: 100, burden: 100 }],
  };
  const at = '2026-12-02T01:02:03.004Z';
  const detail = {
    expense: {
      ...content,
      expenseId,
      registeredAt: at,
      status: 'REGISTERED',
      isCorrected: false,
    },
    version: 1,
    viewerCanCorrect: false,
    viewerCanCancel: true,
    revisions: [
      {
        ...content,
        version: 1,
        kind: 'REGISTERED',
        at,
        actor: null,
        reason: null,
      },
    ],
  };
  const read = () => Response.json({ data: { groupExpense: detail } });
  const loadOne = (fetcher: typeof fetch, id = expenseId) =>
    loadGroupExpense(session, groupId, id, { mode: 'development', fetcher });

  it('支出、Groupの順に別々のRequestで送り、両方の検査済みの値を返す', async () => {
    const fetcher = answer(read(), Response.json({ data: { group } }));
    expect(await loadOne(fetcher)).toEqual({
      status: 'ok',
      value: { detail, group },
    });
    expect(bodies(fetcher)).toMatchObject([
      { operationName: 'GroupExpense', variables: { groupId, expenseId } },
      { operationName: 'ExpenseGroup', variables: { groupId } },
    ]);
  });

  it('別の支出が返ったら、取得の失敗にする', async () => {
    const fetcher = answer(read());
    expect(await loadOne(fetcher, after)).toEqual({ status: 'unavailable' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([
    ['見られない支出', 'NOT_FOUND', 'not-found'],
    ['IDの形式違反', 'INVALID_INPUT', 'not-found'],
    ['Session失効', 'AUTHENTICATION_REQUIRED', 'authentication-required'],
    ['障害', 'SERVICE_UNAVAILABLE', 'unavailable'],
  ])('%sは分類して返し、Groupを読まない', async (_, code, status) => {
    const fetcher = answer(failure(code));
    expect(await loadOne(fetcher)).toEqual({ status });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('支出を読めてもGroupを読めなければ、支出を返さない', async () => {
    expect(await loadOne(answer(read(), failure('NOT_FOUND')))).toEqual({
      status: 'not-found',
    });
  });

  it('Productionでは送らない', async () => {
    const fetcher = answer();
    expect(
      await loadGroupExpense(session, groupId, expenseId, {
        mode: 'production',
        fetcher,
      }),
    ).toEqual({ status: 'unavailable' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
