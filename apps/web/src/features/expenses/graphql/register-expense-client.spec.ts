import { describe, expect, it, vi } from 'vitest';
import { createExpenseRegistrationClient } from './register-expense-client';

const input = {
  groupId: '11111111-1111-4111-8111-111111111111',
  operationId: '7c1f0a52-3a4c-4f7e-9d1b-2f5e6a7b8c9d',
  occurredOn: '2026-12-01',
  amount: 1200,
  description: '合成の買い物',
  payerParticipantId: 'p1',
  allocations: [{ participantId: 'p1', percentage: 100 }],
};
const expenseId = 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const group = {
  lifecycle: 'ACTIVE',
  activeParticipants: [
    { participantId: 'p1', joinOrder: 1, isMe: true, isOwner: true },
  ],
};
const answering = (body: unknown) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body));
  return { fetcher, client: createExpenseRegistrationClient(fetcher) };
};
const failure = (code: string) => ({
  errors: [{ message: input.description, extensions: { code } }],
  data: null,
});

describe('支出の登録の同一Origin Client', () => {
  it('入力をPOST本文とCSRF Token付きで相対/graphqlへ送り、URLへ何も入れない', async () => {
    const { fetcher, client } = answering({
      data: { registerExpense: { expenseId, extra: 1 } },
    });
    expect(await client.register(input, 'synthetic-csrf')).toEqual({
      status: 'ok',
      value: { expenseId },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [target, init] = fetcher.mock.calls[0];
    expect(target).toBe('/graphql');
    expect(new Headers(init?.headers).get('x-csrf-token')).toBe(
      'synthetic-csrf',
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      query: expect.stringContaining('mutation RegisterExpense'),
      operationName: 'RegisterExpense',
      variables: { input },
    });
  });

  it.each([
    null,
    { registerExpense: null },
    { registerExpense: { expenseId: 'x' } },
  ])('契約外の応答%jは、成功にせず結果不明にする', async (data) => {
    expect(await answering({ data }).client.register(input, 'csrf')).toEqual({
      status: 'unavailable',
    });
  });

  it.each([
    ['AUTHENTICATION_REQUIRED', 'authentication-required'],
    ['REQUEST_REJECTED', 'rejected'],
    ['INVALID_REQUEST', 'rejected'],
    ['INVALID_INPUT', 'invalid-input'],
    ['NOT_FOUND', 'not-found'],
    ['CONFLICT', 'conflict'],
    ['OPERATION_MISMATCH', 'operation-mismatch'],
    ['SERVICE_UNAVAILABLE', 'unavailable'],
    ['constructor', 'unavailable'],
  ])('公開Error %sを、messageを含まない%sにする', async (code, status) => {
    const { client } = answering(failure(code));
    expect(await client.register(input, 'csrf')).toEqual({ status });
  });

  it('参加者の取り直しはCSRF Tokenを付けず、検査済みの値を返す', async () => {
    const { fetcher, client } = answering({ data: { group } });
    expect(await client.loadGroup(input.groupId)).toEqual({
      status: 'ok',
      value: group,
    });
    const init = fetcher.mock.calls[0][1];
    expect(new Headers(init?.headers).has('x-csrf-token')).toBe(false);
    expect(JSON.parse(String(init?.body))).toMatchObject({
      operationName: 'ExpenseGroup',
      variables: { groupId: input.groupId },
    });
  });

  it.each([
    ['AUTHENTICATION_REQUIRED', 'authentication-required'],
    ['NOT_FOUND', 'not-found'],
    ['INVALID_INPUT', 'not-found'],
    ['SERVICE_UNAVAILABLE', 'unavailable'],
  ])('取り直しの公開Error %sを%sにする', async (code, status) => {
    expect(
      await answering(failure(code)).client.loadGroup(input.groupId),
    ).toEqual({ status });
  });

  it('通信断を、入力も診断も含まない結果不明にする', async () => {
    const client = createExpenseRegistrationClient(
      vi.fn<typeof fetch>().mockRejectedValue(new TypeError(input.description)),
    );
    expect(await client.register(input, 'csrf')).toEqual({
      status: 'unavailable',
    });
    expect(await client.loadGroup(input.groupId)).toEqual({
      status: 'unavailable',
    });
  });
});
