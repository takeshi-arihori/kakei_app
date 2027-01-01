import { describe, expect, it, vi } from 'vitest';
import { createExpenseCorrectionClient } from './correct-expense-client';

const input = {
  groupId: '11111111-1111-4111-8111-111111111111',
  expenseId: 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  operationId: '7c1f0a52-3a4c-4f7e-9d1b-2f5e6a7b8c9d',
  expectedVersion: 2,
  occurredOn: '2026-12-01',
  amount: 1200,
  description: '合成の買い物',
  payerParticipantId: 'p1',
  allocations: [{ participantId: 'p1', percentage: 100 }],
  reason: '合成の理由',
};
const answering = (...bodies: unknown[]) => {
  const fetcher = vi.fn<typeof fetch>();
  for (const body of bodies) fetcher.mockResolvedValueOnce(Response.json(body));
  return { fetcher, client: createExpenseCorrectionClient(fetcher) };
};
const failing = (code: string) => ({
  errors: [{ message: input.reason, extensions: { code } }],
  data: null,
});
const bodyOf = (init: RequestInit | undefined): unknown =>
  JSON.parse(String(init?.body));

describe('支出の訂正の同一Origin Client', () => {
  it('入力をPOST本文とCSRF Token付きで相対/graphqlへ送り、URLへ何も入れない', async () => {
    const { fetcher, client } = answering({
      data: { correctExpense: { expenseId: input.expenseId, extra: 1 } },
    });
    expect(await client.correct(input, 'synthetic-csrf')).toEqual({
      status: 'ok',
      value: { expenseId: input.expenseId },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [target, init] = fetcher.mock.calls[0];
    expect(target).toBe('/graphql');
    expect(new Headers(init?.headers).get('x-csrf-token')).toBe(
      'synthetic-csrf',
    );
    expect(bodyOf(init)).toEqual({
      query: expect.stringContaining('mutation CorrectExpense'),
      operationName: 'CorrectExpense',
      variables: { input },
    });
  });

  it.each([
    null,
    { correctExpense: null },
    { correctExpense: { expenseId: 'x' } },
    // 別の支出が訂正されたという応答を、この支出の成功にしない。
    { correctExpense: { expenseId: input.groupId } },
  ])('契約外の応答%jは、成功にせず結果不明にする', async (data) => {
    expect(await answering({ data }).client.correct(input, 'csrf')).toEqual({
      status: 'unavailable',
    });
  });

  it.each([
    ['AUTHENTICATION_REQUIRED', 'authentication-required'],
    ['NOT_FOUND', 'not-found'],
    ['CONFLICT', 'conflict'],
    ['INVALID_INPUT', 'invalid-input'],
    ['REQUEST_REJECTED', 'rejected'],
    ['INVALID_REQUEST', 'rejected'],
    ['OPERATION_MISMATCH', 'rejected'],
    ['SERVICE_UNAVAILABLE', 'unavailable'],
    ['constructor', 'unavailable'],
  ])('公開Error %sを、messageを含まない%sにする', async (code, status) => {
    const { client } = answering(failing(code));
    expect(await client.correct(input, 'csrf')).toEqual({ status });
  });

  it('通信断を、入力も診断も含まない結果不明にする', async () => {
    const client = createExpenseCorrectionClient(
      vi.fn<typeof fetch>().mockRejectedValue(new TypeError(input.reason)),
    );
    expect(await client.correct(input, 'csrf')).toEqual({
      status: 'unavailable',
    });
    expect(await client.loadLatest(input.groupId, input.expenseId)).toEqual({
      status: 'unavailable',
    });
  });
});

describe('訂正の画面が読み直す最新の支出', () => {
  const participant = { participantId: 'p1', joinOrder: 1 };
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
      expenseId: input.expenseId,
      registeredAt: at,
      status: 'REGISTERED',
      isCorrected: false,
    },
    version: 1,
    viewerCanCorrect: true,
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
  const group = {
    lifecycle: 'ACTIVE',
    activeParticipants: [{ ...participant, isMe: true, isOwner: true }],
  };
  const load = (...bodies: unknown[]) => {
    const { fetcher, client } = answering(...bodies);
    return {
      fetcher,
      result: client.loadLatest(input.groupId, input.expenseId),
    };
  };

  it('支出、参加者の順に読み、両方を検査して返す。CSRF Tokenは付けない', async () => {
    const { fetcher, result } = load(
      { data: { groupExpense: detail } },
      { data: { group } },
    );
    expect(await result).toEqual({ status: 'ok', value: { detail, group } });
    expect(fetcher.mock.calls.map(([, init]) => bodyOf(init))).toMatchObject([
      {
        operationName: 'GroupExpense',
        variables: { groupId: input.groupId, expenseId: input.expenseId },
      },
      {
        operationName: 'ExpenseGroup',
        variables: { groupId: input.groupId },
      },
    ]);
    for (const [target, init] of fetcher.mock.calls) {
      expect(target).toBe('/graphql');
      expect(new Headers(init?.headers).has('x-csrf-token')).toBe(false);
    }
  });

  it.each([
    ['AUTHENTICATION_REQUIRED', 'authentication-required'],
    ['NOT_FOUND', 'not-found'],
    ['INVALID_INPUT', 'not-found'],
    ['SERVICE_UNAVAILABLE', 'unavailable'],
  ])(
    '支出が%sなら参加者を読まず、どちらの%sも片方だけでは返さない',
    async (code, status) => {
      const first = load(failing(code));
      expect(await first.result).toEqual({ status });
      expect(first.fetcher).toHaveBeenCalledTimes(1);
      const second = load({ data: { groupExpense: detail } }, failing(code));
      expect(await second.result).toEqual({ status });
    },
  );

  it('別の支出の応答を、この支出として扱わない', async () => {
    const other = { ...detail.expense, expenseId: input.groupId };
    const { result } = load({
      data: { groupExpense: { ...detail, expense: other } },
    });
    expect(await result).toEqual({ status: 'unavailable' });
  });
});
