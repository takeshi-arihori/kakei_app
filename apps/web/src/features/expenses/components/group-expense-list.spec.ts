import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GroupExpenseListView } from './group-expense-list';

type Props = ComponentProps<typeof GroupExpenseListView>;
const groupId = '11111111-1111-4111-8111-111111111111';
const id = (n: number) =>
  `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const p1 = { participantId: 'synthetic-p1', joinOrder: 1 };
const p2 = { participantId: 'synthetic-p2', joinOrder: 2 };
const p4 = { participantId: 'synthetic-p4', joinOrder: 4 };
const item: Props['list']['items'][number] = {
  expenseId: id(1),
  occurredOn: '2026-12-01',
  registeredAt: '2026-12-01T15:30:00.000Z',
  amount: 1234567,
  description: '合成の買い物',
  payer: p1,
  allocations: [
    { participant: p1, percentage: 60, burden: 740741 },
    { participant: p4, percentage: 40, burden: 493826 },
  ],
  status: 'REGISTERED',
  isCorrected: false,
};
const group: Props['group'] = {
  lifecycle: 'ACTIVE',
  activeParticipants: [
    { ...p1, isMe: false, isOwner: true },
    { ...p4, isMe: true, isOwner: false },
  ],
};
const render = (props: Partial<Props> = {}) =>
  renderToStaticMarkup(
    createElement(GroupExpenseListView, {
      groupId,
      after: undefined,
      list: { items: [item], hasMore: false },
      group,
      ...props,
    }),
  );
const text = (html: string) => html.replace(/<[^>]*>/g, '');
const rejoinNote = '退出して再参加した人には、新しい番号が付きます。';

describe('支出一覧の表示', () => {
  it('内容・金額・発生日・支払った人・登録日時・内訳を、APIの値のまま示す', () => {
    const html = render();
    expect(html).toContain('<bdi>合成の買い物</bdi></a></h3>');
    expect(html).toContain('<dt>金額</dt><dd>1,234,567円</dd>');
    expect(html).toContain(
      '<dt>発生日</dt><dd><time dateTime="2026-12-01">2026/12/01</time></dd>',
    );
    expect(html).toContain('<dt>支払った人</dt><dd>参加者1（オーナー）</dd>');
    expect(html).toContain(
      '<time dateTime="2026-12-01T15:30:00.000Z">2026/12/02 00:30</time>',
    );
    expect(html).toMatch(/参加者1（オーナー）.*60%.*740,741円/);
    expect(html).toMatch(/参加者4（あなた）.*40%.*493,826円/);
    expect(text(html)).not.toContain('退出済み');
    expect(text(html)).not.toContain(rejoinNote);
    expect(text(html)).not.toContain('synthetic-');
    expect(text(html)).not.toContain(id(1));
  });

  it('自分がオーナーなら両方を添える', () => {
    expect(
      render({
        group: {
          ...group,
          activeParticipants: [{ ...p1, isMe: true, isOwner: true }],
        },
        list: {
          items: [
            {
              ...item,
              allocations: [
                { participant: p1, percentage: 100, burden: item.amount },
              ],
            },
          ],
          hasMore: false,
        },
      }),
    ).toContain('<dd>参加者1（あなた・オーナー）</dd>');
  });

  it('いま参加していない番号に退出済みを添え、番号が変わることを1回だけ説明する', () => {
    // 参加者2だった本人が、参加者4として再参加している。
    const old = {
      ...item,
      payer: p2,
      allocations: [{ participant: p2, percentage: 100, burden: item.amount }],
    };
    const html = render({
      list: { items: [old, { ...old, expenseId: id(2) }], hasMore: false },
    });
    expect(html).toContain('<dt>支払った人</dt><dd>参加者2（退出済み）</dd>');
    expect(text(html)).not.toContain('あなた');
    expect(text(html).split(rejoinNote)).toHaveLength(2);
  });

  it('負担した人の1人だけが退出済みでも、その人だけに添えて説明を出す', () => {
    const html = render({
      list: {
        items: [
          {
            ...item,
            allocations: [
              { participant: p1, percentage: 60, burden: 740741 },
              { participant: p2, percentage: 40, burden: 493826 },
            ],
          },
        ],
        hasMore: false,
      },
    });
    expect(html).toContain('<dt>支払った人</dt><dd>参加者1（オーナー）</dd>');
    expect(html).toContain('<span>参加者1（オーナー）</span>');
    expect(html).toContain('<span>参加者2（退出済み）</span>');
    expect(text(html).split('（退出済み）')).toHaveLength(2);
    expect(text(html).split(rejoinNote)).toHaveLength(2);
  });

  it('番号が同じでも、IDが違う参加者とは結び付けない', () => {
    const stranger = { participantId: 'synthetic-old', joinOrder: 4 };
    const html = render({
      list: {
        items: [
          {
            ...item,
            payer: stranger,
            allocations: [
              { participant: stranger, percentage: 100, burden: item.amount },
            ],
          },
        ],
        hasMore: false,
      },
    });
    expect(html).toContain('<dd>参加者4（退出済み）</dd>');
  });

  it('内容がない支出と、記号を含む内容を文字として示す', () => {
    expect(
      render({
        list: { items: [{ ...item, description: null }], hasMore: false },
      }),
    ).toContain('>内容なし</a></h3>');
    expect(
      render({
        list: { items: [{ ...item, description: '<b>x</b>' }], hasMore: false },
      }),
    ).toContain('<bdi>&lt;b&gt;x&lt;/b&gt;</bdi>');
  });

  it('見出しから、いまのページの位置を持って支出の詳細へ移れる', () => {
    const path = `/groups/${groupId}/expenses/${id(1)}`;
    expect(render()).toContain(`<h3><a href="${path}">`);
    expect(render({ after: id(9) })).toContain(
      `<h3><a href="${path}?after=${id(9)}">`,
    );
  });

  it.each([
    ['REGISTERED', false, []],
    ['REGISTERED', true, ['訂正あり']],
    ['CANCELLED', false, ['取消済み']],
    ['CANCELLED', true, ['取消済み', '訂正あり']],
  ] as const)(
    '状態が%s、訂正の有無が%sの支出に、%jを文字で添える',
    (status, isCorrected, marks) => {
      const html = render({
        list: { items: [{ ...item, status, isCorrected }], hasMore: false },
      });
      expect(
        ['取消済み', '訂正あり'].filter((mark) => text(html).includes(mark)),
      ).toEqual(marks);
      expect(html).toMatch(/参加者1（オーナー）.*60%.*740,741円/);
    },
  );

  it('続きがあれば、最後の支出の次へ進むLinkだけを出す', () => {
    const html = render({
      list: { items: [item, { ...item, expenseId: id(2) }], hasMore: true },
    });
    expect(html).toContain(
      `href="/groups/${groupId}/expenses?after=${id(2)}">次の20件</a>`,
    );
    expect(html).not.toContain('先頭へ戻る');
  });

  it('続きのページでは先頭へ戻れ、最後なら次を出さない', () => {
    const html = render({ after: id(9) });
    expect(html).toContain(`href="/groups/${groupId}/expenses">先頭へ戻る</a>`);
    expect(html).not.toContain('次の20件');
  });

  it('支出がないGroupと、続きがない位置を区別する', () => {
    const list = { items: [], hasMore: false };
    const empty = render({ list });
    expect(empty).toContain('まだ支出はありません。');
    expect(empty).not.toContain('<ol');
    expect(empty).not.toContain('<a ');
    const end = render({ list, after: id(9) });
    expect(end).toContain('これより前の支出はありません。');
    expect(end).toContain('先頭へ戻る');
  });

  it('アーカイブ済みのときだけ、その旨を示す', () => {
    const message = 'アーカイブ済みのグループの支出です。';
    expect(render({ group: { ...group, lifecycle: 'ARCHIVED' } })).toContain(
      message,
    );
    expect(render()).not.toContain(message);
  });
});
