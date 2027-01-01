import { describe, expect, it } from 'vitest';
import {
  burdensAtRisk,
  correctionValues,
  validateCorrection,
  type CorrectionFormValues,
} from './correction-input';

const today = '2027-01-01';
const me = { participantId: 'p1', joinOrder: 1 };
const left = { participantId: 'p2', joinOrder: 2 };
const active = [{ ...me, isMe: true, isOwner: true }];
const expense = {
  occurredOn: '2026-12-01',
  amount: 1000,
  description: '合成の買い物',
  payer: me,
  allocations: [
    { participant: me, percentage: 70, burden: 700 },
    { participant: left, percentage: 30, burden: 300 },
  ],
};
const values = correctionValues(expense);
const check = (patch: Partial<CorrectionFormValues>) =>
  validateCorrection({ ...values, ...patch }, expense, today);

describe('訂正の入力', () => {
  it('いまの内容を入力欄の値にし、理由は空から始める', () => {
    expect(values).toEqual({
      amount: '1000',
      occurredOn: '2026-12-01',
      description: '合成の買い物',
      payerParticipantId: 'p1',
      percentages: { p1: '70', p2: '30' },
      reason: '',
    });
    expect(
      correctionValues({ ...expense, description: null }).description,
    ).toBe('');
  });

  it('1項目だけ変えても、変えない項目と退出した人の割合を含む全項目を送る', () => {
    expect(check({ amount: '１２００', reason: '　合成の理由 ' })).toEqual({
      status: 'ok',
      content: {
        amount: 1200,
        occurredOn: '2026-12-01',
        description: '合成の買い物',
        payerParticipantId: 'p1',
        allocations: [
          { participantId: 'p1', percentage: 70 },
          { participantId: 'p2', percentage: 30 },
        ],
      },
      reason: '合成の理由',
    });
  });

  it.each([
    ['発生日', { occurredOn: '2026-12-02' }],
    ['内容', { description: '' }],
    ['支払った人', { payerParticipantId: 'p2' }],
    ['割合', { percentages: { p1: '100', p2: '0' } }],
  ])('%sだけの変更も送れ、理由がなければnullにする', (_, patch) => {
    expect(check(patch)).toMatchObject({ status: 'ok', reason: null });
  });

  it.each([
    ['何も変えない', {}],
    ['理由だけ', { reason: '合成の理由' }],
    [
      '読むと同じ値になる入力',
      { amount: ' １０００', description: ' 合成の買い物　' },
    ],
  ])('%sなら、変更なしとする', (_, patch) => {
    expect(check(patch)).toEqual({ status: 'unchanged' });
  });

  it('登録と同じ条件の誤りと、理由の誤りをまとめて返す。変更がなくても理由の誤りを示す', () => {
    expect(
      check({
        amount: '0',
        occurredOn: '2027-01-02',
        description: 'x'.repeat(51),
        payerParticipantId: 'p9',
        percentages: { p1: '70', p2: '40' },
        reason: 'x'.repeat(51),
      }),
    ).toEqual({
      status: 'invalid',
      errors: {
        amount: 'invalid',
        occurredOn: 'future',
        description: 'too-long',
        payer: 'empty',
        allocations: 'total',
        reason: 'too-long',
      },
    });
    expect(check({ reason: '合成\u0000' })).toEqual({
      status: 'invalid',
      errors: { reason: 'forbidden' },
    });
  });
});

describe('負担額が変わりうる、退出した人', () => {
  const risk = (
    patch: Partial<CorrectionFormValues>,
    allocations = expense.allocations,
  ) =>
    burdensAtRisk({ ...values, ...patch }, { ...expense, allocations }, active);

  it.each([
    ['金額', { amount: '1001' }],
    ['読み取れない途中の金額', { amount: '' }],
    // 端数の割当ては支払った人で変わる。
    ['支払った人', { payerParticipantId: 'p2' }],
    ['割合', { percentages: { p1: '60', p2: '40' } }],
    ['本人を0%にする割合', { percentages: { p1: '100', p2: '0' } }],
    ['選び直している途中の割合', { percentages: { p1: '70', p2: '' } }],
  ])('%sを変えたら、退出した人といまの負担額を返す', (_, patch) => {
    expect(risk(patch)).toEqual([expense.allocations[1]]);
  });

  it.each([
    ['変更なし', {}],
    ['同じ金額の書き方の違い', { amount: '１０００ ' }],
    ['負担額に関係しない変更', { occurredOn: '2026-12-02', description: '' }],
    ['理由', { reason: '合成の理由' }],
  ])('%sでは返さない', (_, patch) => {
    expect(risk(patch)).toEqual([]);
  });

  it('前後とも0%の人は必ず0円なので返さず、0%から変えれば返す', () => {
    const zero = [
      { participant: me, percentage: 100, burden: 1000 },
      { participant: left, percentage: 0, burden: 0 },
    ];
    const percentages = { p1: '100', p2: '0' };
    expect(risk({ amount: '2000', percentages }, zero)).toEqual([]);
    expect(risk({ percentages: { p1: '90', p2: '10' } }, zero)).toEqual([
      zero[1],
    ]);
  });

  it('いま参加している人は返さない', () => {
    expect(
      burdensAtRisk({ ...values, amount: '2000' }, expense, [
        ...active,
        { ...left, isMe: false, isOwner: false },
      ]),
    ).toEqual([]);
  });
});
