import { describe, expect, it, vi } from 'vitest';
import { loadMyPendingInvitations } from './pending-invitation-server';

const session = 'kakei_dev_auth_session=synthetic-session';

describe('本人Pending一覧のServer間Query', () => {
  it('MyPendingInvitationsをServer間で送り、検査済みの一覧を返す', async () => {
    const value = { items: [], hasMore: false };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ data: { myPendingInvitations: value } }),
      );
    expect(
      await loadMyPendingInvitations(session, { mode: 'development', fetcher }),
    ).toEqual({ status: 'ok', value });
    const [target, init] = fetcher.mock.calls[0];
    expect(target).toBe('http://127.0.0.1:3001/graphql');
    expect(JSON.parse(String(init?.body))).toEqual({
      query: expect.stringContaining('query MyPendingInvitations'),
      operationName: 'MyPendingInvitations',
    });
  });

  it.each([
    [
      'Session Cookieがなければ',
      'theme=dark',
      'development',
      'authentication-required',
    ],
    ['Productionでは', session, 'production', 'unavailable'],
  ] as const)('%s送らない', async (_, cookie, mode, status) => {
    const fetcher = vi.fn<typeof fetch>();
    expect(await loadMyPendingInvitations(cookie, { mode, fetcher })).toEqual({
      status,
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
