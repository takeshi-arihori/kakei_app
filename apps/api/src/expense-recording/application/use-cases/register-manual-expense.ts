import { ExpenseInvariantViolation } from '../../domain/expense-invariant-violation.js';
import {
  GroupExpense,
  type ExpenseParticipantInput,
} from '../../domain/group-expense.js';
import type {
  ExpenseRegistrationMembership,
  ExpenseRegistrationMembershipPort,
  ExpenseRegistrationParticipant,
  PreparedExpenseRegistrationMembership,
} from '../expense-registration-membership-port.js';
import type {
  ExpenseRegistrationDecision,
  ExpenseRegistrationOperation,
  ExpenseRegistrationReplay,
  ExpenseRegistrationScope,
  ExpenseRegistrationStore,
} from '../expense-registration-store.js';

/** 手入力支出の登録のCommand。操作者以外はClientの入力で、Use Caseが検査する。 */
export type RegisterManualExpenseCommand = Readonly<{
  /** 認証で確立した登録者。Clientの申告から作らない。 */
  actorSubject: string;
  /** 登録先のGroup。小文字canonicalのUUIDv4。 */
  groupId: string;
  /** Clientが意図ごとに作り、結果不明の再試行で使い回すUUIDv4。 */
  operationId: string;
  /** YYYY-MM-DDの購入暦日。Asia/Tokyoの今日まで。 */
  occurredOn: string;
  /** 1〜2,147,483,647円の整数。 */
  amount: number;
  /** 任意の内容。省略と`null`は内容なしで、空文字は拒否する。 */
  description?: string | null;
  /** 実支払者。登録者本人でなくてもよいが、割合の対象に含むこと。 */
  payerParticipantId: string;
  /** Active参加者全員の割合。0%も明示する。並び順は意味を持たない。 */
  allocations: readonly Readonly<{
    /** 割合の対象のParticipant参照。 */
    participantId: string;
    /** 0〜100の10%刻みの割合。全員で合計100%。 */
    percentage: number;
  }>[];
}>;

/** 登録の結果。再送でも最初の登録と同じ値になる。 */
export type RegisterManualExpenseResult = Readonly<{
  /** 登録した支出のID。 */
  expenseId: string;
}>;

/** 時刻と識別子を得るための依存。 */
export type RegisterManualExpenseDependencies = Readonly<{
  /** UTCの現在時刻。発生日の上限の検査と、在籍確認の後の登録時刻に使う。 */
  now: () => Date;
  /** 信頼済みCompositionがCSPRNGによるUUIDv4を注入する。保存を決めた後に1回だけ呼ぶ。 */
  nextExpenseId: () => string;
}>;

/**
 * 登録の失敗の種類（ADR `manual-expense-public-contract` §5）。
 *
 * - `INVALID_INPUT`: 入力だけで決まる条件の違反
 * - `NOT_FOUND`: Groupの不在、非在籍、退出済み、Active以外（区別しない）
 * - `CONFLICT`: 割合の対象が、確認時点のActive参加者の全員と一致しない
 * - `OPERATION_MISMATCH`: 同じ操作IDを違う内容で使用済み
 * - `UNAVAILABLE`: 障害、またはcommitの結果不明。同じ操作IDで再試行できる
 */
export type RegisterManualExpenseApplicationErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'OPERATION_MISMATCH'
  | 'UNAVAILABLE';

const messages: Readonly<
  Record<RegisterManualExpenseApplicationErrorCode, string>
> = {
  INVALID_INPUT: 'The expense input is invalid',
  NOT_FOUND: 'The group was not found',
  CONFLICT: 'The allocations do not match the current participants',
  OPERATION_MISMATCH:
    'The operation ID was already used for a different expense',
  UNAVAILABLE: 'The expense registration is unavailable',
};

/** 登録の失敗。messageは固定で、入力値・識別子・元の例外を含めない。 */
export class RegisterManualExpenseApplicationError extends Error {
  /**
   * @param code 失敗の種類。messageもこの値だけで決まる。
   */
  constructor(readonly code: RegisterManualExpenseApplicationErrorCode) {
    super(messages[code]);
    this.name = 'RegisterManualExpenseApplicationError';
  }
}

