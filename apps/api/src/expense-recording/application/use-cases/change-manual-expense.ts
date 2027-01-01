import {
  ExpenseInvariantViolation,
  type ExpenseInvariantViolationCode,
} from '../../domain/expense-invariant-violation.js';
import type { GroupExpense } from '../../domain/group-expense.js';
import { isExpenseText } from '../../domain/value-objects/expense-text.js';
import type {
  ExpenseChangeMembership,
  ExpenseChangeMembershipPort,
  PreparedExpenseChangeMembership,
} from '../expense-change-membership-port.js';
import type {
  ExpenseChange,
  ExpenseChangeDecision,
  ExpenseChangeOperation,
  ExpenseChangeScope,
  ExpenseChangeStore,
} from '../expense-change-store.js';
import type {
  ExpenseRegistration,
  ExpenseRegistrationReplay,
} from '../expense-registration-store.js';
import {
  isPositiveInt,
  isUuidV4,
  isValidManualExpense,
  manualExpenseContentOf,
  type ManualExpenseInput,
} from './manual-expense-input.js';

/** 取消のCommand。操作者以外はClientの入力で、Use Caseが検査する。 */
export type CancelManualExpenseCommand = Readonly<{
  /** 認証で確立した操作者。Clientの申告から作らない。 */
  actorSubject: string;
  /** 支出のGroup。小文字canonicalのUUIDv4。 */
  groupId: string;
  /** 変更する支出。小文字canonicalのUUIDv4。 */
  expenseId: string;
  /** Clientが意図ごとに作り、結果不明の再試行で使い回すUUIDv4。 */
  operationId: string;
  /** 操作者が見ていた支出の版。1以上。 */
  expectedVersion: number;
  /** 任意の理由。省略と`null`は理由なしで、条件は「内容」と同じ。 */
  reason?: string | null;
}>;

/** 訂正のCommand。変えない項目も含めて、訂正後の全項目を渡す。 */
export type CorrectManualExpenseCommand = CancelManualExpenseCommand &
  ManualExpenseInput;

/** 訂正・取消の結果。再送でも最初の操作と同じ値になる。 */
export type ChangeManualExpenseResult = Readonly<{
  /** 変更した支出のID。 */
  expenseId: string;
}>;

/** 時刻を得るための依存。 */
export type ChangeManualExpenseDependencies = Readonly<{
  /** UTCの現在時刻。発生日の上限の検査と、支出の行を固定した後の操作時刻に使う。 */
  now: () => Date;
}>;

/**
 * 訂正・取消の失敗の種類（ADR `manual-expense-correction-and-cancellation` §6）。
 *
 * - `INVALID_INPUT`: 入力条件の違反、割合の対象が登録時の参加者と違う、何も変わらない訂正
 * - `NOT_FOUND`: Groupの不在、非在籍、退出済み、Active以外、そのGroupにない支出、資格がない
 *   （区別しない）
 * - `CONFLICT`: 版の不一致、取消済み、訂正の上限
 * - `OPERATION_MISMATCH`: 同じ操作IDを、違う内容・操作・支出で使用済み
 * - `UNAVAILABLE`: 障害、またはcommitの結果不明。同じ操作IDで再試行できる
 */
export type ChangeManualExpenseApplicationErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'OPERATION_MISMATCH'
  | 'UNAVAILABLE';

const messages: Readonly<
  Record<ChangeManualExpenseApplicationErrorCode, string>
> = {
  INVALID_INPUT: 'The expense change input is invalid',
  NOT_FOUND: 'The expense was not found',
  CONFLICT: 'The expense can no longer be changed as requested',
  OPERATION_MISMATCH:
    'The operation ID was already used for a different operation',
  UNAVAILABLE: 'The expense change is unavailable',
};

/** 訂正・取消の失敗。messageは固定で、入力値・識別子・元の例外を含めない。 */
export class ChangeManualExpenseApplicationError extends Error {
  /**
   * @param code 失敗の種類。messageもこの値だけで決まる。
   */
  constructor(readonly code: ChangeManualExpenseApplicationErrorCode) {
    super(messages[code]);
    this.name = 'ChangeManualExpenseApplicationError';
  }
}

type Refusal = Exclude<ChangeManualExpenseApplicationErrorCode, 'UNAVAILABLE'>;

/** Transactionの中で決まる結果。障害は例外で表す。 */
type Settlement =
  | Readonly<{ kind: 'Changed'; expenseId: string }>
  | Readonly<{ kind: 'Refused'; code: Refusal }>;

/**
 * 利用者へ返せるDomainの拒否。ここにないものは、入力検査か各Portの契約が守られていれば起きない
 * ので障害とする。精算・Receiptの履歴がある支出（`EXPENSE_NOT_CORRECTABLE`）も、扱いが
 * 決まるまで障害として止める。
 */
