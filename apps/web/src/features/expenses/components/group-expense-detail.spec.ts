import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GroupExpenseDetailView } from './group-expense-detail';

type Props = ComponentProps<typeof GroupExpenseDetailView>;
type Revision = Props['detail']['revisions'][number];
const expenseId = '00000001-0000-4000-8000-000000000000';
const p1 = { participantId: 'synthetic-p1', joinOrder: 1 };
const p2 = { participantId: 'synthetic-p2', joinOrder: 2 };
const p4 = { participantId: 'synthetic-p4', joinOrder: 4 };
const content = {
  occurredOn: '2026-12-01',
  amount: 1001,
  description: '合成の買い物',
  payer: p1,
  allocations: [
    { participant: p1, percentage: 50, burden: 501 },
    { participant: p4, percentage: 50, burden: 500 },
  ],
};
const registered: Revision = {
  ...content,
  version: 1,
  kind: 'REGISTERED',
  at: '2026-12-01T15:30:00.000Z',
  actor: null,
  reason: null,
};
const corrected: Revision = {
  ...content,
  amount: 2000,
  allocations: [
    { participant: p1, percentage: 60, burden: 1200 },
    { participant: p4, percentage: 40, burden: 800 },
  ],
  version: 2,
  kind: 'CORRECTED',
  at: '2026-12-02T15:30:00.000Z',
  actor: p4,
  reason: '合成の理由',
};
const cancelled: Revision = {
  ...corrected,
  version: 3,
  kind: 'CANCELLED',
  at: '2026-12-03T15:30:00.000Z',
  actor: p1,
  reason: null,
};
const group: Props['group'] = {
  lifecycle: 'ACTIVE',
  activeParticipants: [
    { ...p1, isMe: false, isOwner: true },
    { ...p4, isMe: true, isOwner: false },
  ],
};
/** 履歴の最後の版を、いまの内容として描画する。 */
const render = (
  revisions: Revision[] = [registered, corrected, cancelled],
  override: Partial<Props['group']> = {},
) => {
  const { occurredOn, amount, description, payer, allocations, kind } =
    revisions[revisions.length - 1];
  return renderToStaticMarkup(
    createElement(GroupExpenseDetailView, {
      detail: {
        expense: {
          expenseId,
          registeredAt: registered.at,
          occurredOn,
          amount,
          description,
          payer,
          allocations,
          status: kind === 'CANCELLED' ? 'CANCELLED' : 'REGISTERED',
          isCorrected: revisions.some((r) => r.kind === 'CORRECTED'),
        },
        version: revisions.length,
        viewerCanCorrect: false,
        viewerCanCancel: false,
        revisions,
      },
      group: { ...group, ...override },
      actions: createElement('p', null, '操作の置き場所'),
    }),
  );
};
const text = (html: string) => html.replace(/<[^>]*>/g, '');
const historyOf = (html: string) => html.slice(html.indexOf('変更の履歴'));
const entriesOf = (html: string) =>
  historyOf(html).split('<li class="group-item">').slice(1);
const rejoinNote = '退出して再参加した人には、新しい番号が付きます。';

