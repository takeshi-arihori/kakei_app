import { describe, expect, it } from 'vitest';
import { SettlementCaseInvariantViolation } from './settlement-case-invariant-violation.js';
import { SettlementCase, type SettlementApplicant } from './settlement-case.js';
import { SettlementSnapshotContent } from './value-objects/settlement-snapshot-content.js';

const groupId = '11111111-1111-4111-8111-111111111111';
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const time = () => new Date('2026-10-01T00:00:00Z');
/** aが払いaとbが半分ずつ負担する。負担も残高もないcを含む。引数はa、b、cの参加順。 */
const content = ([a, b, c]: readonly number[] = [1, 2, 3]) =>
  SettlementSnapshotContent.from(groupId, [
    {
      expenseId: 'expense-1',
      groupId,
      occurredOn: '2026-09-30',
      description: null,
      version: 1,
      amount: 100n,
      payerParticipantId: 'a',
      allocations: [
        { participantId: 'a', joinOrder: a, percentage: 50, burden: 50n },
        { participantId: 'b', joinOrder: b, percentage: 50, burden: 50n },
        { participantId: 'c', joinOrder: c, percentage: 0, burden: 0n },
      ],
    },
  ]);
/** 元申請者と同じ主体。参加者と参加順だけを変える。 */
const applicantOf = (
  participantId: string,
  joinOrder: number,
): SettlementApplicant => ({
  actorSubject: 'actor-a',
  participantId,
  joinOrder,
});
const start = (applicant = applicantOf('a', 1)) =>
  SettlementCase.start({
    caseId: uuid(1),
    snapshotId: uuid(2),
    content: content(),
    applicant,
    submittedAt: time(),
    instructionIds: [uuid(20)],
  });
const decision = (root: SettlementCase) => ({
  expectedVersion: root.version,
  snapshotId: root.snapshot.snapshotId,
  participantId: 'b',
  decidedAt: time(),
});
const rejected = () =>
  start().reject({ ...decision(start()), reason: '金額の訂正' });
const active = () => start().approve(decision(start()));
const resubmit = (
  root: SettlementCase,
  applicant: SettlementApplicant,
  revised = content(),
) =>
  root.resubmit({
    snapshotId: uuid(3),
    currentSnapshotId: root.snapshot.snapshotId,
    expectedVersion: root.version,
    content: revised,
    applicant,
    isCurrentOwner: false,
    submittedAt: time(),
    instructionIds: [uuid(21)],
  });
const withdraw = (root: SettlementCase, applicant: SettlementApplicant) =>
  root.withdraw({
    expectedVersion: root.version,
    snapshotId: root.snapshot.snapshotId,
    applicant,
    isCurrentOwner: false,
    reason: '継続不要',
    withdrawnAt: time(),
  });
const requestCancellation = (
  root: SettlementCase,
  applicant: SettlementApplicant,
) =>
  root.requestCancellation({
    expectedVersion: root.version,
    snapshotId: root.snapshot.snapshotId,
    cancellationId: uuid(100),
    applicant,
    isCurrentOwner: false,
    reason: '取消希望',
    requestedAt: time(),
  });

const operations = [
  {
    name: '申請',
    record: (applicant: SettlementApplicant) =>
      start(applicant).snapshot.applicant,
  },
  {
    name: '再申請',
    record: (applicant: SettlementApplicant) =>
      resubmit(rejected(), applicant).snapshot.applicant,
  },
  {
    name: '取り下げ',
    record: (applicant: SettlementApplicant) =>
      withdraw(start(), applicant).withdrawal?.applicant,
  },
  {
    name: '取消要求',
    record: (applicant: SettlementApplicant) =>
      requestCancellation(active(), applicant).latestCancellation?.applicant,
  },
];
const expectViolation = (operation: () => unknown, code: string) => {
  let caught: unknown;
  try {
    operation();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(SettlementCaseInvariantViolation);
  expect(caught).toMatchObject({
    code,
    message: 'Settlement case invariant violated',
  });
};

describe.each(operations)('$nameをした人の参加順', ({ record }) => {
  it.each([
    ['支払者', 'a', 1],
    ['負担も残高もない参加者', 'c', 3],
    ['精算の内容に含まれない参加者', 'a-rejoined', 4],
  ])('%sの参加順を、主体と参加者と一緒に残す', (_, id, joinOrder) => {
    const applicant = { ...applicantOf(id, joinOrder) };

    const recorded = record(applicant);
    Object.assign(applicant, { participantId: 'changed', joinOrder: 9 });

    expect(recorded).toEqual(applicantOf(id, joinOrder));
    expect(Object.isFrozen(recorded)).toBe(true);
  });

  it.each([
    0,
    -1,
    1.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    '1' as unknown as number,
    undefined as unknown as number,
  ])('1以上の安全な整数でない参加順 %s を拒否する', (joinOrder) => {
    expectViolation(
      () => record(applicantOf('a-rejoined', joinOrder)),
      'JOIN_ORDER_INVALID',
    );
  });

  it.each([
    ['同じ参加者で順番が違う', 'a', 4],
    ['負担も残高もない参加者で順番が違う', 'c', 4],
    ['順番が別の参加者のもの', 'a-rejoined', 2],
    ['順番が、負担も残高もない別の参加者のもの', 'a-rejoined', 3],
    ['内容に含まれる2人の順番が入れ替わっている', 'a', 2],
  ])('%sなら拒否する', (_, id, joinOrder) => {
    expectViolation(
      () => record(applicantOf(id, joinOrder)),
      'PARTICIPANT_ORDER_CONFLICT',
    );
  });
});

describe('参加順の照合の範囲', () => {
  it('再申請では、新しく固定する内容と照合する', () => {
    const root = rejected();

    expectViolation(
      () => resubmit(root, applicantOf('a-rejoined', 4), content([1, 2, 4])),
      'PARTICIPANT_ORDER_CONFLICT',
    );
    expect(root.revisions).toHaveLength(1);
    expect(root.status).toBe('Rejected');
  });

  it('再申請した後の取り下げは、初版ではなく現在の内容と照合する', () => {
    const revised = resubmit(
      rejected(),
      applicantOf('a', 1),
      content([1, 2, 4]),
    );

    expectViolation(
      () => withdraw(revised, applicantOf('a-rejoined', 4)),
      'PARTICIPANT_ORDER_CONFLICT',
    );
    expect(
      withdraw(revised, applicantOf('a-rejoined', 3)).withdrawal?.applicant,
    ).toEqual(applicantOf('a-rejoined', 3));
  });

  it('資格のない人は、参加順が食い違っていても資格の理由で拒否する', () => {
    expectViolation(
      () =>
        withdraw(start(), {
          ...applicantOf('b', 9),
          actorSubject: 'actor-b',
        }),
      'ACTOR_NOT_CASE_APPLICANT_OR_OWNER',
    );
  });

  it('拒否した取り下げと取消要求は、元の精算を変えない', () => {
    const awaiting = start();
    const paying = active();

    expectViolation(
      () => withdraw(awaiting, applicantOf('a', 9)),
      'PARTICIPANT_ORDER_CONFLICT',
    );
    expectViolation(
      () => requestCancellation(paying, applicantOf('a', 9)),
      'PARTICIPANT_ORDER_CONFLICT',
    );

    expect([awaiting.status, awaiting.withdrawal]).toEqual([
      'AwaitingApproval',
      null,
    ]);
    expect([paying.status, paying.cancellations]).toEqual([
      'PaymentActive',
      [],
    ]);
  });
});
