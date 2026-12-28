import { describe, expect, it, vi } from 'vitest';
import { loadExpenseGroup, loadGroupExpenses } from './group-expenses-server';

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
