import type { SettlementCase } from '../../domain/settlement-case.js';
import {
  SettlementOperationError,
  type SettlementOperationErrorCode,
} from '../settlement-operation-error.js';
import type {
  SettlementOperationMembership,
  SettlementOperationMembershipPort,
} from '../settlement-operation-membership-port.js';
import type {
  SettlementOperation,
  SettlementOperationDecision,
  SettlementOperationReplay,
  SettlementOperationScope,
  SettlementOperationStore,
} from '../settlement-operation-store.js';

/** 精算の操作の結果。再送でも最初の操作と同じ値になる。 */
export type SettlementOperationResult = Readonly<{
  /** 操作した精算のID。 */
  settlementId: string;
}>;

/** 在籍を確かめた操作者の事実。精算への関与や操作の資格は表さない。 */
export type ConfirmedSettlementMember = Extract<
  SettlementOperationMembership,
  { kind: 'Confirmed' }
>;

/** 利用者へ返せる拒否。障害は含まない。 */
export type SettlementRefusal = Exclude<
  SettlementOperationErrorCode,
  'UNAVAILABLE'
>;

/** 操作ごとに違う部分。どちらも開いたTransactionの中で、多くても1回だけ呼ぶ。 */
export type SettlementOperationSteps<BorrowedQuery, Locked> = Readonly<{
  /** 在籍を確かめた後に、操作の対象を固定する。見つからなければ`null`。 */
  lock: (
    scope: SettlementOperationScope<BorrowedQuery>,
  ) => Promise<Locked | null>;
  /**
   * 再送の再照合を終えた後に、残りの条件を確かめ、保存する精算か拒否を返す。在籍だけでは操作を
   * 許したことにならないので、資格が要る操作はここで判定する。
   */
  judge: (
    locked: Locked,
    member: ConfirmedSettlementMember,
  ) => Promise<SettlementCase | SettlementRefusal>;
}>;

type Settled =
  | Readonly<{ kind: 'Done'; settlementId: string }>
  | Readonly<{ kind: 'Refused'; code: SettlementRefusal }>;

const settledReplay = (replay: SettlementOperationReplay): Settled | null => {
  switch (replay.kind) {
    case 'Missing':
      return null;
    case 'Replayed':
      return { kind: 'Done', settlementId: replay.settlementId };
    case 'Mismatch':
      return { kind: 'Refused', code: 'OPERATION_MISMATCH' };
  }
};

const rollback = (result: Settled): SettlementOperationDecision<Settled> => ({
  kind: 'Rollback',
  result,
});

const refuse = (
  code: SettlementRefusal,
): SettlementOperationDecision<Settled> => rollback({ kind: 'Refused', code });

/**
 * 一意制約で負けた後に、新しいTransactionで先行した操作の結果を読む。
 * 在籍確認と保存はやり直さない。
 */
const settleAfterLosing = async <BorrowedQuery>(
  store: SettlementOperationStore<BorrowedQuery>,
  operation: SettlementOperation,
): Promise<Settled> => {
  const outcome = await store.transact<Settled>(operation, async (scope) => {
    const settled = settledReplay(await scope.findReplay());
    if (settled === null) throw new Error('The winning operation is missing');
    return rollback(settled);
  });
  if (outcome.kind !== 'Completed') {
    throw new Error('A replay lookup must not save');
  }
  return outcome.result;
};

/**
 * 精算の操作に共通する順序を守る（ADR `settlement-request-and-approval` §8）。
 *
 * 再送照合 → 在籍確認1回 → 対象の固定 → 再送の再照合 → 在籍と対象の有無 → 操作ごとの判定 → 保存。
 * 再照合を有無・版・状態より先に見るので、Lockを待つ間に同じ操作が確定していれば、その結果を返す。
 * @param ports 保存と在籍確認のPort。
 * @param operation 検査と複製を終えた操作。
 * @param steps 操作ごとに違う、対象の固定と判定。
 * @returns 操作した精算のID。同じ操作の再送でも同じ値。
 * @throws SettlementOperationError 拒否、または障害。元の例外は原因として保持しない。
 */
export const runSettlementOperation = async <BorrowedQuery, Locked>(
  ports: Readonly<{
    /** Transactionを所有する保存のPort。 */
    store: SettlementOperationStore<BorrowedQuery>;
    /** Groupを所有するContextが応える在籍確認のPort。 */
    membership: SettlementOperationMembershipPort<BorrowedQuery>;
  }>,
  operation: SettlementOperation,
  steps: SettlementOperationSteps<BorrowedQuery, Locked>,
): Promise<SettlementOperationResult> => {
  let settled: Settled;
  try {
    const { groupId, actorSubject } = operation;
    const membership = await ports.membership.prepare({
      groupId,
      actorSubject,
    });
    const outcome = await ports.store.transact<Settled>(
      operation,
      async (scope) => {
        const before = settledReplay(await scope.findReplay());
        if (before !== null) return rollback(before);

        const member = await membership.confirm(scope.query);
        const locked =
          member.kind === 'Confirmed' ? await steps.lock(scope) : null;
        const after = settledReplay(await scope.findReplay());
        if (after !== null) return rollback(after);

        if (member.kind === 'NotAvailable' || locked === null) {
          return refuse('NOT_FOUND');
        }
        const judged = await steps.judge(locked, member);
        if (typeof judged === 'string') return refuse(judged);
        return {
          kind: 'Commit',
          settlement: judged,
          result: { kind: 'Done', settlementId: judged.caseId },
        };
      },
    );
    settled =
      outcome.kind === 'Completed'
        ? outcome.result
        : await settleAfterLosing(ports.store, operation);
  } catch {
    throw new SettlementOperationError('UNAVAILABLE');
  }
  if (settled.kind === 'Refused') {
    throw new SettlementOperationError(settled.code);
  }
  return Object.freeze({ settlementId: settled.settlementId });
};
