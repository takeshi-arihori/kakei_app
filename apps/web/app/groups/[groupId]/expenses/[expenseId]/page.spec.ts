import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadGroupExpense, redirect } = vi.hoisted(() => ({
  loadGroupExpense: vi.fn(),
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
  '../../../../../src/features/expenses/graphql/group-expenses-server',
  () => ({ loadGroupExpense }),
);

import ExpenseDetailPage from './page';

const groupId = '11111111-1111-4111-8111-111111111111';
const expenseId = '22222222-2222-4222-8222-222222222222';
const after = '33333333-3333-4333-8333-333333333333';
const list = `/groups/${groupId}/expenses`;
const render = async (position?: string | string[]) =>
  renderToStaticMarkup(
    await ExpenseDetailPage({
      params: Promise.resolve({ groupId, expenseId }),
      searchParams: Promise.resolve({ after: position }),
    }),
  );
const participant = { participantId: 'synthetic-p1', joinOrder: 1 };
const content = {
  occurredOn: '2026-12-01',
  amount: 100,
  description: '合成の買い物',
  payer: participant,
  allocations: [{ participant, percentage: 100, burden: 100 }],
};
const at = '2026-12-02T01:02:03.004Z';
const ok = {
  status: 'ok',
  value: {
    detail: {
      expense: {
        ...content,
        expenseId,
        registeredAt: at,
        status: 'REGISTERED',
        isCorrected: false,
      },
      revisions: [
        {
          ...content,
          version: 1,
          kind: 'REGISTERED',
          at,
          actor: null,
          reason: null,
        },
      ],
    },
    group: {
      lifecycle: 'ACTIVE',
      activeParticipants: [{ ...participant, isMe: true, isOwner: true }],
    },
  },
};

describe('支出の詳細画面（Server Component）', () => {
  beforeEach(() => {
    loadGroupExpense.mockReset();
    redirect.mockClear();
  });

  it('受信RequestのCookieとURLのIDで取得し、詳細と一覧へ戻るLinkだけを表示する', async () => {
    loadGroupExpense.mockResolvedValue(ok);
    const html = await render();
    expect(loadGroupExpense).toHaveBeenCalledExactlyOnceWith(
      'kakei_dev_auth_session=synthetic-session',
      groupId,
      expenseId,
    );
    expect(html).toContain('<h1 class="auth-title">支出の詳細</h1>');
    expect(html).toContain('合成の買い物');
    expect(html).toContain(`href="${list}">支出の一覧へ戻る</a>`);
    // 訂正と取消は後続Task（#435・#436）。動かない操作を先に出さない。
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).not.toContain('<button');
  });

  it('来た一覧のページへ戻し、重複した位置は最初の値だけを使う', async () => {
    loadGroupExpense.mockResolvedValue(ok);
    const back = `href="${list}?after=${after}">支出の一覧へ戻る</a>`;
    expect(await render(after)).toContain(back);
    expect(await render([after, 'synthetic'])).toContain(back);
  });

  it('未ログインなら戻り先なしで/loginへredirectする', async () => {
    loadGroupExpense.mockResolvedValue({ status: 'authentication-required' });
    await expect(render()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/login');
  });

  it('見られない支出は、理由もIDも示さず一覧へ案内する', async () => {
    loadGroupExpense.mockResolvedValue({ status: 'not-found' });
    const html = await render(after);
    expect(html).toContain('<h1>この支出を表示できません</h1>');
    expect(html).toContain(
      `href="${list}?after=${after}">支出の一覧へ戻る</a>`,
    );
    expect(html.replace(/<[^>]*>/g, '')).not.toMatch(/[0-9a-f]{8}-/);
    expect(html).not.toContain('再読み込み');
  });

  it('取得に失敗したら、同じ位置を持つ再読み込みと一覧へのLinkを出す', async () => {
    loadGroupExpense.mockResolvedValue({ status: 'unavailable' });
    const html = await render(after);
    expect(html).toContain('<h1>支出を表示できません</h1>');
    expect(html).toContain(
      `href="${list}/${expenseId}?after=${after}">再読み込み</a>`,
    );
    expect(html).toContain(
      `href="${list}?after=${after}">支出の一覧へ戻る</a>`,
    );
  });
});
