import { SettlementCase } from '../../domain/settlement-case.js';
import { SnapshotContentInvariantViolation } from '../../domain/snapshot-content-invariant-violation.js';
import { SettlementSnapshotContent } from '../../domain/value-objects/settlement-snapshot-content.js';
import { SettlementOperationError } from '../settlement-operation-error.js';
import type { SettlementOperationMembershipPort } from '../settlement-operation-membership-port.js';
import type {
  SettlementOperation,
  SettlementOperationStore,
  SettlementRequestAction,
} from '../settlement-operation-store.js';
import type {
  LockedSettlementRequestExpenses,
  SettlementRequestExpense,
  SettlementRequestExpensePort,
} from '../settlement-request-expense-port.js';
import {
  runSettlementOperation,
  type ConfirmedSettlementMember,
  type SettlementOperationResult,
  type SettlementRefusal,
} from './run-settlement-operation.js';
import { isUuidV4, isVersion } from './settlement-operation-input.js';

/** 1回の精算で選べる支出の件数（ADR `settlement-request-and-approval` §7）。 */
const MAX_SELECTED_EXPENSES = 100;

/** 申請のCommand。操作者以外はClientの入力で、Use Caseが検査する。 */
export type RequestSettlementCommand = Readonly<{
  /** 認証で確立した操作者。Clientの申告から作らない。 */
  actorSubject: string;
  /** 精算するGroup。小文字canonicalのUUIDv4。 */
  groupId: string;
  /** Clientが意図ごとに作り、結果不明の再試行で使い回すUUIDv4。 */
  operationId: string;
  /** 選んだ1〜100件の支出。重複は認めず、並び順は意味を持たない。 */
  expenses: readonly Readonly<{
    /** 選んだ支出。小文字canonicalのUUIDv4。 */
    expenseId: string;
    /** 申請者が見ていた支出の版。1以上。 */
    expectedVersion: number;
  }>[];
}>;

/** 時刻とIDを得るための依存。 */
export type RequestSettlementDependencies = Readonly<{
  /** UTCの現在時刻。支出の行を固定した後の申請時刻に使う。 */
  now: () => Date;
  /** 呼ぶたびに新しいUUIDv4を作る。精算、Revision、送金の指示のIDに使う。 */
  nextId: () => string;
}>;

const actionOf = (
  selected: RequestSettlementCommand['expenses'],
): SettlementRequestAction => ({
  kind: 'Request',
  expenses: selected
    .map(({ expenseId, expectedVersion }) => ({ expenseId, expectedVersion }))
    .sort((left, right) => (left.expenseId < right.expenseId ? -1 : 1)),
});

const isValid = ({
  groupId,
  operationId,
  action: { expenses },
}: SettlementOperation): boolean =>
  isUuidV4(groupId) &&
  isUuidV4(operationId) &&
  expenses.length >= 1 &&
  expenses.length <= MAX_SELECTED_EXPENSES &&
  new Set(expenses.map(({ expenseId }) => expenseId)).size ===
    expenses.length &&
  expenses.every(
    ({ expenseId, expectedVersion }) =>
      isUuidV4(expenseId) && isVersion(expectedVersion),
  );

/**
 * 選んだ支出が、申請者が見ていた版のままで、すべて精算に選べるかを調べる。
 * @throws Error 選んだ支出と過不足がある。利用者の競合ではなくPortの契約違反である。
 */
const isSelectable = (
  { expenses: selected }: SettlementRequestAction,
  locked: readonly SettlementRequestExpense[],
): boolean => {
  const byId = new Map(locked.map((expense) => [expense.expenseId, expense]));
  if (
    locked.length !== selected.length ||
    selected.some(({ expenseId }) => !byId.has(expenseId))
  ) {
    throw new Error('The locked expenses do not match the selection');
  }
  return selected.every(({ expenseId, expectedVersion }) => {
    const expense = byId.get(expenseId);
    return expense?.version === expectedVersion && expense.canBeSettled;
  });
};

