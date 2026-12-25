import { describe, expect, it } from 'vitest';

import type { CorrectExpenseAmount } from './expense-amount-correction.js';
import { ExpenseInvariantViolation } from './expense-invariant-violation.js';
import {
  GroupExpense,
  type RegisterGroupExpenseInput,
} from './group-expense.js';

const groupId = '00000000-0000-0000-0000-000000000001';

const input = (
  overrides: Partial<RegisterGroupExpenseInput> = {},
): RegisterGroupExpenseInput => ({
  id: 'expense-example',
  groupId,
  sourceOwnerSubject: 'actor-original',
  occurredOn: '2026-10-01',
  amount: 1000,
  payerParticipantId: 'p1',
  participants: [
    { participantId: 'p1', joinOrder: 1, percentage: 50 },
    { participantId: 'p2', joinOrder: 2, percentage: 50 },
  ],
  ...overrides,
});

const registeredDescription = (description: string) =>
  GroupExpense.register(input({ description })).snapshot().description?.value;

const rejection = (description: string): unknown => {
  try {
    GroupExpense.register(input({ description }));
  } catch (error) {
    return error;
  }
  return undefined;
};

const expectRejected = (description: string) => {
  const error = rejection(description);
  expect(error).toBeInstanceOf(ExpenseInvariantViolation);
  expect(error).toMatchObject({ code: 'DESCRIPTION_INVALID' });
};

const hex = (codePoint: number) =>
  `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
const characters = (codePoints: readonly number[]) =>
  codePoints.map((codePoint) => ({
    name: hex(codePoint),
    character: String.fromCodePoint(codePoint),
  }));

const amountCorrection: CorrectExpenseAmount = {
  expectedExpenseVersion: 1,
  expectedCaseVersion: 1,
  caseFact: {
    groupId,
    expenseId: 'expense-example',
    caseId: '00000000-0000-4000-8000-000000000002',
    version: 1,
    lifecycle: 'Rejected',
    allTargetsReleased: false,
  },
  actorSubject: 'actor-original',
  currentOwnerSubject: 'actor-original',
  amount: 1201,
  reason: '金額の誤り',
  correctedAt: new Date('2026-10-02T00:00:00.000Z'),
};

// ED-POST-1: 内容は任意で、ないことを空文字と区別する。
describe('支出の内容の有無', () => {
  it('内容を指定しなければ内容なしとして登録する', () => {
    expect(GroupExpense.register(input()).snapshot().description).toBeNull();
  });

  it('nullも内容なしとして登録する', () => {
    expect(
      GroupExpense.register(input({ description: null })).snapshot()
        .description,
    ).toBeNull();
  });

  it('指定した内容を登録事実として返す', () => {
    expect(registeredDescription('夕食の材料')).toBe('夕食の材料');
  });
});

// ED-PRE-1: 長さはUTF-16の単位でも見た目の文字でもなく、code pointで数える。
describe('支出の内容の長さ', () => {
  it.each([
    { name: '1文字', description: 'あ' },
    { name: '50文字', description: 'あ'.repeat(50) },
    { name: 'BMP外の50文字', description: '🍙'.repeat(50) },
  ])('$nameを受け付ける', ({ description }) => {
    expect(registeredDescription(description)).toBe(description);
  });

  it.each([
    { name: '空文字', description: '' },
    { name: '51文字', description: 'あ'.repeat(51) },
    { name: 'BMP外の51文字', description: '🍙'.repeat(51) },
    // 1組は5 code pointなので、11組は見た目では11文字でも55文字になる。
    { name: '結合絵文字11組', description: '👨‍👩‍👧'.repeat(11) },
  ])('$nameを拒否する', ({ description }) => {
    expectRejected(description);
  });
});

// ED-PRE-2: 空白を黙って削らず、前後にあれば拒否する。
describe('支出の内容の空白', () => {
  it.each(characters([0x20, 0xa0, 0x3000]))(
    '$nameが前後にある値とそれだけの値を拒否し、途中は受け付ける',
    ({ character }) => {
      expectRejected(`${character}夕食`);
      expectRejected(`夕食${character}`);
      expectRejected(character);
      expect(registeredDescription(`夕食${character}材料`)).toBe(
        `夕食${character}材料`,
      );
    },
  );
});

// ED-PRE-3: 前後ではなく途中に置き、空白の検査に頼らず文字の検査で拒否することを確かめる。
describe('支出の内容に使えない文字', () => {
  it.each(
    characters([
      0x00, 0x09, 0x0a, 0x0d, 0x1f, 0x7f, 0x80, 0x85, 0x9f, 0x2028, 0x2029,
    ]),
  )('$nameを含む値を拒否する', ({ character }) => {
    expectRejected(`夕食${character}材料`);
  });

  it.each([
    { name: '上位だけ', description: '夕食\ud83c材料' },
    { name: '下位だけ', description: '夕食\udf59材料' },
  ])('対になっていないサロゲート（$name）を拒否する', ({ description }) => {
    expectRejected(description);
  });

  it.each(characters([0x20, 0x7e, 0xa0, 0x2027, 0x202a, 0x200d]))(
    '拒否する範囲の外にある$nameは受け付ける',
    ({ character }) => {
      expect(registeredDescription(`夕食${character}材料`)).toBe(
        `夕食${character}材料`,
      );
    },
  );

  it('ゼロ幅文字で結合した絵文字を受け付ける', () => {
    expect(registeredDescription('👨‍👩‍👧')).toBe('👨‍👩‍👧');
  });
});

// ED-INV-1 / ED-INV-2: 入力のまま保持し、後の操作や外からの書換えで変えない。
describe('支出の内容の固定', () => {
  it.each([
    { name: '結合文字の濁点', description: 'か\u3099' },
    { name: '合成済みの濁点', description: '\u304c' },
    { name: '半角カナ', description: 'ｶﾞｽ' },
  ])('$nameを正規化しない', ({ description }) => {
    expect(registeredDescription(description)).toBe(description);
  });

  it('金額訂正の後も、現在・初回・訂正前後の内容を保つ', () => {
    const corrected = GroupExpense.register(
      input({ description: '夕食の材料' }),
    ).correctAmount(amountCorrection);

    expect(corrected.snapshot().total.amount).toBe(1201);
    expect(
      [
        corrected.snapshot(),
        corrected.initialSnapshot,
        corrected.corrections[0].before,
        corrected.corrections[0].after,
      ].map((snapshot) => snapshot.description?.value),
    ).toEqual(['夕食の材料', '夕食の材料', '夕食の材料', '夕食の材料']);
  });

  it('Snapshotの内容は外から書き換えられない', () => {
    const snapshot = GroupExpense.register(
      input({ description: '夕食の材料' }),
    ).snapshot();

    expect(Reflect.set(snapshot, 'description', null)).toBe(false);
    expect(Reflect.set(snapshot.description!, 'value', '変更後')).toBe(false);
    expect(snapshot.description?.value).toBe('夕食の材料');
  });
});

// ED-FAIL-1: 内容は家計の情報なので、拒否の説明へ値を出さない。
it('拒否のmessageに入力した内容を含めない', () => {
  const error = rejection('秘密の買い物\n');
  expect(error).toBeInstanceOf(ExpenseInvariantViolation);
  expect((error as ExpenseInvariantViolation).message).not.toContain(
    '秘密の買い物',
  );
});
