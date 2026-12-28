import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadGroupExpenses, redirect } = vi.hoisted(() => ({
  loadGroupExpenses: vi.fn(),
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
vi.mock(
  '../../../../src/features/expenses/graphql/group-expenses-server',
  () => ({ loadGroupExpenses }),
);

import { GroupExpensesSection } from './group-expenses-section';
import GroupExpensesPage from './page';

const groupId = '11111111-1111-4111-8111-111111111111';
const after = '22222222-2222-4222-8222-222222222222';
const path = `/groups/${groupId}/expenses`;
const render = async (position?: string, id = groupId) =>
  renderToStaticMarkup(
    await GroupExpensesSection({ groupId: id, after: position }),
  );
const page = (query: Record<string, string | string[]>) =>
  GroupExpensesPage({
    params: Promise.resolve({ groupId }),
    searchParams: Promise.resolve(query),
  }) as Promise<
    ReactElement<{
      fallback: ReactElement;
      children: ReactElement<{ groupId: string; after?: string }>;
    }>
  >;

describe('支出一覧の画面（Server Component）', () => {
  beforeEach(() => {
    loadGroupExpenses.mockReset();
    redirect.mockClear();
  });

  it('受信RequestのCookieとURLの位置で取得し、一覧と概要へ戻るLinkを表示する', async () => {
    loadGroupExpenses.mockResolvedValue({
      status: 'ok',
      value: {
        list: { items: [], hasMore: false },
        group: { lifecycle: 'ACTIVE', activeParticipants: [] },
      },
    });
    const html = await render(after);
    expect(loadGroupExpenses).toHaveBeenCalledExactlyOnceWith(
      'kakei_dev_auth_session=synthetic-session',
      groupId,
      after,
    );
    expect(html).toContain('<h1 class="auth-title">グループの支出</h1>');
    expect(html).toContain('これより前の支出はありません。');
    expect(html).toContain(
      `<a class="home-link" href="/groups/${groupId}">グループの概要へ戻る</a>`,
    );
  });

  it.each([
    ['ACTIVE', true],
    ['CLOSING', false],
    ['ARCHIVED', false],
  ])('%sのGroupで登録画面へのLinkを出すのは%s', async (lifecycle, shown) => {
    loadGroupExpenses.mockResolvedValue({
      status: 'ok',
      value: {
        list: { items: [], hasMore: false },
        group: { lifecycle, activeParticipants: [] },
      },
    });
    expect(
      (await render()).includes(`href="${path}/new">支出を登録する</a>`),
    ).toBe(shown);
  });

  it('未ログインなら戻り先なしで/loginへredirectする', async () => {
    loadGroupExpenses.mockResolvedValue({ status: 'authentication-required' });
    await expect(render()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/login');
  });

  it('見られないGroupは理由もIDも示さない', async () => {
    loadGroupExpenses.mockResolvedValue({ status: 'not-found' });
    const html = await render();
    expect(html).toContain('<h1>このグループを表示できません</h1>');
    expect(html).not.toContain(groupId);
  });

  it('先頭の取得に失敗したら、同じ画面の再読み込みだけを出す', async () => {
    loadGroupExpenses.mockResolvedValue({ status: 'unavailable' });
    const html = await render();
    expect(html).toContain('<h1>支出を表示できません</h1>');
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain(`href="${path}">再読み込み</a>`);
  });

  it('続きの取得に失敗したら、同じ位置の再読み込みと先頭へのLinkを出す', async () => {
    loadGroupExpenses.mockResolvedValue({ status: 'unavailable' });
    const html = await render(after);
    expect(html).toContain('<h1>支出を表示できません</h1>');
    expect(html).toContain(`href="${path}?after=${after}">再読み込み</a>`);
    expect(html).toContain(`href="${path}">先頭へ戻る</a>`);
  });

  it('続きの位置が不正なら、再試行ではなく先頭へのLinkだけを出す', async () => {
    loadGroupExpenses.mockResolvedValue({ status: 'invalid-position' });
    const html = await render(after);
    expect(html).toContain('<h1>続きを表示できません</h1>');
    expect(html).toContain(`href="${path}">先頭へ戻る</a>`);
    expect(html).not.toContain('再読み込み');
    expect(html).not.toContain(after);
  });

  it('位置が変わるたびに読込み中を出し、重複した位置は最初の値だけを使う', async () => {
    const first = await page({});
    const next = await page({ after: [after, 'synthetic'] });
    expect(first.key).not.toBe(next.key);
    expect(renderToStaticMarkup(next.props.fallback)).toContain(
      '読み込んでいます',
    );
    expect(first.props.children.props).toEqual({ groupId, after: undefined });
    expect(next.props.children.props).toEqual({ groupId, after });
  });
});
