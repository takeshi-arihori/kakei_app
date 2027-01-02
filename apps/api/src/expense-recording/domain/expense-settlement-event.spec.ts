import { describe, expect, it } from 'vitest';

import { ExpenseInvariantViolation } from './expense-invariant-violation.js';
import { GroupExpense } from './group-expense.js';

const groupId = '00000000-0000-0000-0000-000000000001';
const caseA = '00000000-0000-0000-0000-00000000000a';
const caseB = '00000000-0000-0000-0000-00000000000b';
const startedAt = new Date('2026-10-02T00:00:00Z');
const resolvedAt = new Date('2026-10-03T00:00:00Z');

const source = {
  subject: 'source',
  participantId: 'a',
  joinOrder: 1,
  isCurrentOwner: false,
};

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
      { participantId: 'b', joinOrder: 2, percentage: 50 },
    ],
  });

/** 期待する版は、指定がなければ現在の版にする。 */
const start = (
  expense: GroupExpense,
  { caseId = caseA, expectedVersion = expense.version, at = startedAt } = {},
) => expense.startSettlement({ caseId, expectedVersion, at });
const settleAtOnce = (
  expense: GroupExpense,
  { caseId = caseA, expectedVersion = expense.version, at = startedAt } = {},
) => expense.settleAtOnce({ caseId, expectedVersion, at });
const release = (expense: GroupExpense, caseId = caseA) =>
  expense.releaseFromSettlement({ caseId, at: resolvedAt });
const complete = (expense: GroupExpense, caseId = caseA) =>
  expense.completeSettlement({ caseId, at: resolvedAt });

const correct = (expense: GroupExpense, amount = 1200) =>
  expense.correctBeforeSettlement({
    expectedVersion: expense.version,
    actor: source,
    at: resolvedAt,
    reason: null,
    occurredOn: '2026-10-01',
    amount,
    description: '昼食',
    payerParticipantId: 'b',
    percentages: [
      { participantId: 'a', percentage: 30 },
      { participantId: 'b', percentage: 70 },
    ],
  });
const cancel = (expense: GroupExpense) =>
  expense.cancelBeforeSettlement({
    expectedVersion: expense.version,
    actor: source,
    at: resolvedAt,
    reason: null,
  });

/** 却下後の金額訂正。既存の操作で、履歴は`corrections`に残る。 */
const correctAfterRejection = (expense: GroupExpense) =>
  expense.correctAmount({
    expectedExpenseVersion: expense.version,
    expectedCaseVersion: 1,
    caseFact: {
      groupId,
      expenseId: 'expense',
      caseId: caseA,
      version: 1,
      lifecycle: 'Rejected',
      allTargetsReleased: false,
    },
    actorSubject: 'source',
    currentOwnerSubject: 'owner',
    amount: 3000,
    reason: '却下への対応',
    correctedAt: resolvedAt,
  });

const startedTimes = (count: number) => {
  let expense = registered();
  for (let n = 1; n <= count; n++) expense = release(start(expense));
  return expense;
};

