import { describe, expect, it } from 'vitest';

import { ExpenseInvariantViolation } from './expense-invariant-violation.js';
import { GroupExpense } from './group-expense.js';
import type {
  CancelExpenseBeforeSettlement,
  CorrectExpenseBeforeSettlement,
} from './pre-settlement-expense-revision.js';
import { Receipt } from './receipt.js';

const groupId = '00000000-0000-0000-0000-000000000001';

const registered = () =>
  GroupExpense.register({
    id: 'expense',
    groupId,
    sourceOwnerSubject: 'source',
    occurredOn: '2026-10-01',
    amount: 1000,
    description: '夕食',
    payerParticipantId: 'a',
    participants: [
      { participantId: 'a', joinOrder: 1, percentage: 50 },
      { participantId: 'b', joinOrder: 7, percentage: 50 },
      { participantId: 'c', joinOrder: 3, percentage: 0 },
    ],
  });

const source = {
  subject: 'source',
  participantId: 'a',
  joinOrder: 1,
  isCurrentOwner: false,
};
/** 登録より後に参加し、割合の対象にいないOwner。 */
const owner = {
  subject: 'owner',
  participantId: 'z',
  joinOrder: 9,
  isCurrentOwner: true,
};

/** 登録時と同じ内容。変える項目だけを`overrides`で渡す。 */
const correction = (
  overrides: Partial<CorrectExpenseBeforeSettlement> = {},
): CorrectExpenseBeforeSettlement => ({
  expectedVersion: 1,
  actor: source,
  at: new Date('2026-10-02T00:00:00Z'),
  reason: null,
  occurredOn: '2026-10-01',
  amount: 1000,
  description: '夕食',
  payerParticipantId: 'a',
  percentages: [
    { participantId: 'a', percentage: 50 },
    { participantId: 'b', percentage: 50 },
    { participantId: 'c', percentage: 0 },
  ],
  ...overrides,
});
const cancellation = (
  overrides: Partial<CancelExpenseBeforeSettlement> = {},
): CancelExpenseBeforeSettlement => ({
  expectedVersion: 1,
  actor: source,
  at: new Date('2026-10-03T00:00:00Z'),
  reason: null,
  ...overrides,
});

