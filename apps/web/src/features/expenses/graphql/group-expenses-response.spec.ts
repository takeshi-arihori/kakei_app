import { describe, expect, it } from 'vitest';
import {
  parseExpenseGroup,
  parseGroupExpense,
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
  status: 'REGISTERED',
  isCorrected: false,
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
    ['未知の状態', { status: 'constructor' }],
    ['真偽値でない訂正の有無', { isCorrected: 0 }],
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

describe('groupExpenseの応答の検査', () => {
  const content = {
    occurredOn: item.occurredOn,
    amount: item.amount,
    description: item.description,
    payer,
    allocations: item.allocations,
  };
  const registered = {
    ...content,
    version: 1,
    kind: 'REGISTERED',
    at: item.registeredAt,
    actor: null,
    reason: null,
  };
  const corrected = {
    ...content,
    version: 2,
    kind: 'CORRECTED',
    at: '2026-12-03T01:02:03.004Z',
    actor: other,
    reason: '合成の理由',
  };
  const cancelled = {
    ...corrected,
    version: 3,
    kind: 'CANCELLED',
    reason: null,
  };
  const detail = (
    expense: Readonly<Record<string, unknown>>,
    revisions: unknown,
    change: Readonly<Record<string, unknown>> = {},
  ) => ({
    groupExpense: {
      expense: { ...item, ...expense },
      version: Array.isArray(revisions) ? revisions.length : 1,
      viewerCanCorrect: false,
      viewerCanCancel: false,
      revisions,
      ...change,
    },
  });
  const all = [registered, corrected, cancelled];
  const both = { status: 'CANCELLED', isCorrected: true };

  it('現在の内容と履歴を、順序を変えずに契約の項目だけで返す', () => {
    expect(
      parseGroupExpense(
        detail({ ...both, extra: 'x' }, [
          { ...registered, extra: 'x' },
          corrected,
          cancelled,
        ]),
      ),
    ).toEqual({
      expense: { ...item, ...both },
      version: 3,
      viewerCanCorrect: false,
      viewerCanCancel: false,
      revisions: all,
    });
  });

  it.each([
    [true, true],
    // 訂正の上限に達した支出は、取り消せるが訂正できない。
    [false, true],
    [false, false],
  ])(
    '訂正できるか（%s）と取り消せるか（%s）を、APIの値のまま返す',
    (viewerCanCorrect, viewerCanCancel) => {
      const can = { viewerCanCorrect, viewerCanCancel };
      expect(parseGroupExpense(detail({}, [registered], can))).toMatchObject({
        version: 1,
        ...can,
      });
    },
  );

  it.each([
    ['版が最後の履歴と違う', {}, [registered], { version: 2 }],
    ['版の欠落', {}, [registered], { version: undefined }],
    ['真偽値でない可否', {}, [registered], { viewerCanCancel: 'true' }],
    ['訂正の可否の欠落', {}, [registered], { viewerCanCorrect: undefined }],
    [
      '取り消せないのに訂正できる',
      {},
      [registered],
      { viewerCanCorrect: true },
    ],
    ['取消済みなのに取り消せる', both, all, { viewerCanCancel: true }],
  ])('%sなら、操作を出さず全体を拒否する', (_, expense, revisions, change) => {
    expect(
      parseGroupExpense(detail(expense, revisions, change)),
    ).toBeUndefined();
  });

  it.each([
    ['登録だけ', {}, [registered]],
    ['訂正だけ', { isCorrected: true }, [registered, corrected]],
    [
      '訂正のない取消',
      { status: 'CANCELLED' },
      [registered, { ...cancelled, version: 2 }],
    ],
    [
      '上限まで訂正した後の取消',
      both,
      [
        registered,
        ...Array.from({ length: 50 }, (_, n) => ({
          ...corrected,
          version: n + 2,
        })),
        { ...cancelled, version: 52 },
      ],
    ],
  ])('%sの履歴を受け入れる', (_, expense, revisions) => {
    expect(
      parseGroupExpense(detail(expense, revisions))?.revisions,
    ).toHaveLength(revisions.length);
  });

  it.each([
    ['履歴なし', {}, []],
    ['先頭が登録でない', both, [{ ...corrected, version: 1 }]],
    [
      '版の欠番',
      { status: 'CANCELLED' },
      [registered, { ...cancelled, version: 3 }],
    ],
    ['2回の登録', {}, [registered, { ...registered, version: 2 }]],
    [
      '取消の後の版',
      both,
      [
        registered,
        { ...cancelled, version: 2 },
        { ...corrected, version: 3 },
        { ...cancelled, version: 4 },
      ],
    ],
    ['操作者のある登録', {}, [{ ...registered, actor: other }]],
    ['理由のある登録', {}, [{ ...registered, reason: '合成の理由' }]],
    [
      '操作者のない訂正',
      { isCorrected: true },
      [registered, { ...corrected, actor: null }],
    ],
    [
      '空の理由',
      { isCorrected: true },
      [registered, { ...corrected, reason: '' }],
    ],
    [
      '未知の種別',
      { isCorrected: true },
      [registered, { ...corrected, kind: 'constructor' }],
    ],
    [
      '時刻の形式',
      { isCorrected: true },
      [registered, { ...corrected, at: '2026-12-03' }],
    ],
    [
      '合計の合わない版',
      { isCorrected: true },
      [registered, { ...corrected, amount: 1 }],
    ],
    ['状態と履歴の不一致', { isCorrected: true }, all],
    ['訂正の有無と履歴の不一致', {}, [registered, corrected]],
    ['契約外の現在の内容', { amount: 1 }, [registered]],
    [
      '上限を超える版',
      { isCorrected: true },
      [
        registered,
        ...Array.from({ length: 52 }, (_, n) => ({
          ...corrected,
          version: n + 2,
        })),
      ],
    ],
  ])('%sなら、一部だけを返さず全体を拒否する', (_, expense, revisions) => {
    expect(parseGroupExpense(detail(expense, revisions))).toBeUndefined();
  });

  it('詳細の形が違う応答を拒否する', () => {
    for (const data of [null, {}, { groupExpense: null }, detail({}, null)])
      expect(parseGroupExpense(data)).toBeUndefined();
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
