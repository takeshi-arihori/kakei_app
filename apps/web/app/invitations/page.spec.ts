import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadMyRecipientCode, redirect } = vi.hoisted(() => ({
  loadMyRecipientCode: vi.fn(),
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
vi.mock('../../src/features/invitations/graphql/recipient-code-server', () => ({
  loadMyRecipientCode,
}));

import InvitationsPage from './page';

const render = async () => renderToStaticMarkup(await InvitationsPage());
const text = (html: string) => html.replace(/<[^>]*>/g, '');

describe('招待の画面（Server Component）', () => {
  beforeEach(() => {
    loadMyRecipientCode.mockReset();
    redirect.mockClear();
  });

  it('受信RequestのCookieでServer間に状態を取得し、招待コードの節を表示する', async () => {
    loadMyRecipientCode.mockResolvedValue({ status: 'ok', value: null });

    const html = await render();

    expect(loadMyRecipientCode).toHaveBeenCalledExactlyOnceWith(
      'kakei_dev_auth_session=synthetic-session',
    );
    expect(html).toContain('<h1 class="auth-title">招待</h1>');
    expect(text(html)).toContain('まだ発行したコードはありません。');
  });

  it('未ログインなら戻り先なしで/loginへredirectする', async () => {
    loadMyRecipientCode.mockResolvedValue({
      status: 'authentication-required',
    });

    await expect(render()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/login');
  });

  it.each([
    [
      'rate-limited',
      '操作の回数が上限に達しました。60秒ほど待ってから、再読み込みしてください。',
    ],
    [
      'unavailable',
      '現在、招待コードの状態を取得できません。時間をおいて、もう一度お試しください。',
    ],
    [
      'rejected',
      '現在、招待コードの状態を取得できません。時間をおいて、もう一度お試しください。',
    ],
  ] as const)(
    '%sでは取得できない案内と再読み込みのLinkだけを出す',
    async (status, description) => {
      loadMyRecipientCode.mockResolvedValue({ status });

      const html = await render();

      expect(html).toContain('<h1>招待を表示できません</h1>');
      expect(html).toContain(`<p>${description}</p>`);
      expect(html).toMatch(
        /<a class="home-link" href="\/invitations">再読み込み<\/a>/,
      );
      expect(html).not.toContain('<button');
      expect(redirect).not.toHaveBeenCalled();
    },
  );
});