const expectRejected = (operation: () => unknown, code: string) => {
  let error: unknown;
  try {
    operation();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(ExpenseInvariantViolation);
  expect(error).toMatchObject({ code });
};
const expectBothRejected = (
  expense: GroupExpense,
  overrides: Partial<CancelExpenseBeforeSettlement>,
  code: string,
) => {
  expectRejected(
    () =>
      expense.correctBeforeSettlement(
        correction({ amount: 1200, ...overrides }),
      ),
    code,
  );
  expectRejected(
    () => expense.cancelBeforeSettlement(cancellation(overrides)),
    code,
  );
};

/** `count`回訂正した支出。金額は回ごとに変える。 */
const correctedTimes = (count: number) => {
  let expense = registered();
  for (let n = 1; n <= count; n++)
    expense = expense.correctBeforeSettlement(
      correction({ expectedVersion: n, amount: 1000 + n }),
    );
  return expense;
};

/** 却下後の金額訂正。精算前の訂正とは別の既存操作。 */
const afterRejection = (expense: GroupExpense) =>
  expense.correctAmount({
    expectedExpenseVersion: expense.version,
    expectedCaseVersion: 1,
    caseFact: {
      groupId,
      expenseId: 'expense',
      caseId: '00000000-0000-0000-0000-000000000002',
      version: 1,
      lifecycle: 'Rejected',
      allTargetsReleased: false,
    },
    actorSubject: 'source',
    currentOwnerSubject: 'owner',
    amount: 3000,
    reason: '却下への対応',
    correctedAt: new Date('2026-10-05T00:00:00Z'),
  });

/** Receipt由来の4種類の変更を、それぞれ1回だけ反映した支出（版2）。 */
const changedByReceipt = () => {
  const at = new Date('2026-10-02T00:00:00Z');
  const uploader = { actorSubject: 'source' };
  const content = {
    occurredOn: '2026-10-01',
    declaredTotal: 260,
    items: [
      { id: 'i1', name: 'Tea', amount: 100, categoryId: 'food' },
      { id: 'i2', name: 'Cup', amount: 50, categoryId: 'food' },
      { id: 'i3', name: 'Milk', amount: 100, categoryId: 'food' },
    ],
    adjustments: [
      {
        kind: 'Tax' as const,
        amount: 10,
        target: { scope: 'Item' as const, itemId: 'i3' },
      },
    ],
  };
  const bundleExpense = (id: string, amount: number) =>
    GroupExpense.register({
      id,
      groupId,
      sourceOwnerSubject: 'source',
      occurredOn: '2026-10-01',
      amount,
      payerParticipantId: 'a',
      participants: [
        { participantId: 'a', joinOrder: 1, percentage: 50 },
        { participantId: 'b', joinOrder: 7, percentage: 50 },
      ],
    });
  const first = bundleExpense('expense-1', 150);
  const second = bundleExpense('expense-2', 110);
  const receipt = Receipt.createDraft({
    id: 'receipt',
    uploaderSubject: 'source',
    ...content,
  })
    .confirm({ ...uploader, expectedVersion: 1, confirmedAt: at, ...content })
    .registerBundle({
      ...uploader,
      expectedVersion: 2,
      registeredAt: at,
      bundleId: 'bundle-1',
      itemIds: ['i1', 'i2'],
      expense: first,
    })
    .registerBundle({
      ...uploader,
      expectedVersion: 3,
      registeredAt: at,
      bundleId: 'bundle-2',
      itemIds: ['i3'],
      expense: second,
    });
  const fact = (from: Receipt) =>
    from.bundleEditingFacts({
      ...uploader,
      expectedVersion: from.version,
      bundleId: 'bundle-1',
    });
  const moved = receipt.moveBundleItems({
    ...uploader,
    expectedVersion: 4,
    movedAt: at,
    fromBundleId: 'bundle-1',
    toBundleId: 'bundle-2',
    itemIds: ['i2'],
  });
  const correctedBy = (bundleId: string) => ({
    ...uploader,
    expectedVersion: 4,
    currentOwnerSubject: 'owner',
    groupId,
    correctedAt: at,
    reason: '読取りの誤り',
    affectedCaseFacts: [
      { bundleId, expectedCaseVersion: null, caseFact: null },
    ],
  });
  const itemChange = receipt
    .correctItemAmount({
      ...correctedBy('bundle-1'),
      itemId: 'i1',
      amount: 200,
      declaredTotal: 360,
    })
    .changes.at(-1);
  const adjustmentChange = receipt
    .correctAdjustmentAmount({
      ...correctedBy('bundle-2'),
      adjustmentIndex: 0,
      amount: 20,
      declaredTotal: 270,
    })
    .changes.at(-1);
  if (
    itemChange?.action !== 'ItemAmountCorrected' ||
    adjustmentChange?.action !== 'AdjustmentAmountCorrected'
  )
    throw new Error('Receipt correction expected');
  const versions = { expectedExpenseVersion: 1, expectedReceiptVersion: 4 };
  return {
    bundleSplitChanges: first.changeBundleSplit({
      ...uploader,
      ...versions,
      changedAt: at,
      bundleFact: fact(receipt),
      payerParticipantId: 'b',
      percentages: [
        { participantId: 'a', percentage: 50 },
        { participantId: 'b', percentage: 50 },
      ],
    }),
    bundleItemMovements: first.reflectBundleItemMovement({
      ...uploader,
      ...versions,
      changedAt: at,
      beforeBundleFact: fact(receipt),
      afterBundleFact: fact(moved),
    }),
    receiptItemAmountCorrections: first.reflectReceiptItemAmountCorrection({
      ...versions,
      change: itemChange,
    }),
    receiptAdjustmentAmountCorrections:
      second.reflectReceiptAdjustmentAmountCorrection({
        ...versions,
        change: adjustmentChange,
      }),
  };
};

describe('PR-POST-1: 精算前の訂正', () => {
  it('全項目を一度に直し、登録時の参加者のまま負担額を計算し直す', () => {
    const before = registered();
    const after = before.correctBeforeSettlement(
      correction({
        occurredOn: '2026-09-30',
        amount: 1001,
        description: '昼食',
        payerParticipantId: 'c',
        // 並びを変えても、登録時の参加順で保つ。
        percentages: [
          { participantId: 'c', percentage: 0 },
          { participantId: 'b', percentage: 50 },
          { participantId: 'a', percentage: 50 },
        ],
      }),
    );
    const snapshot = after.snapshot();
    expect(snapshot.occurredOn.value).toBe('2026-09-30');
    expect(snapshot.total.amount).toBe(1001);
    expect(snapshot.description?.value).toBe('昼食');
    expect(snapshot.payerParticipantId).toBe('c');
    // 実支払者が0%なので、端数は参加順の早いaへ配る。
    expect(
      snapshot.allocations.map((a) => [
        a.participantId,
        a.joinOrder,
        a.percentage,
        a.burden.amount,
      ]),
    ).toEqual([
      ['a', 1, 50, 501],
      ['c', 3, 0, 0],
      ['b', 7, 50, 500],
    ]);
    expect(after.id.equals(before.id)).toBe(true);
    expect(snapshot.groupId).toBe(groupId);
    expect(snapshot.sourceOwnerSubject).toBe('source');
    expect(after.initialSnapshot).toBe(before.snapshot());
    expect(after.version).toBe(2);
    expect(after.status).toBe('Registered');
  });

  it.each([
    ['金額', { amount: 1200 }],
    ['発生日', { occurredOn: '2026-10-02' }],
    ['内容', { description: '昼食' }],
    ['内容なし', { description: null }],
    ['実支払者', { payerParticipantId: 'b' }],
    [
      '割合',
      {
        percentages: [
          { participantId: 'a', percentage: 50 },
          { participantId: 'b', percentage: 40 },
          { participantId: 'c', percentage: 10 },
        ],
      },
    ],
  ])('%sだけの違いも訂正になる', (_name, change) => {
    const after = registered().correctBeforeSettlement(correction(change));
    expect(after.version).toBe(2);
    expect(after.snapshot()).not.toEqual(registered().snapshot());
  });

  it('現在のOwnerは、割合の対象にいなくても訂正できる', () => {
    const after = registered().correctBeforeSettlement(
      correction({ actor: owner, amount: 1200 }),
    );
    expect(after.snapshot().sourceOwnerSubject).toBe('source');
    expect(after.preSettlementRevisions[0]).toMatchObject({
      actorSubject: 'owner',
      actorParticipantId: 'z',
      actorJoinOrder: 9,
    });
  });

  it('再参加した登録者は、参加者番号が変わっても訂正できる', () => {
    const rejoined = { ...source, participantId: 'a2', joinOrder: 8 };
    const after = registered().correctBeforeSettlement(
      correction({ actor: rejoined, amount: 1200 }),
    );
    expect(after.preSettlementRevisions[0].actorParticipantId).toBe('a2');
    expect(after.snapshot().payerParticipantId).toBe('a');
  });
});

describe('PR-POST-2: 精算前の取消', () => {
  it.each([
    ['登録者', source],
    ['現在のOwner', owner],
  ])('%sが取り消すと、最後の内容を残して取消済みになる', (_name, actor) => {
    const corrected = correctedTimes(1);
    const cancelled = corrected.cancelBeforeSettlement(
      cancellation({ expectedVersion: 2, actor, reason: '二重登録' }),
    );
    expect(cancelled.status).toBe('Cancelled');
    expect(cancelled.version).toBe(3);
    expect(cancelled.snapshot()).toBe(corrected.snapshot());
    expect(cancelled.preSettlementRevisions.at(-1)).toMatchObject({
      kind: 'Cancelled',
      actorSubject: actor.subject,
      reason: '二重登録',
      version: 3,
    });
    expect(corrected.status).toBe('Registered');
  });
});

describe('PR-POST-3: 履歴', () => {
  it('版ごとに操作者・時刻・理由・前後の内容を残し、以前の記録を変えない', () => {
    const first = registered();
    const second = first.correctBeforeSettlement(
      correction({ amount: 1200, reason: '金額の誤り' }),
    );
    const third = second.cancelBeforeSettlement(
      cancellation({ expectedVersion: 2, actor: owner }),
    );
    expect(third.preSettlementRevisions).toEqual([
      {
        kind: 'Corrected',
        actorSubject: 'source',
        actorParticipantId: 'a',
        actorJoinOrder: 1,
        at: '2026-10-02T00:00:00.000Z',
        reason: '金額の誤り',
        previousVersion: 1,
        version: 2,
        before: first.snapshot(),
        after: second.snapshot(),
      },
      {
        kind: 'Cancelled',
        actorSubject: 'owner',
        actorParticipantId: 'z',
        actorJoinOrder: 9,
        at: '2026-10-03T00:00:00.000Z',
        reason: null,
        previousVersion: 2,
        version: 3,
        before: second.snapshot(),
        after: second.snapshot(),
      },
    ]);
    expect(third.preSettlementRevisions[0]).toBe(
      second.preSettlementRevisions[0],
    );
    expect(first.preSettlementRevisions).toEqual([]);
    expect(first.snapshot().total.amount).toBe(1000);
  });

  it('渡した時刻を後から変えても、記録と履歴を書き換えられない', () => {
    const at = new Date('2026-10-02T00:00:00Z');
    const after = registered().correctBeforeSettlement(
      correction({ at, amount: 1200 }),
    );
    at.setUTCFullYear(2000);
    const [record] = after.preSettlementRevisions;
    expect(record.at).toBe('2026-10-02T00:00:00.000Z');
    for (const value of [after, after.preSettlementRevisions, record])
      expect(Object.isFrozen(value)).toBe(true);
  });
});

describe('PR-FAIL-1: 操作できる人', () => {
  it('登録者でもOwnerでもない参加者を拒否する', () => {
    const other = { ...source, subject: 'other', participantId: 'b' };
    expectBothRejected(
      registered(),
      { actor: other },
      'ACTOR_NOT_SOURCE_OWNER_OR_OWNER',
    );
  });

  it('真偽値でないOwnerの事実を、Ownerとして扱わない', () => {
    const actor = {
      ...source,
      subject: 'other',
      isCurrentOwner: 'true' as unknown as boolean,
    };
    expectBothRejected(
      registered(),
      { actor },
      'ACTOR_NOT_SOURCE_OWNER_OR_OWNER',
    );
  });

  it('資格がなければ、版・状態・内容の違反を知らせない', () => {
    const cancelled = registered().cancelBeforeSettlement(cancellation());
    const actor = { ...source, subject: 'other' };
    expectRejected(
      () =>
        cancelled.correctBeforeSettlement(
          correction({ actor, expectedVersion: 9, amount: -1 }),
        ),
      'ACTOR_NOT_SOURCE_OWNER_OR_OWNER',
    );
    expectRejected(
      () =>
        cancelled.cancelBeforeSettlement(
          cancellation({ actor, expectedVersion: 9 }),
        ),
      'ACTOR_NOT_SOURCE_OWNER_OR_OWNER',
    );
  });

  it.each([
    [{ subject: ' ' }, 'IDENTIFIER_EMPTY'],
    [{ participantId: '' }, 'IDENTIFIER_EMPTY'],
    [{ joinOrder: 0 }, 'JOIN_ORDER_INVALID'],
    [{ joinOrder: 1.5 }, 'JOIN_ORDER_INVALID'],
  ])('履歴に残せない操作者の事実%jを拒否する', (change, code) => {
    // 空の識別子が資格の判定で落ちないよう、Ownerとして確かめる。
    expectBothRejected(registered(), { actor: { ...owner, ...change } }, code);
  });
});

describe('PR-FAIL-2: 版・状態・上限', () => {
  it.each([0, 1, 3, 1.5, NaN])(
    '現在の版2と違う期待版%sを拒否する',
    (expectedVersion) => {
      const expense = correctedTimes(1);
      expectBothRejected(
        expense,
        { expectedVersion },
        'EXPENSE_VERSION_CONFLICT',
      );
      expect(expense.version).toBe(2);
    },
  );

  it('版の違いを、取消済みや内容の違反より先に知らせる', () => {
    const cancelled = registered().cancelBeforeSettlement(cancellation());
    expectRejected(
      () => cancelled.correctBeforeSettlement(correction({ amount: -1 })),
      'EXPENSE_VERSION_CONFLICT',
    );
  });

  it('取消済みの支出は、訂正も取消もできない', () => {
    const cancelled = registered().cancelBeforeSettlement(cancellation());
    expectBothRejected(cancelled, { expectedVersion: 2 }, 'EXPENSE_CANCELLED');
    expect(cancelled.version).toBe(2);
  });

  it('取消済みであることを、理由や内容の違反より先に知らせる', () => {
    const cancelled = registered().cancelBeforeSettlement(cancellation());
    expectBothRejected(
      cancelled,
      { expectedVersion: 2, reason: '' },
      'EXPENSE_CANCELLED',
    );
    expectRejected(
      () =>
        cancelled.correctBeforeSettlement(
          correction({ expectedVersion: 2, amount: -1 }),
        ),
      'EXPENSE_CANCELLED',
    );
  });

  it('取消済みの支出は、却下後の金額訂正もできない', () => {
    const cancelled = registered().cancelBeforeSettlement(cancellation());
    expectRejected(() => afterRejection(cancelled), 'EXPENSE_CANCELLED');
  });

  it('50回目の訂正まで成立し、51回目は拒否するが、取消はできる', () => {
    const limit = correctedTimes(50);
    expect(limit.version).toBe(51);
    expectRejected(
      () =>
        limit.correctBeforeSettlement(
          correction({ expectedVersion: 51, amount: -1 }),
        ),
      'CORRECTION_LIMIT_REACHED',
    );
    const cancelled = limit.cancelBeforeSettlement(
      cancellation({ expectedVersion: 51 }),
    );
    expect(cancelled.version).toBe(52);
    expect(cancelled.preSettlementRevisions).toHaveLength(51);
  });
});

describe('PR-FAIL-3: 内容・理由・時刻', () => {
  it.each([
    ['不足', ['a', 'b']],
    ['追加', ['a', 'b', 'c', 'd']],
    ['入替え', ['a', 'b', 'd']],
    ['重複', ['a', 'b', 'b']],
    ['重複による水増し', ['a', 'b', 'c', 'c']],
  ])('割合の対象の%sを拒否する', (_name, ids) => {
    const percentages = ids.map((participantId, n) => ({
      participantId,
      percentage: n < 2 ? 50 : 0,
    }));
    expectRejected(
      () => registered().correctBeforeSettlement(correction({ percentages })),
      'PARTICIPANT_SET_MISMATCH',
    );
  });

  it.each([
    [{ amount: -1 }, 'AMOUNT_INVALID'],
    [{ occurredOn: '2026-02-29' }, 'OCCURRED_ON_INVALID'],
    [{ description: '' }, 'DESCRIPTION_INVALID'],
    [{ payerParticipantId: 'd' }, 'PAYER_NOT_PARTICIPANT'],
    [
      {
        percentages: [
          { participantId: 'a', percentage: 50 },
          { participantId: 'b', percentage: 40 },
          { participantId: 'c', percentage: 0 },
        ],
      },
      'PERCENTAGE_TOTAL_INVALID',
    ],
  ])('登録と同じ条件で%jを拒否する', (change, code) => {
    const expense = registered();
    expectRejected(
      () => expense.correctBeforeSettlement(correction(change)),
      code,
    );
    expect(expense.version).toBe(1);
    expect(expense.preSettlementRevisions).toEqual([]);
  });

  it('何も変わらない訂正を、理由があっても拒否する', () => {
    expectRejected(
      () =>
        registered().correctBeforeSettlement(correction({ reason: '確認' })),
      'CORRECTION_UNCHANGED',
    );
  });

  it('以前の内容へ戻す訂正は、最新の内容と違うので受け付ける', () => {
    const restored = correctedTimes(1).correctBeforeSettlement(
      correction({ expectedVersion: 2 }),
    );
    expect(restored.version).toBe(3);
    expect(restored.snapshot()).toEqual(registered().snapshot());
  });

  it.each(['あ', '😀'.repeat(50)])(
    '1〜50文字の理由を入力のまま保つ: %s',
    (reason) => {
      const cancelled = registered().cancelBeforeSettlement(
        cancellation({ reason }),
      );
      expect(cancelled.preSettlementRevisions[0].reason).toBe(reason);
    },
  );

  it.each(['', ' ', ' 誤り', '誤\n記', '😀'.repeat(51), 1 as never])(
    '「内容」と同じ条件に反する理由%jを拒否する',
    (reason) => {
      expectBothRejected(registered(), { reason }, 'REVISION_REASON_INVALID');
    },
  );

  it('不正な時刻を拒否する', () => {
    expectBothRejected(
      registered(),
      { at: new Date('invalid') },
      'UTC_INSTANT_INVALID',
    );
  });
});

describe('PR-INV-2: 既存の操作との関係', () => {
  it('却下後の金額訂正は、精算前の履歴を落とさない', () => {
    const corrected = correctedTimes(1);
    const next = afterRejection(corrected);
    expect(next.version).toBe(3);
    expect(next.preSettlementRevisions).toBe(corrected.preSettlementRevisions);
    expect(next.snapshot().description?.value).toBe('夕食');
  });

  it('精算による訂正の後は、扱いが未決なので精算前の操作を拒否する', () => {
    expectBothRejected(
      afterRejection(registered()),
      { expectedVersion: 2 },
      'EXPENSE_NOT_CORRECTABLE',
    );
  });

  it.each([
    'bundleSplitChanges',
    'bundleItemMovements',
    'receiptItemAmountCorrections',
    'receiptAdjustmentAmountCorrections',
  ] as const)(
    'Receipt由来の変更の履歴%sがある支出は、精算前の操作と精算の対象にすることを拒否する',
    (history) => {
      const expense = changedByReceipt()[history];
      expect(expense[history]).toHaveLength(1);
      expectBothRejected(
        expense,
        { expectedVersion: 2 },
        'EXPENSE_NOT_CORRECTABLE',
      );
      const settlement = {
        expectedVersion: 2,
        caseId: '00000000-0000-0000-0000-000000000002',
        at: new Date('2026-10-03T00:00:00Z'),
      };
      expect(expense.canBeSettled).toBe(false);
      for (const operation of [
        () => expense.startSettlement(settlement),
        () => expense.settleAtOnce(settlement),
      ])
        expectRejected(operation, 'EXPENSE_NOT_SETTLEABLE');
    },
  );

  it.each([
    ['訂正済み', () => correctedTimes(1)],
    ['取消済み', () => registered().cancelBeforeSettlement(cancellation())],
  ])('%sの手入力支出へ、Receipt由来の変更を反映しない', (_name, create) => {
    const expense = create();
    // 履歴の有無を最初に見るので、Receipt側の事実は渡さない。
    const operations = [
      () => expense.changeBundleSplit({} as never),
      () => expense.reflectBundleItemMovement({} as never),
      () =>
        expense.reflectReceiptItemAmountCorrection({
          change: { action: 'ItemAmountCorrected' },
        } as never),
      () =>
        expense.reflectReceiptAdjustmentAmountCorrection({
          change: { action: 'AdjustmentAmountCorrected' },
        } as never),
    ];
    for (const operation of operations)
      expectRejected(operation, 'EXPENSE_NOT_CORRECTABLE');
  });
});

describe('preSettlementOptionsFor: できる操作の判定', () => {
  const options = (expense: GroupExpense, actor: typeof source) =>
    expense.preSettlementOptionsFor(actor);
  const both = { canCorrect: true, canCancel: true };
  const neither = { canCorrect: false, canCancel: false };

  it('登録者と現在のOwnerだけに、訂正と取消を許す', () => {
    const expense = registered();
    const participant = { ...source, subject: 'other' };

    expect(options(expense, source)).toEqual(both);
    expect(options(expense, owner)).toEqual(both);
    expect(options(expense, participant)).toEqual(neither);
  });

  it('訂正は50回で止まり、取消は残る', () => {
    expect(options(correctedTimes(49), source)).toEqual(both);
    expect(options(correctedTimes(50), source)).toEqual({
      canCorrect: false,
      canCancel: true,
    });
  });

  it.each([
    ['取消済み', () => registered().cancelBeforeSettlement(cancellation())],
    ['精算による訂正がある', () => afterRejection(registered())],
  ])('%s支出は、Ownerにも許さない', (_, create) => {
    expect(options(create(), owner)).toEqual(neither);
  });
});
