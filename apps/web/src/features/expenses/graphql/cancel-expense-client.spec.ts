import { describe, expect, it, vi } from 'vitest';
import { createExpenseCancellationClient } from './cancel-expense-client';

const input = {
  groupId: '11111111-1111-4111-8111-111111111111',
  expenseId: 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  operationId: '7c1f0a52-3a4c-4f7e-9d1b-2f5e6a7b8c9d',
  expectedVersion: 2,
  reason: '合成の理由',
};
const answering = (body: unknown) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body));
  return { fetcher, client: createExpenseCancellationClient(fetcher) };
};

describe('支出の取消の同一Origin Client', () => {
  it('入力をPOST本文とCSRF Token付きで相対/graphqlへ送り、URLへ何も入れない', async () => {
    const { fetcher, client } = answering({
      data: { cancelExpense: { expenseId: input.expenseId, extra: 1 } },
    });
    expect(await client.cancel(input, 'synthetic-csrf')).toEqual({
      status: 'ok',
      value: { expenseId: input.expenseId },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [target, init] = fetcher.mock.calls[0];
    expect(target).toBe('/graphql');
    expect(new Headers(init?.headers).get('x-csrf-token')).toBe(
      'synthetic-csrf',
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      query: expect.stringContaining('mutation CancelExpense'),
      operationName: 'CancelExpense',
      variables: { input },
    });
  });

  it.each([
    null,
    { cancelExpense: null },
    { cancelExpense: { expenseId: 'x' } },
    // 別の支出が取り消されたという応答を、この支出の成功にしない。
    { cancelExpense: { expenseId: input.groupId } },
  ])('契約外の応答%jは、成功にせず結果不明にする', async (data) => {
    expect(await answering({ data }).client.cancel(input, 'csrf')).toEqual({
      status: 'unavailable',
    });
  });

  it.each([
    ['AUTHENTICATION_REQUIRED', 'authentication-required'],
    ['NOT_FOUND', 'not-found'],
    ['CONFLICT', 'conflict'],
    ['REQUEST_REJECTED', 'rejected'],
    ['INVALID_REQUEST', 'rejected'],
    ['INVALID_INPUT', 'rejected'],
    ['OPERATION_MISMATCH', 'rejected'],
    ['SERVICE_UNAVAILABLE', 'unavailable'],
    ['constructor', 'unavailable'],
  ])('公開Error %sを、messageを含まない%sにする', async (code, status) => {
    const { client } = answering({
      errors: [{ message: input.reason, extensions: { code } }],
      data: null,
    });
    expect(await client.cancel(input, 'csrf')).toEqual({ status });
  });

  it('通信断を、入力も診断も含まない結果不明にする', async () => {
    const client = createExpenseCancellationClient(
      vi.fn<typeof fetch>().mockRejectedValue(new TypeError(input.reason)),
    );
    expect(await client.cancel(input, 'csrf')).toEqual({
      status: 'unavailable',
    });
  });
});