/** Transactionの中で決まる結果。障害は例外で表す。 */
type Settlement =
  | Readonly<{ kind: 'Registered'; expenseId: string }>
  | Readonly<{
      kind: 'Refused';
      code: 'NOT_FOUND' | 'CONFLICT' | 'OPERATION_MISMATCH';
    }>;

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** GraphQL `Int`の上限。Domainの安全な整数の制限より狭い、公開契約の上限。 */
const MAX_AMOUNT = 2_147_483_647;
/** Asia/Tokyoは夏時間を持たず、常にUTC+9時間。 */
const TOKYO_OFFSET_MS = 9 * 60 * 60 * 1000;

const tokyoDateOf = (instant: Date): string =>
  new Date(instant.getTime() + TOKYO_OFFSET_MS).toISOString().slice(0, 10);

const settledReplay = (
  replay: ExpenseRegistrationReplay,
): Settlement | null => {
  switch (replay.kind) {
    case 'Missing':
      return null;
    case 'Replayed':
      return { kind: 'Registered', expenseId: replay.expenseId };
    case 'Mismatch':
      return { kind: 'Refused', code: 'OPERATION_MISMATCH' };
  }
};

const rollback = (
  result: Settlement,
): ExpenseRegistrationDecision<Settlement> => ({ kind: 'Rollback', result });

/**
 * Active参加者が手入力の支出を登録するUse Case（ADR
 * `expense-registration-consistency-and-protection` §2）。
 *
 * 入力検査 → 再送照合 → 在籍確認1回 → 再送の再照合 → 在籍の判定 → 参加者の照合 → 登録時刻 →
 * Domain → 保存、の順に進む。在籍確認の後にもう一度再送を照合するのは、Groupの行のLockを待つ間に
 * 同じ操作が確定した場合を拾うためである。在籍確認の共有Lockどうしは並行するので、それでも
 * すり抜けた同時実行は、locatorの一意制約で1件だけを確定させる。
 */
export class RegisterManualExpenseService<BorrowedQuery> {
  /**
   * @param store Transactionを所有する保存のPort。
   * @param membership Groupを所有するContextが応える在籍確認のPort。
   * @param dependencies 時刻と支出IDの生成。
   */
  constructor(
    private readonly store: ExpenseRegistrationStore<BorrowedQuery>,
    private readonly membership: ExpenseRegistrationMembershipPort<BorrowedQuery>,
    private readonly dependencies: RegisterManualExpenseDependencies,
  ) {}

  /**
   * @param command 登録者、登録先、操作ID、支出の内容。
   * @returns 登録した支出のID。同じ操作の再送では、最初に登録した支出のID。
   * @throws RegisterManualExpenseApplicationError 入力の違反（I/Oの前）、在籍を確認できない、
   *   参加者の不一致、操作IDの使い回し、障害。元の例外は原因として保持しない。
   */
  async register(
    command: RegisterManualExpenseCommand,
  ): Promise<RegisterManualExpenseResult> {
    let settlement: Settlement;
    try {
      const operation = this.validate(command);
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
      throw error instanceof RegisterManualExpenseApplicationError
        ? error
        : new RegisterManualExpenseApplicationError('UNAVAILABLE');
    }
    if (settlement.kind === 'Refused') {
      throw new RegisterManualExpenseApplicationError(settlement.code);
    }
    return Object.freeze({ expenseId: settlement.expenseId });
  }

  /**
   * 入力だけで決まる条件をすべて確かめ、以後の処理が使う値を複製して固定する。
   * 割合・内容・暦日のRuleはDomainに任せ、ここへ複製しない。
   */
  private validate(
    command: RegisterManualExpenseCommand,
  ): ExpenseRegistrationOperation {
    const operation: ExpenseRegistrationOperation = {
      groupId: command.groupId,
      actorSubject: command.actorSubject,
      operationId: command.operationId,
      content: {
        occurredOn: command.occurredOn,
        amount: command.amount,
        description: command.description ?? null,
        payerParticipantId: command.payerParticipantId,
        allocations: command.allocations
          .map(({ participantId, percentage }) => ({
            participantId,
            percentage,
          }))
          .sort((left, right) =>
            left.participantId < right.participantId ? -1 : 1,
          ),
      },
    };
    const { content } = operation;
    if (
      !UUID_V4.test(operation.groupId) ||
      !UUID_V4.test(operation.operationId) ||
      !Number.isInteger(content.amount) ||
      content.amount < 1 ||
      content.amount > MAX_AMOUNT
    ) {
      throw new RegisterManualExpenseApplicationError('INVALID_INPUT');
    }
    try {
      // 参加順は在籍確認まで分からないので、可否に影響しない仮の順と仮のIDで検査だけを行う。
      this.createExpense(
        operation,
        operation.operationId,
        content.allocations.map((allocation, index) => ({
          ...allocation,
          joinOrder: index + 1,
        })),
      );
    } catch (error) {
      if (error instanceof ExpenseInvariantViolation) {
        throw new RegisterManualExpenseApplicationError('INVALID_INPUT');
      }
      throw error;
    }
    // どちらも検査済みのYYYY-MM-DDなので、文字列の順が暦日の順になる。
    if (content.occurredOn > tokyoDateOf(this.dependencies.now())) {
      throw new RegisterManualExpenseApplicationError('INVALID_INPUT');
    }
    return operation;
  }

