import { describe, expect, it, vi } from 'vitest';
import { loadGroupOverview } from './group-overview-server';

const groupId = '11111111-1111-4111-8111-111111111111';
const cookie = 'theme=dark; kakei_dev_auth_session=synthetic-session';
const overview = {
  groupId,
  version: 1,
  lifecycle: 'ACTIVE',
  myRole: 'OWNER',
  activeParticipantCount: 1,
  createdAt: '2026-11-20T01:02:03.004Z',
  joinedAt: '2026-11-20T01:02:03.004Z',
  deleteEligibleAt: null,
  pendingInvitations: { items: [], hasMore: false },
};

describe('Group概要のServer間Query', () => {
  it('groupIdを変数で渡し、検査済みの概要を返す', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: { group: overview } }));

    expect(
      await loadGroupOverview(cookie, groupId, {
        mode: 'development',
        fetcher,
      }),
    ).toEqual({ status: 'ok', value: overview });
    const [, init] = fetcher.mock.calls[0];
    expect(new Headers(init?.headers).get('cookie')).toBe(
      'kakei_dev_auth_session=synthetic-session',
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      query: expect.stringContaining('query GroupOverview'),
      operationName: 'GroupOverview',
      variables: { groupId },
    });
  });

  it.each([
    ['NOT_FOUND', 'not-found'],
    ['INVALID_INPUT', 'invalid-input'],
    ['AUTHENTICATION_REQUIRED', 'authentication-required'],
  ])('%sを%sとして返す', async (code, status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        errors: [{ message: 'x', extensions: { code } }],
        data: null,
      }),
    );
    expect(
      await loadGroupOverview(cookie, groupId, {
        mode: 'development',
        fetcher,
      }),
    ).toEqual({ status });
  });

  it('development以外ではAPIへ接続しない', async () => {
    const fetcher = vi.fn<typeof fetch>();
    expect(
      await loadGroupOverview(cookie, groupId, { mode: 'production', fetcher }),
    ).toEqual({ status: 'unavailable' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