const refusals: Partial<Record<ExpenseInvariantViolationCode, Refusal>> = {
  ACTOR_NOT_SOURCE_OWNER_OR_OWNER: 'NOT_FOUND',
  EXPENSE_VERSION_CONFLICT: 'CONFLICT',
  EXPENSE_CANCELLED: 'CONFLICT',
  CORRECTION_LIMIT_REACHED: 'CONFLICT',
  PARTICIPANT_SET_MISMATCH: 'INVALID_INPUT',
  CORRECTION_UNCHANGED: 'INVALID_INPUT',
};

const settledReplay = (
  replay: ExpenseRegistrationReplay,
): Settlement | null => {
  switch (replay.kind) {
    case 'Missing':
      return null;
    case 'Replayed':
      return { kind: 'Changed', expenseId: replay.expenseId };
    case 'Mismatch':
      return { kind: 'Refused', code: 'OPERATION_MISMATCH' };
  }
};

const rollback = (result: Settlement): ExpenseChangeDecision<Settlement> => ({
  kind: 'Rollback',
  result,
});

/**
 * 登録者本人か現在のGroup Ownerが、精算前の手入力支出を訂正・取消するUse Case（ADR
 * `manual-expense-correction-and-cancellation` §5）。
 *
 * 入力検査 → 再送照合 → 在籍確認1回 → 支出の行の固定 → 再送の再照合 → 在籍と支出の有無 → 復号 →
 * 資格 → 版 → 状態・上限 → 内容 → 保存、の順に進む。資格から内容までの順はDomainが守る。
 * 行の固定で、同じ支出への操作は1つずつになる。同じ操作IDを別の支出へ同時に使った場合は、
 * locatorの一意制約で1件だけを確定させる。
 *
 * 精算ができるまでは、保存済みの支出をすべて精算前とみなす。精算を公開する前に、同じTransactionで
 * 精算中かを確かめる条件を`decide`へ足す（同ADR §9の必須条件）。
 */
export class ChangeManualExpenseService<BorrowedQuery> {
  /**
   * @param store Transactionを所有する保存のPort。
   * @param membership Groupを所有するContextが応える、変更用の在籍確認のPort。
   * @param dependencies 時刻の取得。
   */
  constructor(
    private readonly store: ExpenseChangeStore<BorrowedQuery>,
    private readonly membership: ExpenseChangeMembershipPort<BorrowedQuery>,
    private readonly dependencies: ChangeManualExpenseDependencies,
  ) {}

  /**
   * 支出の全項目を直す。割合の対象は、登録時の参加者のまま変えられない。
   * @param command 操作者、対象の支出、見ていた版、操作ID、訂正後の全項目、理由。
   * @returns 訂正した支出のID。同じ操作の再送でも同じ値。
   * @throws ChangeManualExpenseApplicationError 入力の違反（I/Oの前）、在籍・支出・資格を
   *   確認できない、競合、操作IDの使い回し、障害。元の例外は原因として保持しない。
   */
  correct(
    command: CorrectManualExpenseCommand,
  ): Promise<ChangeManualExpenseResult> {
    return this.change(command, () => ({
      kind: 'Correct',
      expectedVersion: command.expectedVersion,
      reason: command.reason ?? null,
      content: manualExpenseContentOf(command),
    }));
  }

  /**
   * 支出を取り消す。内容と履歴は残り、取り消した支出は二度と変えられない。
   * @param command 操作者、対象の支出、見ていた版、操作ID、理由。
   * @returns 取り消した支出のID。同じ操作の再送でも同じ値。
   * @throws ChangeManualExpenseApplicationError `correct`と同じ。
   */
  cancel(
    command: CancelManualExpenseCommand,
  ): Promise<ChangeManualExpenseResult> {
    return this.change(command, () => ({
      kind: 'Cancel',
      expectedVersion: command.expectedVersion,
      reason: command.reason ?? null,
    }));
  }

  private async change(
    command: CancelManualExpenseCommand,
    changeOf: () => ExpenseChange,
  ): Promise<ChangeManualExpenseResult> {
    let settlement: Settlement;
    try {
      // 最初の待機より前に複製し、呼出し側が後から書き換えても検査した値を使う。
      const operation: ExpenseChangeOperation = {
        groupId: command.groupId,
        actorSubject: command.actorSubject,
        operationId: command.operationId,
        expenseId: command.expenseId,
        change: changeOf(),
      };
      if (!this.isValid(operation)) {
        throw new ChangeManualExpenseApplicationError('INVALID_INPUT');
      }
      const { groupId, actorSubject } = operation;
      const membership = await this.membership.prepare({
        groupId,
        actorSubject,
      });
      const outcome = await this.store.transact(operation, (scope) =>
        this.decide(operation, membership, scope),
      );
      settlement =
        outcome.kind === 'Completed'
          ? outcome.result
          : await this.settleAfterLosing(operation);
    } catch (error) {
      throw error instanceof ChangeManualExpenseApplicationError
        ? error
        : new ChangeManualExpenseApplicationError('UNAVAILABLE');
    }
    if (settlement.kind === 'Refused') {
      throw new ChangeManualExpenseApplicationError(settlement.code);
    }
    return Object.freeze({ expenseId: settlement.expenseId });
  }

