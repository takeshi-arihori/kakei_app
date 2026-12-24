import { describe, expect, it, vi } from 'vitest';
import { loadMyRecipientCode } from './recipient-code-server';

const status = {
  codeId: '0f8e2d4c-6b1a-4c3e-8d2f-1a2b3c4d5e6f',
  state: 'CONSUMED',
  expiresAt: '2026-12-18T01:10:00.000Z',
};
const session = 'kakei_dev_auth_session=synthetic-session';

describe('自分の招待コードの状態のServer間Query', () => {
  it('MyRecipientCodeをServer間で送り、検査済みの状態を返す', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: { myRecipientCode: status } }));

    expect(
      await loadMyRecipientCode(session, { mode: 'development', fetcher }),
    ).toEqual({ status: 'ok', value: status });

    const [target, init] = fetcher.mock.calls[0];
    expect(target).toBe('http://127.0.0.1:3001/graphql');
    expect(JSON.parse(String(init?.body))).toEqual({
      query: expect.stringContaining('query MyRecipientCode'),
      operationName: 'MyRecipientCode',
    });
  });

  it('開発Session Cookieがなければ送らず未認証にする', async () => {
    const fetcher = vi.fn<typeof fetch>();
    expect(
      await loadMyRecipientCode('theme=dark', { mode: 'development', fetcher }),
    ).toEqual({ status: 'authentication-required' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('Productionでは送らず取得不能にする', async () => {
    const fetcher = vi.fn<typeof fetch>();
    expect(
      await loadMyRecipientCode(session, { mode: 'production', fetcher }),
    ).toEqual({ status: 'unavailable' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('RATE_LIMITEDを分類して返す', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        errors: [
          {
            message: 'x',
            extensions: {
              code: 'RATE_LIMITED',
              requestId: '00000000-0000-4000-8000-000000000001',
            },
          },
        ],
        data: { myRecipientCode: null },
      }),
    );
    expect(
      await loadMyRecipientCode(session, { mode: 'development', fetcher }),
    ).toEqual({ status: 'rate-limited' });
  });
});
