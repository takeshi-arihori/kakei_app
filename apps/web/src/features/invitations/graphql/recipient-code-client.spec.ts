import { describe, expect, it, vi } from 'vitest';
import { createRecipientCodeClient } from './recipient-code-client';

const code = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const codeId = '0f8e2d4c-6b1a-4c3e-8d2f-1a2b3c4d5e6f';
const expiresAt = '2026-12-18T01:10:00.000Z';
const csrf = 'synthetic-csrf-token';
const sent = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>) => {
  const [target, init] = fetcher.mock.calls[0];
  return {
    target,
    init,
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)) as unknown,
  };
};

describe('招待コードの同一Origin Client', () => {
  it('状態確認はCSRF Tokenを付けないQueryとして送る', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: { myRecipientCode: null } }));

    expect(await createRecipientCodeClient(fetcher).inspect()).toEqual({
      status: 'ok',
      value: null,
    });

    const request = sent(fetcher);
    expect(request.target).toBe('/graphql');
    expect(request.headers.has('x-csrf-token')).toBe(false);
    expect(request.headers.get('x-kakei-request')).toBe('1');
    expect(request.body).toEqual({
      query: expect.stringContaining('query MyRecipientCode'),
      operationName: 'MyRecipientCode',
    });
  });

  it('発行はCSRF Token付きのMutationとして送り、原値を返す', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        data: { issueRecipientCode: { code, codeId, expiresAt } },
      }),
    );

    expect(await createRecipientCodeClient(fetcher).issue(csrf)).toEqual({
      status: 'ok',
      value: { code, codeId, expiresAt },
    });

    const request = sent(fetcher);
    expect(request.headers.get('x-csrf-token')).toBe(csrf);
    expect(request.body).toEqual({
      query: expect.stringContaining('mutation IssueRecipientCode'),
      operationName: 'IssueRecipientCode',
    });
  });

  it('取消は対象のcodeIdだけを入力にしてCSRF Token付きで送る', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ data: { revokeRecipientCode: { status: 'REVOKED' } } }),
      );

    expect(
      await createRecipientCodeClient(fetcher).revoke(codeId, csrf),
    ).toEqual({ status: 'ok', value: 'REVOKED' });

    const request = sent(fetcher);
    expect(request.headers.get('x-csrf-token')).toBe(csrf);
    expect(request.body).toEqual({
      query: expect.stringContaining('mutation RevokeRecipientCode'),
      operationName: 'RevokeRecipientCode',
      variables: { input: { codeId } },
    });
  });

  it.each(['inspect', 'issue', 'revoke'] as const)(
    '%sの通信断を結果不明として返し、例外の診断を伝えない',
    async (operation) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockRejectedValue(new TypeError('network synthetic-csrf-token'));
      const client = createRecipientCodeClient(fetcher);
      const result =
        operation === 'inspect'
          ? await client.inspect()
          : operation === 'issue'
            ? await client.issue(csrf)
            : await client.revoke(codeId, csrf);
      expect(result).toEqual({ status: 'unavailable' });
    },
  );
});
