import { describe, expect, it, vi } from 'vitest';
import { postBrowserGraphQL } from './business-graphql-browser';

const request = {
  document: 'mutation Synthetic { synthetic }',
  operationName: 'Synthetic',
  variables: { input: { value: 'x' } },
};

describe('Browserから同一Origin/graphqlへの送信', () => {
  it('CSRF Tokenがあれば、相対/graphqlへX-Kakei-Request・X-CSRF-Token付きのJSON POSTを送る', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: {} }));

    await postBrowserGraphQL(fetcher, request, 'synthetic-csrf-token');

    const [target, init] = fetcher.mock.calls[0];
    expect(target).toBe('/graphql');
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(init?.headers);
    expect([...headers.keys()].sort()).toEqual([
      'content-type',
      'x-csrf-token',
      'x-kakei-request',
    ]);
    expect(headers.get('x-csrf-token')).toBe('synthetic-csrf-token');
    expect(headers.get('x-kakei-request')).toBe('1');
    expect(JSON.parse(String(init?.body))).toEqual({
      query: request.document,
      operationName: 'Synthetic',
      variables: request.variables,
    });
  });

  it('QueryはCSRF Tokenを付けず、変数がなければvariablesを送らない', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: {} }));

    await postBrowserGraphQL(fetcher, {
      document: 'query Synthetic { synthetic }',
      operationName: 'Synthetic',
    });

    const [, init] = fetcher.mock.calls[0];
    expect([...new Headers(init?.headers).keys()].sort()).toEqual([
      'content-type',
      'x-kakei-request',
    ]);
    expect(JSON.parse(String(init?.body))).toEqual({
      query: 'query Synthetic { synthetic }',
      operationName: 'Synthetic',
    });
  });

  it('通信断は呼出し元へ例外として返す（分類は呼出し元が行う）', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError('network'));
    await expect(postBrowserGraphQL(fetcher, request)).rejects.toThrow(
      TypeError,
    );
  });
});
