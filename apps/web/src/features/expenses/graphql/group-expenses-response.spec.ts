import { describe, expect, it } from 'vitest';
import {
  parseExpenseGroup,
  parseGroupExpenses,
} from './group-expenses-response';

const id = (n: number) =>
  `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const payer = { participantId: 'synthetic-p1', joinOrder: 1 };
const other = { participantId: 'synthetic-p3', joinOrder: 3 };
const item = {
  expenseId: id(1),
  occurredOn: '2026-12-01',
  registeredAt: '2026-12-02T01:02:03.004Z',
  amount: 1001,
  description: '合成の買い物',
  payer,
  allocations: [
    { participant: payer, percentage: 50, burden: 501 },
    { participant: other, percentage: 50, burden: 500 },
  ],
};
const list = (items: unknown, hasMore: unknown = false) => ({
  groupExpenses: { items, hasMore },
});

describe('groupExpensesの応答の検査', () => {
  it('契約どおりの一覧を、順序を変えずに契約の項目だけで返す', () => {
    const second = { ...item, expenseId: id(2), description: null };
    expect(
      parseGroupExpenses(list([{ ...item, extra: 'x' }, second], true)),
    ).toEqual({ items: [item, second], hasMore: true });
    expect(parseGroupExpenses(list([]))).toEqual({ items: [], hasMore: false });
  });

  it('20件、金額の上限、0%の参加者を受け入れる', () => {
    const amount = 2_147_483_647;
    const largest = {
      ...item,
      amount,
      allocations: [
        { participant: payer, percentage: 100, burden: amount },
        { participant: other, percentage: 0, burden: 0 },
      ],
    };
    const items = Array.from({ length: 20 }, () => largest);
    expect(parseGroupExpenses(list(items))?.items).toHaveLength(20);
    expect(parseGroupExpenses(list([...items, largest]))).toBeUndefined();
  });

  it.each([
    ['支出IDの形式', { expenseId: 'synthetic' }],
    ['実在しない発生日', { occurredOn: '2026-02-30' }],
    ['日付でない発生日', { occurredOn: '2026-12-01T00:00:00.000Z' }],
    ['登録時刻の形式', { registeredAt: '2026-12-02' }],
    ['小数の金額', { amount: 1000.5 }],
    ['負の金額', { amount: -1 }],
    ['Intを超える金額', { amount: 2_147_483_648 }],
    ['空の内容', { description: '' }],
    ['内容の欠落', { description: undefined }],
    ['対象にいない支払った人', { payer: { ...payer, participantId: 'x' } }],
    ['支払った人の番号の不一致', { payer: { ...payer, joinOrder: 2 } }],
    ['対象なし', { allocations: [] }],
    [
      '割合の合計が100でない',
      { allocations: [{ participant: payer, percentage: 90, burden: 1001 }] },
    ],
    [
      '負担額の合計が金額と違う',
      { allocations: [{ participant: payer, percentage: 100, burden: 1000 }] },
    ],
    [
      '参加者の重複',
      { allocations: [item.allocations[0], item.allocations[0]] },
    ],
    [
      '参加者の番号の形式',
      {
        payer: { ...payer, joinOrder: 0 },
        allocations: [
          {
            participant: { ...payer, joinOrder: 0 },
            percentage: 100,
            burden: 1001,
          },
        ],
      },
    ],
  ])('%sが1件でもあれば、一部だけを返さず全体を拒否する', (_, broken) => {
    expect(
      parseGroupExpenses(list([item, { ...item, ...broken }])),
    ).toBeUndefined();
  });

  it('一覧の形が違う応答と、続きを読む位置がない続きを拒否する', () => {
    for (const data of [
      null,
      {},
      { groupExpenses: null },
      list({}),
      list([null]),
      list([item], 'true'),
      list([], true),
    ])
      expect(parseGroupExpenses(data)).toBeUndefined();
  });
});

describe('支出の画面で使うGroupの応答の検査', () => {
  const me = { ...payer, isMe: true, isOwner: true };
  const member = { ...other, isMe: false, isOwner: false };
  const group = (activeParticipants: unknown, lifecycle = 'ACTIVE') => ({
    group: { lifecycle, activeParticipants },
  });

  it('状態とActive参加者だけを返す', () => {
    expect(parseExpenseGroup(group([me, member], 'ARCHIVED'))).toEqual({
      lifecycle: 'ARCHIVED',
      activeParticipants: [me, member],
    });
  });

  it.each([
    ['未知の状態', group([me], 'UNKNOWN')],
    ['参加者なし', group([])],
    ['自分がいない', group([{ ...me, isMe: false }])],
    ['自分が2人', group([me, { ...member, isMe: true }])],
    ['オーナーがいない', group([{ ...me, isOwner: false }])],
    ['オーナーが2人', group([me, { ...member, isOwner: true }])],
    ['真偽値でない印', group([me, { ...member, isMe: 0 }])],
    ['参加者の重複', group([me, { ...member, participantId: 'synthetic-p1' }])],
    ['Groupなし', { group: null }],
  ])('%sなら拒否する', (_, data) => {
    expect(parseExpenseGroup(data)).toBeUndefined();
  });
});
