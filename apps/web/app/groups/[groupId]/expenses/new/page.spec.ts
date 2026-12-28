import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { loadExpenseGroup, redirect } = vi.hoisted(() => ({
  loadExpenseGroup: vi.fn(),
  redirect: vi.fn((): never => {
    throw new Error('NEXT_REDIRECT');
  }),
}));
vi.mock('next/headers', () => ({
  headers: async () =>
    new Headers({ cookie: 'kakei_dev_auth_session=synthetic-session' }),
}));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock(
  '../../../../../src/features/expenses/graphql/group-expenses-server',
  () => ({ loadExpenseGroup }),
);

import NewExpensePage from './page';

const groupId = '11111111-1111-4111-8111-111111111111';
const listPath = `/groups/${groupId}/expenses`;
const me = { participantId: 'p1', joinOrder: 1, isMe: true, isOwner: true };
const render = async () =>
  renderToStaticMarkup(
    await NewExpensePage({ params: Promise.resolve({ groupId }) }),
  );
const answer = (lifecycle: string) =>
  loadExpenseGroup.mockResolvedValue({
    status: 'ok',
    value: { lifecycle, activeParticipants: [me] },
  });

describe('支出の登録画面（Server Component）', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-28T15:00:00.000Z') });
    loadExpenseGroup.mockReset();
    redirect.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('受信RequestのCookieで参加者を取得し、Tokyoの今日を初期値にしたFormを出す', async () => {
    answer('ACTIVE');
    const html = await render();
    expect(loadExpenseGroup).toHaveBeenCalledExactlyOnceWith(
      'kakei_dev_auth_session=synthetic-session',
      groupId,
    );
    expect(html).toContain('<h1 class="auth-title">支出の登録</h1>');
    expect(html).toContain('参加者1（あなた・オーナー）');
    expect(html).toContain('max="2026-12-29"');
    expect(html).toContain(`href="${listPath}"`);
    // Hydration前の入力は送信内容へ入らないので、ServerのHTMLでは操作させない。
    expect(html).toContain('<fieldset class="expense-fields" disabled="">');
    expect(html).toMatch(/<button type="submit" disabled="">/);
  });

  it.each(['CLOSING', 'ARCHIVED'])(
    '%sのGroupではFormを出さず、登録できないことと一覧へのLinkを出す',
    async (lifecycle) => {
      answer(lifecycle);
      const html = await render();
      expect(html).toContain('<h1>支出を登録できません</h1>');
      expect(html).toContain(`href="${listPath}"`);
      expect(html).not.toContain('<form');
    },
  );

  it('未ログインなら戻り先なしで/loginへredirectする', async () => {
    loadExpenseGroup.mockResolvedValue({ status: 'authentication-required' });
    await expect(render()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/login');
  });

  it('見られないGroupは理由もIDも示さない', async () => {
    loadExpenseGroup.mockResolvedValue({ status: 'not-found' });
    const html = await render();
    expect(html).toContain('<h1>このグループを表示できません</h1>');
    expect(html).not.toContain(groupId);
  });

  it('取得に失敗したら、同じ画面の再読み込みを出す', async () => {
    loadExpenseGroup.mockResolvedValue({ status: 'unavailable' });
    const html = await render();
    expect(html).toContain('<h1>登録画面を表示できません</h1>');
    expect(html).toContain(`href="${listPath}/new">再読み込み</a>`);
  });
});
