import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadMyPendingInvitations, loadMyRecipientCode, redirect } = vi.hoisted(
  () => ({
    loadMyPendingInvitations: vi.fn(),
    loadMyRecipientCode: vi.fn(),
    // Next.jsのredirectは例外で描画を止める。同じく例外にして、続きを描画しないことを確かめる。
    redirect: vi.fn((): never => {
      throw new Error('NEXT_REDIRECT');
    }),
  }),
);
vi.mock('next/headers', () => ({
  headers: async () =>
    new Headers({ cookie: 'kakei_dev_auth_session=synthetic-session' }),
}));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('../../src/features/invitations/graphql/recipient-code-server', () => ({
  loadMyRecipientCode,
}));
vi.mock(
  '../../src/features/invitations/graphql/pending-invitation-server',
  () => ({ loadMyPendingInvitations }),
);

import InvitationsPage from './page';

const render = async () => renderToStaticMarkup(await InvitationsPage());
const cookie = 'kakei_dev_auth_session=synthetic-session';
const pending = {
  status: 'ok',
  value: {
    items: [
      {
        invitationId: 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
        groupId: '11111111-1111-4111-8111-111111111111',
        groupVersion: 3,
        invitedAt: '2026-12-20T01:02:03.004Z',
        expiresAt: '2026-12-27T01:02:03.004Z',
        activeParticipantCount: 2,
      },
    ],
    hasMore: false,
  },
} as const;
const text = (html: string) => html.replace(/<[^>]*>/g, '');

describe('招待の画面（Server Component）', () => {
  beforeEach(() => {
    loadMyRecipientCode
      .mockReset()
      .mockResolvedValue({ status: 'ok', value: null });
    loadMyPendingInvitations.mockReset().mockResolvedValue(pending);
    redirect.mockClear();
  });

  it('受信RequestのCookieで2つの状態を別々に取得し、両方の節を表示する', async () => {
    const html = await render();

    expect(loadMyRecipientCode).toHaveBeenCalledExactlyOnceWith(cookie);
    expect(loadMyPendingInvitations).toHaveBeenCalledExactlyOnceWith(cookie);
    expect(html).toContain('<h1 class="auth-title">招待</h1>');
    expect(text(html)).toContain('まだ発行したコードはありません。');
    expect(text(html)).toContain('AB12-CD34');
  });

  it.each([
    ['招待コード', loadMyRecipientCode],
    ['届いている招待', loadMyPendingInvitations],
  ])(
    '%sの取得が未ログインなら、戻り先なしで/loginへredirectする',
    async (_, load) => {
      load.mockResolvedValue({ status: 'authentication-required' });

      await expect(render()).rejects.toThrow('NEXT_REDIRECT');
      expect(redirect).toHaveBeenCalledExactlyOnceWith('/login');
    },
  );

  it.each([
    ['unavailable', '現在、招待コードの状態を取得できません。'],
    ['rate-limited', '60秒ほど待ってから、ページを再読み込みしてください。'],
  ] as const)(
    '招待コードだけ取得できなければ（%s）、コードの操作を出さずに一覧を使えるようにする',
    async (status, description) => {
      loadMyRecipientCode.mockResolvedValue({ status });

      const html = await render();

      expect(text(html)).toContain(description);
      expect(html).not.toContain('コードを発行</button>');
      expect(html).toContain('参加する</button>');
    },
  );

  it('一覧だけ取得できなければ、0件と示さずにコードを使えるようにする', async () => {
    loadMyPendingInvitations.mockResolvedValue({ status: 'unavailable' });

    const html = await render();

    expect(text(html)).toContain('届いている招待を取得できませんでした。');
    expect(text(html)).not.toContain('届いている招待はありません。');
    expect(html).toContain('コードを発行</button>');
  });

  it.each([
    ['rate-limited', 'unavailable', '60秒ほど待ってから'],
    ['unavailable', 'rate-limited', '60秒ほど待ってから'],
    ['unavailable', 'rejected', '現在、招待の情報を取得できません。'],
  ] as const)(
    '両方とも取得できなければ（%s・%s）、案内と再読み込みのLinkだけを出す',
    async (code, invitations, description) => {
      loadMyRecipientCode.mockResolvedValue({ status: code });
      loadMyPendingInvitations.mockResolvedValue({ status: invitations });

      const html = await render();

      expect(html).toContain('<h1>招待を表示できません</h1>');
      expect(html).toContain(description);
      expect(html).toMatch(
        /<a class="home-link" href="\/invitations">再読み込み<\/a>/,
      );
      expect(html).not.toContain('<button');
      expect(redirect).not.toHaveBeenCalled();
    },
  );
});
