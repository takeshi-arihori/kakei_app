import { describe, expect, it, vi } from 'vitest';
import { createInvitationClient } from './create-invitation-client';

const input = {
  code: `${'aB3-_'.repeat(8)}xyA`,
  groupId: '11111111-1111-4111-8111-111111111111',
  expectedVersion: 3,
  operationId: '7c1f0a52-3a4c-4f7e-9d1b-2f5e6a7b8c9d',
};
const value = {
  groupId: input.groupId,
  invitationId: 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
};
const send = async (body: unknown, status = 200) => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json(body, { status }));
  const result = await createInvitationClient(fetcher).createInvitation(
    input,
    'synthetic-csrf',
  );
  return { fetcher, result };
};

describe('コード入力の同一Origin Client', () => {
  it('4つの入力だけをPOST本文とCSRF Token付きで相対/graphqlへ送り、URLへ何も入れない', async () => {
    const { fetcher, result } = await send({
      data: { createInvitationFromRecipientCode: { ...value, version: 9 } },
    });
    expect(result).toEqual({ status: 'ok', value });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [target, init] = fetcher.mock.calls[0];
    expect(target).toBe('/graphql');
    expect(init?.method).toBe('POST');
    expect(init?.cache).toBe('no-store');
    expect(new Headers(init?.headers).get('x-csrf-token')).toBe(
      'synthetic-csrf',
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      query: expect.stringContaining(
        'mutation CreateInvitationFromRecipientCode',
      ),
      operationName: 'CreateInvitationFromRecipientCode',
      variables: { input },
    });
  });

  it.each<[string, unknown]>([
    ['dataなし', null],
    ['結果がnull', { createInvitationFromRecipientCode: null }],
    [
      '別のGroup',
      {
        createInvitationFromRecipientCode: {
          ...value,
          groupId: '22222222-2222-4222-8222-222222222222',
        },
      },
    ],
    [
      '不正なinvitationId',
      { createInvitationFromRecipientCode: { ...value, invitationId: 'x' } },
    ],
  ])('%sの応答は、成功にせず結果不明にする', async (_, data) => {
    expect((await send({ data })).result).toEqual({ status: 'unavailable' });
  });

  it.each([
    ['AUTHENTICATION_REQUIRED', 'authentication-required'],
    ['REQUEST_REJECTED', 'rejected'],
    ['INVALID_REQUEST', 'rejected'],
    ['INVALID_INPUT', 'invalid-input'],
    ['NOT_FOUND', 'not-found'],
    ['CONFLICT', 'conflict'],
    ['OPERATION_MISMATCH', 'operation-mismatch'],
    ['RATE_LIMITED', 'rate-limited'],
    ['SERVICE_UNAVAILABLE', 'unavailable'],
    ['constructor', 'unavailable'],
  ])('公開Error %sを%sにする', async (code, status) => {
    const { result } = await send({
      errors: [{ message: input.code, extensions: { code } }],
      data: null,
    });
    // 応答のmessageは、コードを含んでいても結果へ入れない。
    expect(result).toEqual({ status });
  });

  it('通信断を、コードも診断も含まない結果不明にする', async () => {
    const client = createInvitationClient(
      vi.fn<typeof fetch>().mockRejectedValue(new TypeError(input.code)),
    );
    expect(await client.createInvitation(input, 'csrf')).toEqual({
      status: 'unavailable',
    });
  });
});