  private async decide(
    operation: ExpenseRegistrationOperation,
    membership: PreparedExpenseRegistrationMembership<BorrowedQuery>,
    scope: ExpenseRegistrationScope<BorrowedQuery>,
  ): Promise<ExpenseRegistrationDecision<Settlement>> {
    const before = settledReplay(await scope.findReplay());
    if (before !== null) return rollback(before);

    const confirmation = await membership.confirm(scope.query);
    // 在籍の判定より先に見る。確定済みの操作は、待つ間に退出していても同じ結果を返す。
    const after = settledReplay(await scope.findReplay());
    if (after !== null) return rollback(after);

    if (confirmation.kind === 'NotAvailable') {
      return rollback({ kind: 'Refused', code: 'NOT_FOUND' });
    }
    const participants = this.matchParticipants(operation, confirmation);
    if (participants === null) {
      return rollback({ kind: 'Refused', code: 'CONFLICT' });
    }

    const registeredAt = this.dependencies.now().toISOString();
    const expense = this.createExpense(
      operation,
      this.dependencies.nextExpenseId(),
      participants,
    );
    return {
      kind: 'Commit',
      registration: { expense, registeredAt },
      result: { kind: 'Registered', expenseId: expense.id.value },
    };
  }

  /**
   * 割合の対象が、確認したActive参加者の全員と過不足なく一致するかを調べる。
   * @returns 確認した参加順を付けた割合。一致しなければ`null`。
   * @throws Error 確認の結果が1〜4人でないか、重複している。利用者の競合ではなくPortの契約違反である。
   */
  private matchParticipants(
    operation: ExpenseRegistrationOperation,
    confirmation: Extract<ExpenseRegistrationMembership, { kind: 'Confirmed' }>,
  ): readonly ExpenseParticipantInput[] | null {
    const confirmed = new Map<string, ExpenseRegistrationParticipant>(
      confirmation.participants.map((p) => [p.participantId, p]),
    );
    if (
      confirmed.size !== confirmation.participants.length ||
      confirmed.size < 1 ||
      confirmed.size > 4
    ) {
      throw new Error('Confirmed participants must be 1 to 4 and unique');
    }
    const { allocations } = operation.content;
    if (allocations.length !== confirmed.size) return null;
    const matched: ExpenseParticipantInput[] = [];
    for (const { participantId, percentage } of allocations) {
      const participant = confirmed.get(participantId);
      if (participant === undefined) return null;
      matched.push({
        participantId,
        percentage,
        joinOrder: participant.joinOrder,
      });
    }
    return matched;
  }

  private createExpense(
    operation: ExpenseRegistrationOperation,
    id: string,
    participants: readonly ExpenseParticipantInput[],
  ): GroupExpense {
    const { content } = operation;
    return GroupExpense.register({
      id,
      groupId: operation.groupId,
      sourceOwnerSubject: operation.actorSubject,
      occurredOn: content.occurredOn,
      amount: content.amount,
      description: content.description,
      payerParticipantId: content.payerParticipantId,
      participants,
    });
  }

  /**
   * 一意制約で負けた後に、新しいTransactionで先行した操作の結果を読む。
   * 在籍確認と保存はやり直さない。
   */
  private async settleAfterLosing(
    operation: ExpenseRegistrationOperation,
  ): Promise<Settlement> {
    const outcome = await this.store.transact<Settlement>(
      operation,
      async (scope) => {
        const settled = settledReplay(await scope.findReplay());
        if (settled === null) {
          throw new Error('The winning registration was not found');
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