/** 拒否のCodeと、元の支出が変わらないことを確かめる。 */
const expectRejected = (
  expense: GroupExpense,
  operation: (expense: GroupExpense) => unknown,
  code: string,
) => {
  const { version, settlementEvents, preSettlementRevisions } = expense;
  let error: unknown;
  try {
    operation(expense);
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(ExpenseInvariantViolation);
  expect((error as ExpenseInvariantViolation).code).toBe(code);
  expect((error as Error).message).not.toContain(caseA);
  expect(expense.version).toBe(version);
  expect(expense.settlementEvents).toBe(settlementEvents);
  expect(expense.preSettlementRevisions).toBe(preSettlementRevisions);
};

const starts = [
  ['対象にする', start],
  ['申請と同時に終える', settleAtOnce],
] as const;
const resolutions = [
  ['外す', release],
  ['終える', complete],
] as const;

describe('ST-POST-1・2・3: 精算の状態', () => {
  it('登録した支出は未精算で、精算の出来事を持たない', () => {
    const expense = registered();
    expect(expense.settlement).toEqual({ status: 'Unsettled' });
    expect(expense.settlementEvents).toEqual([]);
    expect(expense.canBeSettled).toBe(true);
  });

  it('対象にすると、どの精算かを持つ精算中になる', () => {
    const expense = start(registered());
    expect(expense.settlement).toEqual({
      status: 'InSettlement',
      caseId: caseA,
    });
    expect(expense.status).toBe('Registered');
    expect(expense.canBeSettled).toBe(false);
  });

  it('外すと未精算へ戻り、別の精算の対象にできる', () => {
    const released = release(start(registered()));
    expect(released.settlement).toEqual({ status: 'Unsettled' });
    expect(released.canBeSettled).toBe(true);
    expect(start(released, { caseId: caseB }).settlement).toEqual({
      status: 'InSettlement',
      caseId: caseB,
    });
  });

  it.each([
    ['精算中から終えると', () => complete(start(registered())), 3],
    ['申請と同時に終えると', () => settleAtOnce(registered()), 2],
  ])('%s、どの精算かを持つ精算済みになる', (_name, build, version) => {
    const expense = build();
    expect(expense.settlement).toEqual({ status: 'Settled', caseId: caseA });
    expect(expense.canBeSettled).toBe(false);
    expect(expense.version).toBe(version);
  });
});

describe('ST-POST-4: 出来事の履歴', () => {
  it('訂正と版の番号を共有し、版・種別・時刻・Case IDだけを残す', () => {
    const corrected = correct(registered());
    const released = release(start(corrected));
    const again = correct(released, 1300);
    const settled = complete(start(again, { caseId: caseB }), caseB);

    expect(settled.version).toBe(7);
    expect(settled.settlementEvents).toEqual([
      {
        kind: 'Started',
        version: 3,
        at: '2026-10-02T00:00:00.000Z',
        caseId: caseA,
      },
      {
        kind: 'Released',
        version: 4,
        at: '2026-10-03T00:00:00.000Z',
        caseId: caseA,
      },
      {
        kind: 'Started',
        version: 6,
        at: '2026-10-02T00:00:00.000Z',
        caseId: caseB,
      },
      {
        kind: 'Completed',
        version: 7,
        at: '2026-10-03T00:00:00.000Z',
        caseId: caseB,
      },
    ]);
    expect(
      settled.preSettlementRevisions.map((r) => [
        r.kind,
        r.previousVersion,
        r.version,
      ]),
    ).toEqual([
      ['Corrected', 1, 2],
      ['Corrected', 4, 5],
    ]);
  });

  it('申請と同時に終えた支出には、終わったことだけを1件残す', () => {
    expect(settleAtOnce(registered()).settlementEvents).toEqual([
      {
        kind: 'Completed',
        version: 2,
        at: '2026-10-02T00:00:00.000Z',
        caseId: caseA,
      },
    ]);
  });

  it('支出の内容、登録時の内容、元の支出、以前の記録を変えない', () => {
    const before = correct(registered());
    const started = start(before);
    const settled = complete(started);

    expect(settled.snapshot()).toBe(before.snapshot());
    expect(settled.initialSnapshot).toBe(before.initialSnapshot);
    expect(settled.preSettlementRevisions).toBe(before.preSettlementRevisions);
    expect(settled.settlementEvents[0]).toBe(started.settlementEvents[0]);
    expect(before.settlement).toEqual({ status: 'Unsettled' });
    expect(before.version).toBe(2);
  });

  it('渡した時刻を後から変えても、記録と状態を書き換えられない', () => {
    const at = new Date(startedAt);
    const expense = start(registered(), { at });
    at.setUTCFullYear(2000);
    const [event] = expense.settlementEvents;
    expect(event.at).toBe('2026-10-02T00:00:00.000Z');
    for (const value of [
      expense,
      expense.settlementEvents,
      event,
      expense.settlement,
    ])
      expect(Object.isFrozen(value)).toBe(true);
  });
});

describe('ST-FAIL-1: 対象にできない支出', () => {
  describe.each(starts)('%s', (_name, operation) => {
    it.each([1, 3, 1.5, NaN])(
      '現在の版2と違う期待版%sを拒否する',
      (expectedVersion) => {
        expectRejected(
          correct(registered()),
          (e) => operation(e, { expectedVersion }),
          'EXPENSE_VERSION_CONFLICT',
        );
      },
    );

    it.each([
      ['取消済み', () => cancel(registered()), 'EXPENSE_CANCELLED'],
      [
        '外れてから取り消した',
        () => cancel(release(start(registered()))),
        'EXPENSE_CANCELLED',
      ],
      ['精算中', () => start(registered()), 'EXPENSE_IN_SETTLEMENT'],
      ['精算済み', () => complete(start(registered())), 'EXPENSE_SETTLED'],
      [
        '却下後の金額訂正がある',
        () => correctAfterRejection(registered()),
        'EXPENSE_NOT_SETTLEABLE',
      ],
      [
        '50回対象になった',
        () => startedTimes(50),
        'SETTLEMENT_START_LIMIT_REACHED',
      ],
    ])('%s支出を拒否する', (_state, build, code) => {
      const expense = build();
      expectRejected(expense, (e) => operation(e, { caseId: caseB }), code);
      expect(expense.canBeSettled).toBe(false);
    });

    it('版の違いを、状態の違反より先に知らせる', () => {
      expectRejected(
        cancel(registered()),
        (e) => operation(e, { expectedVersion: 1 }),
        'EXPENSE_VERSION_CONFLICT',
      );
    });

    it('50回目の対象にはできる', () => {
      const expense = startedTimes(49);
      expect(expense.canBeSettled).toBe(true);
      expect(operation(expense).version).toBe(100);
    });
  });
});

describe('ST-FAIL-2: 外す・終えることのできない支出', () => {
  it.each(resolutions)(
    '%s操作は、その精算の精算中でなければ拒否する',
    (_name, operation) => {
      for (const expense of [
        registered(),
        release(start(registered())),
        complete(start(registered())),
        settleAtOnce(registered()),
        cancel(registered()),
      ])
        expectRejected(expense, operation, 'EXPENSE_NOT_IN_SETTLEMENT');
      expectRejected(
        start(registered()),
        (e) => operation(e, caseB),
        'EXPENSE_NOT_IN_SETTLEMENT',
      );
    },
  );
});

describe('ST-FAIL-3: 履歴に残せない値', () => {
  it.each([
    '',
    'case',
    '00000000-0000-0000-0000-00000000000A',
    `${caseA}\n`,
    [caseA] as unknown as string,
  ])('形式の違うCase ID %jを拒否する', (caseId) => {
    for (const [, operation] of starts)
      expectRejected(
        registered(),
        (e) => operation(e, { caseId }),
        'CASE_REFERENCE_INVALID',
      );
  });

  it('不正な時刻を拒否する', () => {
    const at = new Date('invalid');
    for (const [, operation] of starts)
      expectRejected(
        registered(),
        (e) => operation(e, { at }),
        'UTC_INSTANT_INVALID',
      );
    expectRejected(
      start(registered()),
      (e) => e.releaseFromSettlement({ caseId: caseA, at }),
      'UTC_INSTANT_INVALID',
    );
    expectRejected(
      start(registered()),
      (e) => e.completeSettlement({ caseId: caseA, at }),
      'UTC_INSTANT_INVALID',
    );
  });
});

describe('ST-INV-1: 訂正・取消との関係', () => {
  const owner = { subject: 'owner', isCurrentOwner: true };

  it.each([
    ['精算中', () => start(registered()), 'EXPENSE_IN_SETTLEMENT'],
    ['精算済み', () => complete(start(registered())), 'EXPENSE_SETTLED'],
    [
      '申請と同時に精算済み',
      () => settleAtOnce(registered()),
      'EXPENSE_SETTLED',
    ],
  ])('%sの支出は、Ownerにも訂正・取消を許さない', (_name, build, code) => {
    const expense = build();
    expectRejected(expense, correct, code);
    expectRejected(expense, cancel, code);
    expect(expense.preSettlementOptionsFor(owner)).toEqual({
      canCorrect: false,
      canCancel: false,
    });
  });

  it('精算中でも、資格と版の違反を先に知らせる', () => {
    const operation = {
      expectedVersion: 1,
      actor: source,
      at: resolvedAt,
      reason: null,
    };
    const expense = start(registered());
    expectRejected(
      expense,
      (e) =>
        e.cancelBeforeSettlement({
          ...operation,
          actor: { ...source, subject: 'other' },
        }),
      'ACTOR_NOT_SOURCE_OWNER_OR_OWNER',
    );
    expectRejected(
      expense,
      (e) => e.cancelBeforeSettlement(operation),
      'EXPENSE_VERSION_CONFLICT',
    );
  });

  it('外れた支出は、全項目の訂正と取消ができ、精算の出来事を落とさない', () => {
    const released = release(start(registered()));
    expect(released.preSettlementOptionsFor(owner)).toEqual({
      canCorrect: true,
      canCancel: true,
    });
    const corrected = correct(released);
    const snapshot = corrected.snapshot();
    expect(snapshot.total.amount).toBe(1200);
    expect(snapshot.description?.value).toBe('昼食');
    expect(snapshot.payerParticipantId).toBe('b');
    expect(snapshot.allocations.map((a) => a.burden.amount)).toEqual([
      360, 840,
    ]);
    const cancelled = cancel(corrected);
    expect(cancelled.status).toBe('Cancelled');
    expect(cancelled.version).toBe(5);
    expect(cancelled.settlementEvents).toBe(released.settlementEvents);
  });

  it('訂正の上限を訂正の記録だけで数え、最大152版まで進む', () => {
    let expense = startedTimes(50);
    for (let n = 1; n <= 50; n++) expense = correct(expense, 1000 + n);
    expect(expense.version).toBe(151);
    expectRejected(expense, correct, 'CORRECTION_LIMIT_REACHED');
    expect(cancel(expense).version).toBe(152);
  });

  it('訂正の上限に達した支出も、精算の対象にできる', () => {
    let expense = registered();
    for (let n = 1; n <= 50; n++) expense = correct(expense, 1000 + n);
    expect(expense.canBeSettled).toBe(true);
    expect(start(expense).version).toBe(52);
  });
});

describe('ST-INV-2: 扱いが未決の組合せ', () => {
  const builds = [
    ['精算中', () => start(registered())],
    ['外れた', () => release(start(registered()))],
    ['精算済み', () => complete(start(registered()))],
  ] as const;

  it.each(builds)('%s支出は、却下後の金額訂正を拒否する', (_name, build) => {
    expectRejected(build(), correctAfterRejection, 'EXPENSE_NOT_CORRECTABLE');
  });

  it.each(builds)('%s支出へ、Receipt由来の変更を反映しない', (_name, build) => {
    // 履歴の有無を最初に見るので、Receipt側の事実は渡さない。
    const operations: ((expense: GroupExpense) => unknown)[] = [
      (e) => e.changeBundleSplit({} as never),
      (e) => e.reflectBundleItemMovement({} as never),
      (e) =>
        e.reflectReceiptItemAmountCorrection({
          change: { action: 'ItemAmountCorrected' },
        } as never),
      (e) =>
        e.reflectReceiptAdjustmentAmountCorrection({
          change: { action: 'AdjustmentAmountCorrected' },
        } as never),
    ];
    for (const operation of operations)
      expectRejected(build(), operation, 'EXPENSE_NOT_CORRECTABLE');
  });
});
