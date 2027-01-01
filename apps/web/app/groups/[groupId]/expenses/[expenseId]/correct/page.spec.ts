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
  '../../../../../../src/features/expenses/graphql/group-expenses-server',
  () => ({ loadGroupExpense }),
);

import { ReloadOnRestore } from '../../reload-on-restore';
import CorrectExpensePage from './page';

const groupId = '11111111-1111-4111-8111-111111111111';
const expenseId = '22222222-2222-4222-8222-222222222222';
const after = '33333333-3333-4333-8333-333333333333';
const list = `/groups/${groupId}/expenses`;
const detail = `${list}/${expenseId}?after=${after}`;
const load = (position?: string | string[]) =>
  CorrectExpensePage({
    params: Promise.resolve({ groupId, expenseId }),
    searchParams: Promise.resolve({ after: position }),
  });
const render = async (position?: string | string[]) =>
  renderToStaticMarkup(await load(position));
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
      version: 1,
      viewerCanCorrect: true,
      viewerCanCancel: true,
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

describe('支出の訂正画面（Server Component）', () => {
  beforeEach(() => {
    loadGroupExpense.mockReset();
    redirect.mockClear();
  });

  it('受信RequestのCookieとURLのIDで取得し、いまの値を入れたFormと詳細へ戻るLinkを出す', async () => {
    loadGroupExpense.mockResolvedValue(ok);
    const html = await render(after);
    expect(loadGroupExpense).toHaveBeenCalledExactlyOnceWith(
      'kakei_dev_auth_session=synthetic-session',
      groupId,
      expenseId,
    );
    expect(html).toContain('<h1 class="auth-title">支出の訂正</h1>');
    expect(html).toContain('value="合成の買い物"');
    expect(html).toContain(`href="${detail}">支出の詳細へ戻る</a>`);
    // Hydrationの前は操作を受け取れないので、止めておく。
    expect(html).toContain('<fieldset class="expense-fields" disabled="">');
  });

  it('bfcacheから復元されたら、古い内容を見せずに読み直す部品を置く', async () => {
    loadGroupExpense.mockResolvedValue(ok);
    const { children } = (await load()).props;
    expect(
      children.some(({ type }: { type: unknown }) => type === ReloadOnRestore),
    ).toBe(true);
  });

  it('訂正できない支出では、理由を区別せずFormを出さずに詳細へ案内する', async () => {
    loadGroupExpense.mockResolvedValue({
      status: 'ok',
      value: {
        ...ok.value,
        detail: { ...ok.value.detail, viewerCanCorrect: false },
      },
    });
    const html = await render(after);
    expect(html).toContain('<h1>この支出は訂正できません</h1>');
    expect(html).toContain(
      '<p>支出の詳細で、いまの内容と変更の履歴を確かめてください。</p>',
    );
    expect(html).toContain(`href="${detail}">支出の詳細を見る</a>`);
    expect(html).not.toContain('<form');
    expect(html).not.toMatch(/登録|オーナー|権限|上限|取消/);
  });

  it('見られない支出は、詳細と同じ案内にする', async () => {
    loadGroupExpense.mockResolvedValue({ status: 'not-found' });
    const html = await render(after);
    expect(html).toContain('<h1>この支出を表示できません</h1>');
    expect(html).toContain(
      `href="${list}?after=${after}">支出の一覧へ戻る</a>`,
    );
    expect(html.replace(/<[^>]*>/g, '')).not.toMatch(/[0-9a-f]{8}-/);
  });

  it('取得に失敗したら、同じ位置を持つ再読み込みと詳細へのLinkを出す', async () => {
    loadGroupExpense.mockResolvedValue({ status: 'unavailable' });
    const html = await render([after, 'synthetic']);
    expect(html).toContain('<h1>訂正の画面を表示できません</h1>');
    expect(html).toContain(
      `href="${list}/${expenseId}/correct?after=${after}">再読み込み</a>`,
    );
    expect(html).toContain(`href="${detail}">支出の詳細へ戻る</a>`);
  });

  it('未ログインなら戻り先なしで/loginへredirectする', async () => {
    loadGroupExpense.mockResolvedValue({ status: 'authentication-required' });
    await expect(render()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/login');
  });
});
