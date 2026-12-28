import { describe, expect, it } from 'vitest';
import {
  initialExpenseValues,
  tokyoDateOf,
  validateExpenseInput,
  type ExpenseFormValues,
} from './expense-input';

const people = (count: number) =>
  Array.from({ length: count }, (_, n) => ({
    participantId: `p${n + 1}`,
    joinOrder: n + 1,
    isMe: n === 1 || count === 1,
    isOwner: n === 0,
  }));
const today = '2026-12-28';
const valid: ExpenseFormValues = {
  amount: '1200',
  occurredOn: today,
  description: '合成の買い物',
  payerParticipantId: 'p1',
  percentages: { p1: '0', p2: '100' },
};
const check = (patch: Partial<ExpenseFormValues> = {}, count = 2) =>
  validateExpenseInput({ ...valid, ...patch }, people(count), today);
const errorsOf = (patch: Partial<ExpenseFormValues>, count?: number) => {
  const result = check(patch, count);
  return result.status === 'ok' ? {} : result.errors;
};
const descriptionOf = (description: string) => {
  const result = check({ description });
  return result.status === 'ok' ? result.content.description : result.errors;
};

describe('支出の入力の検査', () => {
  it('正しい入力を、0%を含む送信内容にする', () => {
    expect(check()).toEqual({
      status: 'ok',
      content: {
        amount: 1200,
        occurredOn: today,
        description: '合成の買い物',
        payerParticipantId: 'p1',
        allocations: [
          { participantId: 'p1', percentage: 0 },
          { participantId: 'p2', percentage: 100 },
        ],
      },
    });
  });

  it.each([
    ['1', 1],
    ['2147483647', 2_147_483_647],
    [' １２００ ', 1200],
  ])('金額「%s」を%d円として受け付ける', (amount, value) => {
    expect(check({ amount })).toMatchObject({ content: { amount: value } });
  });

  it.each(['', '0', '-1', '1.5', '1,200', '1e3', '0x10', '2147483648', '円'])(
    '金額「%s」を拒否する',
    (amount) => {
      expect(errorsOf({ amount })).toEqual({ amount: 'invalid' });
    },
  );

  it.each([
    ['', 'invalid'],
    ['2026-02-29', 'invalid'],
    ['2026/12/01', 'invalid'],
    ['2026-12-29', 'future'],
  ])('発生日「%s」を拒否する', (occurredOn, error) => {
    expect(errorsOf({ occurredOn })).toEqual({ occurredOn: error });
  });

  it('過去のうるう日は受け付ける', () => {
    expect(errorsOf({ occurredOn: '2024-02-29' })).toEqual({});
  });

  it('内容の前後の空白だけを除き、空なら内容なしにする', () => {
    expect(descriptionOf('\u3000\ufeff\t合成 の\u3000品\n ')).toBe(
      '合成 の\u3000品',
    );
    expect(descriptionOf('')).toBeNull();
    expect(descriptionOf(' \u3000\u2028\n')).toBeNull();
  });

  it('内容は空白を除いた後のcode pointで50まで数える', () => {
    const fifty = '😀'.repeat(50);
    expect(descriptionOf(` ${fifty} `)).toBe(fifty);
    expect(descriptionOf(`${fifty}x`)).toEqual({ description: 'too-long' });
  });

  it.each(['a\nb', 'a\u0000b', 'a\u007fb', 'a\u0085b', 'a\u2028b', 'a\u2029b'])(
    '内容の途中の制御文字と区切りを拒否する（%j）',
    (description) => {
      expect(descriptionOf(description)).toEqual({ description: 'forbidden' });
    },
  );

  it('対になっていないサロゲートは拒否し、結合に使うゼロ幅文字は残す', () => {
    expect(descriptionOf('a\ud83d')).toEqual({ description: 'forbidden' });
    expect(descriptionOf('👨\u200d👩')).toBe('👨\u200d👩');
  });

  it.each(['', 'p9'])('支払った人「%s」は参加者でないので拒否する', (id) => {
    expect(errorsOf({ payerParticipantId: id })).toEqual({ payer: 'empty' });
  });

  it.each([
    [{ p1: '100' }, 'incomplete'],
    [{ p1: '100', p2: '' }, 'incomplete'],
    [{ p1: '55', p2: '45' }, 'incomplete'],
    [{ p1: '110', p2: '-10' }, 'incomplete'],
    [{ p1: '50', p2: '40' }, 'total'],
    [{ p1: '60', p2: '50' }, 'total'],
  ])('割合%jを拒否する', (percentages, error) => {
    expect(errorsOf({ percentages: percentages as never })).toEqual({
      allocations: error,
    });
  });

  it('誤りを一度にすべて返す', () => {
    expect(
      errorsOf({ amount: '', occurredOn: '', payerParticipantId: '' }, 3),
    ).toEqual({
      amount: 'invalid',
      occurredOn: 'invalid',
      payer: 'empty',
      allocations: 'incomplete',
    });
  });
});

describe('支出の入力の初期値', () => {
  it.each([
    [1, { p1: '100' }],
    [2, { p1: '50', p2: '50' }],
    [3, { p1: '', p2: '', p3: '' }],
    [4, { p1: '', p2: '', p3: '', p4: '' }],
  ])('%d人の割合は、割り切れるときだけ均等にする', (count, percentages) => {
    expect(initialExpenseValues(people(count), today)).toEqual({
      amount: '',
      occurredOn: today,
      description: '',
      payerParticipantId: count === 1 ? 'p1' : 'p2',
      percentages,
    });
  });

  it('今日はAsia/Tokyoの暦日にする', () => {
    expect(tokyoDateOf(new Date('2026-12-27T14:59:59.999Z'))).toBe(
      '2026-12-27',
    );
    expect(tokyoDateOf(new Date('2026-12-27T15:00:00.000Z'))).toBe(today);
  });
});
