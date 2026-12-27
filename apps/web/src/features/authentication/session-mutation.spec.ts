import { describe, expect, it, vi } from 'vitest';
import { sendWithSession } from './session-mutation';

describe('SessionのCSRF Tokenを付けたMutationの送信', () => {
  it('確認したSessionのCSRF Tokenで1回だけ送り、結果をそのまま返す', async () => {
    const result = { status: 'conflict' } as const;
    const send = vi.fn(async () => result);
    expect(
      await sendWithSession(
        async () => ({
          status: 'ok',
          value: { csrfToken: 'synthetic-csrf', expiresAt: 1 },
        }),
        send,
      ),
    ).toBe(result);
    expect(send.mock.calls).toEqual([['synthetic-csrf']]);
  });
  it.each([
    [{ status: 'required' }, { status: 'authentication-required' }],
    [
      { status: 'limited', retryAt: 1 },
      { status: 'not-sent', reason: 'rate-limited' },
    ],
    [
      { status: 'unavailable' },
      { status: 'not-sent', reason: 'session-unavailable' },
    ],
    [
      { status: 'rejected' },
      { status: 'not-sent', reason: 'session-unavailable' },
    ],
  ] as const)('Session確認が%jなら送らない', async (session, expected) => {
    const send = vi.fn(async () => ({ status: 'ok' }) as const);
    expect(await sendWithSession(async () => session, send)).toEqual(expected);
    expect(send).not.toHaveBeenCalled();
  });
});
