import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadGroupOverview, redirect } = vi.hoisted(() => ({
  loadGroupOverview: vi.fn(),
  // Next.jsのredirectは例外で描画を止める。同じく例外にして、続きを描画しないことを確かめる。
  redirect: vi.fn((): never => {
    throw new Error('NEXT_REDIRECT');
  }),
}));
vi.mock('next/headers', () => ({
  headers: async () =>
    new Headers({ cookie: 'kakei_dev_auth_session=synthetic-session' }),
}));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('../../../src/features/groups/graphql/group-overview-server', () => ({
  loadGroupOverview,
}));

import GroupPage from './page';

const groupId = '11111111-1111-4111-8111-111111111111';
const render = async (id = groupId) =>
  renderToStaticMarkup(
    await GroupPage({ params: Promise.resolve({ groupId: id }) }),
  );
const text = (html: string) => html.replace(/<[^>]*>/g, '');

describe('Group概要の画面（Server Component）', () => {
  beforeEach(() => {
    loadGroupOverview.mockReset();
    redirect.mockClear();
  });

  it('URLのGroupを受信RequestのCookieで取得し、概要と一覧へ戻るLinkを表示する', async () => {
    loadGroupOverview.mockResolvedValue({
      status: 'ok',
      value: {
        groupId,
        version: 1,
        lifecycle: 'ACTIVE',
        myRole: 'OWNER',
        activeParticipantCount: 1,
        createdAt: '2026-11-20T01:02:03.004Z',
        joinedAt: '2026-11-20T01:02:03.004Z',
        deleteEligibleAt: null,
        pendingInvitations: { items: [], hasMore: false },
      },
    });
    const html = await render();
    expect(loadGroupOverview).toHaveBeenCalledExactlyOnceWith(
      'kakei_dev_auth_session=synthetic-session',
      groupId,
    );
    expect(html).toContain('<h1 class="auth-title">グループの概要</h1>');
    expect(text(html)).toContain('返事待ちの招待はありません。');
    expect(html).toMatch(/<a [^>]*href="\/groups">自分のグループへ戻る<\/a>/);
    expect(html).toContain(
      `href="/groups/${groupId}/expenses">支出の一覧を見る</a>`,
    );
  });

  it('未ログインなら戻り先なしで/loginへredirectする', async () => {
    loadGroupOverview.mockResolvedValue({ status: 'authentication-required' });
    await expect(render()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/login');
  });

  it('不在・権限外と形式不正を区別せず、IDも示さない', async () => {
    loadGroupOverview.mockResolvedValueOnce({ status: 'not-found' });
    const missing = await render();
    loadGroupOverview.mockResolvedValueOnce({ status: 'invalid-input' });
    expect(await render('synthetic-invalid')).toBe(missing);
    expect(missing).toContain('<h1>このグループを表示できません</h1>');
    expect(missing).toMatch(/<a class="home-link" href="\/groups">/);
    expect(missing).not.toContain(groupId);
  });

  it.each(['unavailable', 'rejected'])(
    '%sでは取得できない案内と、同じ画面の再読み込みだけを出す',
    async (status) => {
      loadGroupOverview.mockResolvedValue({ status });
      const html = await render();
      expect(html).toContain('<h1>グループを表示できません</h1>');
      expect(html).toContain(
        `<a class="home-link" href="/groups/${groupId}">再読み込み</a>`,
      );
      expect(html).not.toContain('<button');
    },
  );
});