  /** 入力だけで決まる条件をすべて確かめる。登録時の参加者との照合は、復号の後にDomainが行う。 */
  private isValid(operation: ExpenseChangeOperation): boolean {
    const { change } = operation;
    return (
      isUuidV4(operation.groupId) &&
      isUuidV4(operation.expenseId) &&
      isUuidV4(operation.operationId) &&
      isPositiveInt(change.expectedVersion) &&
      (change.reason === null || isExpenseText(change.reason)) &&
      (change.kind === 'Cancel' ||
        isValidManualExpense(
          { ...operation, content: change.content },
          this.dependencies.now,
        ))
    );
  }

  private async decide(
    operation: ExpenseChangeOperation,
    membership: PreparedExpenseChangeMembership<BorrowedQuery>,
    scope: ExpenseChangeScope<BorrowedQuery>,
  ): Promise<ExpenseChangeDecision<Settlement>> {
    const before = settledReplay(await scope.findReplay());
    if (before !== null) return rollback(before);

    const confirmation = await membership.confirm(scope.query);
    const locked =
      confirmation.kind === 'Confirmed' ? await scope.lockExpense() : null;
    // 在籍・版・状態の判定より先に見る。待つ間に確定した同じ操作は、版が進んでいても、
    // 退出していても、同じ結果を返す。
    const after = settledReplay(await scope.findReplay());
    if (after !== null) return rollback(after);

    if (confirmation.kind === 'NotAvailable' || locked === null) {
      return rollback({ kind: 'Refused', code: 'NOT_FOUND' });
    }
    const current = await locked.restore();
    this.requireRequested(operation, current);
    try {
      return {
        kind: 'Commit',
        registration: {
          expense: this.apply(operation, confirmation, current.expense),
          registeredAt: current.registeredAt,
        },
        result: { kind: 'Changed', expenseId: operation.expenseId },
      };
    } catch (error) {
      const code =
        error instanceof ExpenseInvariantViolation
          ? refusals[error.code]
          : undefined;
      if (code === undefined) throw error;
      return rollback({ kind: 'Refused', code });
    }
  }

  /**
   * Portの条件だけに頼らず、認可したGroupの、指定した支出であることを確かめる。
   * @throws Error 別の支出が返った。利用者の誤りではなくPortの契約違反である。
   */
  private requireRequested(
    operation: ExpenseChangeOperation,
    { expense }: ExpenseRegistration,
  ): void {
    if (
      expense.id.value !== operation.expenseId ||
      expense.snapshot().groupId !== operation.groupId
    ) {
      throw new Error('The locked expense is not the requested one');
    }
  }

  private apply(
    { actorSubject, change }: ExpenseChangeOperation,
    confirmation: Extract<ExpenseChangeMembership, { kind: 'Confirmed' }>,
    expense: GroupExpense,
  ): GroupExpense {
    const common = {
      expectedVersion: change.expectedVersion,
      actor: {
        subject: actorSubject,
        participantId: confirmation.participantId,
        joinOrder: confirmation.joinOrder,
        isCurrentOwner: confirmation.isCurrentOwner,
      },
      at: this.dependencies.now(),
      reason: change.reason,
    };
    if (change.kind === 'Cancel') return expense.cancelBeforeSettlement(common);
    const { allocations, ...content } = change.content;
    return expense.correctBeforeSettlement({
      ...common,
      ...content,
      percentages: allocations,
    });
  }

  /**
   * 一意制約で負けた後に、新しいTransactionで先行した操作の結果を読む。
   * 在籍確認と保存はやり直さない。
   */
  private async settleAfterLosing(
    operation: ExpenseChangeOperation,
  ): Promise<Settlement> {
    const outcome = await this.store.transact<Settlement>(
      operation,
      async (scope) => {
        const settled = settledReplay(await scope.findReplay());
        if (settled === null) {
          throw new Error('The winning operation was not found');
        }
        return rollback(settled);
      },
    );
    if (outcome.kind !== 'Completed') {
      throw new Error('A replay lookup must not save');
    }
    return outcome.result;
  }
}
