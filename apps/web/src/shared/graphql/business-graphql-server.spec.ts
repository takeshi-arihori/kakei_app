import { describe, expect, it, vi } from 'vitest';
import { sendServerGraphQL } from './business-graphql-server';

const request = {
  document: 'query Synthetic { synthetic }',
  operationName: 'Synthetic',
};
const ok = () =>
  vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ data: { synthetic: true } }));
const read = vi.fn(async (response: Response) => ({
  status: 'ok' as const,
  value: (await response.json()) as unknown,
}));
const session = 'kakei_dev_auth_session=synthetic-session';

describe('Server ComponentからのServer間Query', () => {
  it('Session Cookie 1つだけ・X-Kakei-Request・JSONを付け、Originを付けずno-storeで固定loopbackへ送る', async () => {
    const fetcher = ok();

    const result = await sendServerGraphQL(
      'g_state={"i_l":0}; kakei_dev_auth_session=synthetic-session; theme=dark',
      request,
      read,
      { mode: 'development', fetcher },
    );

    expect(result).toEqual({
      status: 'ok',
      value: { data: { synthetic: true } },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [target, init] = fetcher.mock.calls[0];
    expect(target).toBe('http://127.0.0.1:3001/graphql');
    expect(init?.method).toBe('POST');
    expect(init?.cache).toBe('no-store');
    expect(init?.redirect).toBe('manual');
    const headers = new Headers(init?.headers);
    expect([...headers.keys()].sort()).toEqual([
      'content-type',
      'cookie',
      'x-kakei-request',
    ]);
    expect(headers.get('cookie')).toBe(
      'kakei_dev_auth_session=synthetic-session',
    );
    expect(headers.get('x-kakei-request')).toBe('1');
    expect(headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({
      query: request.document,
      operationName: 'Synthetic',
    });
  });

  it.each([
    [null],
    [''],
    ['theme=dark'],
    ['kakei_dev_auth_session_old=x'],
    ['__Host-kakei-auth-session=x'],
  ])('開発Session Cookieがない（%s）なら送らず未認証にする', async (cookie) => {
    const fetcher = ok();
    expect(
      await sendServerGraphQL(cookie, request, read, {
        mode: 'development',
        fetcher,
      }),
    ).toEqual({ status: 'authentication-required' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ['重複', 'kakei_dev_auth_session=a; kakei_dev_auth_session=b'],
    ['空値', 'kakei_dev_auth_session='],
    ['区切り文字を含む値', 'kakei_dev_auth_session="a,b"'],
    ['上限超過', 'kakei_dev_auth_session=' + 'a'.repeat(4097)],
  ])('Session Cookieの%sは送らず取得不能にする', async (_, cookie) => {
    const fetcher = ok();
    expect(
      await sendServerGraphQL(cookie, request, read, {
        mode: 'development',
        fetcher,
      }),
    ).toEqual({ status: 'unavailable' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['production', 'test', undefined])(
    '%sではAPIへ接続しない',
    async (mode) => {
      const fetcher = ok();
      expect(
        await sendServerGraphQL(session, request, read, { mode, fetcher }),
      ).toEqual({ status: 'unavailable' });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it('変数があればBodyのvariablesだけに入れ、なければ付けない', async () => {
    const fetcher = ok();
    await sendServerGraphQL(
      session,
      { ...request, variables: { groupId: 'synthetic' } },
      read,
      { mode: 'development', fetcher },
    );
    await sendServerGraphQL(session, request, read, {
      mode: 'development',
      fetcher,
    });
    const bodies = fetcher.mock.calls.map(
      ([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>,
    );
    expect(bodies[0]).toMatchObject({ variables: { groupId: 'synthetic' } });
    expect(bodies[0].query).toBe(request.document);
    expect(bodies[1]).not.toHaveProperty('variables');
  });

  it('接続障害を診断なしの取得不能にする', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error('ECONNREFUSED synthetic-session'));
    expect(
      await sendServerGraphQL(session, request, read, {
        mode: 'development',
        fetcher,
      }),
    ).toEqual({ status: 'unavailable' });
  });

  it('応答の読取りで起きた例外を取得不能にする', async () => {
    const failing = vi.fn(async () => {
      throw new Error('synthetic-session');
    });
    expect(
      await sendServerGraphQL(session, request, failing, {
        mode: 'development',
        fetcher: ok(),
      }),
    ).toEqual({ status: 'unavailable' });
  });
});
