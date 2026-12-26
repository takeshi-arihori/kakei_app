import { describe, expect, it, vi } from 'vitest';
import { createPendingInvitationClient } from './pending-invitation-client';

const request = {
  groupId: '11111111-1111-4111-8111-111111111111',
  invitationId: 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  expectedVersion: 3,
  operationId: '22222222-2222-4222-8222-222222222222',
};
const setup = (body: unknown) => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => Response.json(body));
  return { fetcher, client: createPendingInvitationClient(fetcher) };
};
const sent = (fetcher: ReturnType<typeof setup>['fetcher']) => {
  const [target, init] = fetcher.mock.calls[0];
  return {
    target,
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)) as unknown,
  };
};

describe('本人Pending一覧と受諾の同一Origin Client', () => {
  it('一覧は、CSRF Tokenも引数も付けないQueryとして送る', async () => {
    const value = { items: [], hasMore: false };
    const { client, fetcher } = setup({
      data: { myPendingInvitations: value },
    });
    expect(await client.load()).toEqual({ status: 'ok', value });
    const { target, headers, body } = sent(fetcher);
    expect(target).toBe('/graphql');
    expect(headers.has('x-csrf-token')).toBe(false);
    expect(body).toEqual({
      query: expect.stringContaining('query MyPendingInvitations'),
      operationName: 'MyPendingInvitations',
    });
  });

  it('受諾は、4項目だけを入力にしてCSRF Token付きで1回送る', async () => {
    const { groupId } = request;
    const { client, fetcher } = setup({
      data: { acceptInvitation: { groupId } },
    });
    expect(await client.accept(request, 'synthetic-csrf')).toEqual({
      status: 'ok',
      value: { groupId },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const { headers, body } = sent(fetcher);
    expect(headers.get('x-csrf-token')).toBe('synthetic-csrf');
    expect(body).toEqual({
      query: expect.stringContaining('mutation AcceptInvitation'),
      operationName: 'AcceptInvitation',
      variables: { input: request },
    });
  });

  it('要求と違うGroupの応答を、成功にせず結果不明にする', async () => {
    const { client } = setup({
      data: {
        acceptInvitation: { groupId: '33333333-3333-4333-8333-333333333333' },
      },
    });
    expect(await client.accept(request, 'synthetic-csrf')).toEqual({
      status: 'unavailable',
    });
  });

  it('通信断を結果不明として返し、例外の診断を伝えない', async () => {
    const client = createPendingInvitationClient(
      vi.fn<typeof fetch>().mockRejectedValue(new TypeError('synthetic-csrf')),
    );
    expect(await client.load()).toEqual({ status: 'unavailable' });
    expect(await client.accept(request, 'synthetic-csrf')).toEqual({
      status: 'unavailable',
    });
  });
});