/**
 * ActiveなGroupのActive参加者が、選んだ未精算の支出の精算を申請するUse Case（ADR
 * `settlement-request-and-approval` §8）。支出の一覧と同じく全員の支出を選べるので、在籍のほかに
 * 支出への関与や登録者であることは求めない。
 *
 * 入力検査 → 再送照合 → 在籍確認1回 → 支出の固定と読取 → 再送の再照合 → 在籍と支出の有無 → 版と
 * 選べる状態 → 合計の上限 → Domain → 支出の変更 → 保存、の順に進む。
 */
export class RequestSettlementService<BorrowedQuery> {
  /**
   * @param store Transactionを所有する保存のPort。
   * @param membership Groupを所有するContextが応える在籍確認のPort。
   * @param expenses 支出を所有するContextが応える、申請する支出のPort。
   * @param dependencies 時刻とIDの生成。
   */
  constructor(
    private readonly store: SettlementOperationStore<BorrowedQuery>,
    private readonly membership: SettlementOperationMembershipPort<BorrowedQuery>,
    private readonly expenses: SettlementRequestExpensePort<BorrowedQuery>,
    private readonly dependencies: RequestSettlementDependencies,
  ) {}

  /**
   * 選んだ支出の残高・送金案・必要承認者を固定し、支出を精算中にする。申請者が必要承認者なら、
   * 申請が本人の承認になる。全員0円で承認が足りていれば、その場で精算を終える。
   * @param command 操作者、Group、操作ID、選んだ支出と見ていた版。
   * @returns 申請した精算のID。同じ操作の再送では、最初に申請した精算のID。
   * @throws SettlementOperationError 入力の違反（I/Oの前）、在籍・支出を確認できない、競合、合計の
   *   上限超過、操作IDの使い回し、障害。元の例外は原因として保持しない。
   */
  async request(
    command: RequestSettlementCommand,
  ): Promise<SettlementOperationResult> {
    // 最初の待機より前に複製し、呼出し側が後から書き換えても検査した値を使う。
    const action = actionOf(command.expenses);
    const operation: SettlementOperation = {
      groupId: command.groupId,
      actorSubject: command.actorSubject,
      operationId: command.operationId,
      action,
    };
    if (!isValid(operation)) {
      throw new SettlementOperationError('INVALID_INPUT');
    }
    return runSettlementOperation(
      { store: this.store, membership: this.membership },
      operation,
      {
        lock: ({ query }) =>
          this.expenses.lock(query, {
            groupId: operation.groupId,
            expenseIds: action.expenses.map(({ expenseId }) => expenseId),
          }),
        judge: (locked, member) =>
          this.start(operation, action, locked, member),
      },
    );
  }

  private async start(
    { groupId, actorSubject }: SettlementOperation,
    action: SettlementRequestAction,
    locked: LockedSettlementRequestExpenses,
    { participantId, joinOrder }: ConfirmedSettlementMember,
  ): Promise<SettlementCase | SettlementRefusal> {
    if (!isSelectable(action, locked.expenses)) return 'CONFLICT';
    const content = this.fixContent(groupId, locked.expenses);
    if (content === null) return 'INVALID_INPUT';

    const at = this.dependencies.now();
    const settlement = SettlementCase.start({
      caseId: this.dependencies.nextId(),
      snapshotId: this.dependencies.nextId(),
      content,
      applicant: { actorSubject, participantId, joinOrder },
      submittedAt: at,
      instructionIds: content.candidates.map(() => this.dependencies.nextId()),
    });
    const fact = { settlementId: settlement.caseId, at };
    await (settlement.status === 'Archived'
      ? locked.settleAtOnce(fact)
      : locked.startSettlement(fact));
    return settlement;
  }

  /**
   * 固定した支出から精算の内容を作る。
   * @returns 精算の内容。合計が上限を超えれば`null`。
   * @throws Error 固定した支出が契約に反する。入力では起こせないので、利用者の誤りにしない。
   */
  private fixContent(
    groupId: string,
    expenses: readonly SettlementRequestExpense[],
  ): SettlementSnapshotContent | null {
    try {
      return SettlementSnapshotContent.from(groupId, expenses);
    } catch (error) {
      if (
        error instanceof SnapshotContentInvariantViolation &&
        error.code === 'TOTAL_AMOUNT_LIMIT_EXCEEDED'
      ) {
        return null;
      }
      throw error;
    }
  }
}