describe('支出の詳細の表示', () => {
  it('いまの内容と状態を、APIの値のまま示す', () => {
    const html = render();
    const current = html.slice(0, html.indexOf('変更の履歴'));
    expect(current).toContain('<bdi>合成の買い物</bdi>');
    expect(text(current)).toContain('取消済み');
    expect(text(current)).toContain('訂正あり');
    expect(current).toContain('<dt>金額</dt><dd>2,000円</dd>');
    expect(current).toContain('2026/12/01</time>');
    expect(current).toContain(
      '<dt>支払った人</dt><dd>参加者1（オーナー）</dd>',
    );
    expect(current).toMatch(/登録した日時.*2026\/12\/02 00:30/);
    expect(current).toMatch(/参加者4（あなた）.*40%.*800円/);
    expect(text(html)).not.toContain('synthetic-');
    expect(text(html)).not.toContain(expenseId);
    expect(text(html)).not.toContain(rejoinNote);
  });

  it('操作を、いまの内容の後、変更の履歴の前に置く', () => {
    const html = text(render());
    const place = html.indexOf('操作の置き場所');
    expect(place).toBeGreaterThan(html.indexOf('負担の内訳'));
    expect(place).toBeLessThan(html.indexOf('変更の履歴'));
  });

  it('履歴を版の昇順に示し、種別・日時・操作した人・理由・変わった項目を添える', () => {
    const [first, second, third] = entriesOf(render());
    expect(first).toContain('<h3>1. 登録</h3>');
    expect(first).toContain('2026/12/02 00:30</time>');
    expect(second).toContain('<h3>2. 訂正</h3>');
    expect(second).toContain('2026/12/03 00:30</time>');
    expect(second).toContain('<dt>操作した人</dt><dd>参加者4（あなた）</dd>');
    expect(second).toContain('<dt>理由</dt><dd><bdi>合成の理由</bdi></dd>');
    expect(second).toContain('<dt>変わった項目</dt><dd>金額、割合</dd>');
    expect(third).toContain('<h3>3. 取消</h3>');
    expect(third).toContain('<dt>操作した人</dt><dd>参加者1（オーナー）</dd>');
    expect(third).toContain('<dt>理由</dt><dd>なし</dd>');
    expect(third).not.toContain('変わった項目');
  });

  it('登録には、操作した人と理由の欄も、登録者を示す文言も出さない', () => {
    const html = render([registered]);
    const [first] = entriesOf(html);
    expect(first).not.toContain('操作した人');
    expect(first).not.toContain('理由');
    expect(text(html)).not.toMatch(/登録した人|登録者|不明/);
    expect(text(html)).not.toMatch(/取消済み|訂正あり/);
  });

  it('閉じた「この版の内容」に、その版の全内容を持つ', () => {
    const entries = entriesOf(render());
    for (const entry of entries)
      expect(entry).toContain('<details><summary>この版の内容</summary>');
    const [first, second] = entries.map((entry) =>
      entry.slice(entry.indexOf('<details>')),
    );
    expect(first).toContain('<dt>内容</dt><dd><bdi>合成の買い物</bdi></dd>');
    expect(first).toContain('<dt>金額</dt><dd>1,001円</dd>');
    expect(first).toContain('2026/12/01</time>');
    expect(first).toContain('<dt>支払った人</dt><dd>参加者1（オーナー）</dd>');
    expect(first).toMatch(/参加者1（オーナー）.*50%.*501円/);
    expect(second).toContain('<dt>金額</dt><dd>2,000円</dd>');
    expect(second).toMatch(/参加者1（オーナー）.*60%.*1,200円/);
  });

  it.each<[string, Partial<Revision>]>([
    ['金額', { amount: 1000 }],
    ['発生日', { occurredOn: '2026-11-30' }],
    ['内容', { description: null }],
    ['支払った人', { payer: p4 }],
    [
      '割合',
      {
        allocations: [
          { participant: p1, percentage: 40, burden: 401 },
          { participant: p4, percentage: 60, burden: 600 },
        ],
      },
    ],
  ])('直前の版から%sだけが変われば、それだけを示す', (name, change) => {
    const [, second] = entriesOf(
      render([registered, { ...corrected, ...content, ...change }]),
    );
    expect(second).toContain(`<dt>変わった項目</dt><dd>${name}</dd>`);
  });

  it('変わった項目は登録時ではなく直前の版と比べ、割合の並び順は変化とみなさない', () => {
    const entries = entriesOf(
      render([
        registered,
        corrected,
        {
          ...corrected,
          version: 3,
          description: '合成の別の内容',
          allocations: [...corrected.allocations].reverse(),
        },
      ]),
    );
    expect(entries[2]).toContain('<dt>変わった項目</dt><dd>内容</dd>');
  });

  it('操作した人だけが退出済みでも添え書きと説明を出し、番号から本人へ結び付けない', () => {
    const stranger = { participantId: 'synthetic-old', joinOrder: 4 };
    const html = render([registered, { ...corrected, actor: stranger }]);
    expect(html).toContain('<dt>操作した人</dt><dd>参加者4（退出済み）</dd>');
    expect(text(html).split(rejoinNote)).toHaveLength(2);
  });

  it('負担した人が退出済みなら、添え書きと説明を1回だけ出す', () => {
    const old = {
      payer: p2,
      allocations: [{ participant: p2, percentage: 100, burden: 1001 }],
    };
    const html = render([{ ...registered, ...old }]);
    expect(html).toContain('<dt>支払った人</dt><dd>参加者2（退出済み）</dd>');
    expect(text(html).split(rejoinNote)).toHaveLength(2);
  });

  it('記号を含む内容と理由を文字として示し、内容がなければそう示す', () => {
    const html = render([
      { ...registered, description: '<b>x</b>' },
      { ...corrected, description: null, reason: '<i>y</i>' },
    ]);
    expect(html).toContain('<bdi>&lt;b&gt;x&lt;/b&gt;</bdi>');
    expect(html).toContain('<bdi>&lt;i&gt;y&lt;/i&gt;</bdi>');
    expect(html).toContain('<h2 id="expense-heading">内容なし</h2>');
  });

  it('アーカイブ済みのときだけ、その旨を示す', () => {
    const message = 'アーカイブ済みのグループの支出です。';
    expect(render([registered], { lifecycle: 'ARCHIVED' })).toContain(message);
    expect(render([registered])).not.toContain(message);
  });
});
