import {
  judgeExpenseChange,
  judgeExpenseDetailViewing,
  judgeExpenseRegistration,
  judgeExpenseViewing,
  type ExpenseChangeMembershipResult,
  type ExpenseDetailViewingMembershipResult,
  type ExpenseRegistrationMembershipResult,
  type ExpenseViewingMembershipResult,
} from '../../application/expense-membership.js';
import type { ActorSubject, Group } from '../../domain/group.js';
import {
  prepareMembershipConfirmation,
  type MembershipConfirmationDependencies,
  type MembershipConfirmationInput,
  type MembershipIntegritySignal,
  type PreparedMembershipConfirmation,
} from './membership-confirmation.js';

const DENIED_INDEX_HIT = 'ExpenseMembershipDeniedIndexHit';

/** 支出のための在籍確認で、索引行が残るのに操作者が閲覧の対象者でなかったGroupの通知。 */
export type ExpenseMembershipIntegritySignal = MembershipIntegritySignal<
  typeof DENIED_INDEX_HIT
>;

/** 在籍確認の障害。原因・入力・識別子を持たない。呼出し側はTransaction全体をrollbackする。 */
export class ExpenseMembershipUnavailable extends Error {
  constructor() {
    super('Expense membership is unavailable');
    this.name = 'ExpenseMembershipUnavailable';
  }
}

/** 支出の全用途が共有する依存。PoolとTransactionの制御を受け取らない。 */
export type ExpenseMembershipDependencies = MembershipConfirmationDependencies<
  typeof DENIED_INDEX_HIT
>;

const prepareConfirmation = <Result>(
  dependencies: ExpenseMembershipDependencies,
  input: MembershipConfirmationInput,
  judge: (group: Group, actorSubject: ActorSubject) => Result,
) =>
  prepareMembershipConfirmation(dependencies, input, {
    judge,
    signalKind: DENIED_INDEX_HIT,
    unavailable: () => new ExpenseMembershipUnavailable(),
  });

/**
 * 支出を登録してよいかを、借りたTransactionで確かめるAdapter（#383、ADR
 * `expense-registration-consistency-and-protection` §1）。Expense Recordingの
 * `ExpenseRegistrationMembershipPort`と同じ形を持ち、Compositionが両者をつなぐ。
 * GMの表への`SELECT`だけを行い、commit・rollback・接続の解放をしない。
 */
export class PostgresExpenseRegistrationMembership {
  /**
   * @param dependencies 復号、索引の用途鍵、不整合の通知先。
   */
  constructor(private readonly dependencies: ExpenseMembershipDependencies) {}

  /**
   * 鍵の処理を待つ間に接続を占有しないよう、接続を取る前に索引のdigestを求める。
   * @param input 対象のGroupと操作者。不在のGroupも障害にしない。
   * @returns Active参加者の全員を返す、登録用の在籍確認。
   * @throws ExpenseMembershipUnavailable 入力の形、鍵、digestの障害。
   */
  prepare(
    input: MembershipConfirmationInput,
  ): Promise<
    PreparedMembershipConfirmation<ExpenseRegistrationMembershipResult>
  > {
    return prepareConfirmation(
      this.dependencies,
      input,
      judgeExpenseRegistration,
    );
  }
}

/**
 * Groupの支出を見てよいかを、借りたTransactionで確かめるAdapter（#383、ADR
 * `expense-registration-consistency-and-protection` §1）。対象者はGroup概要と同じで、
 * 閲覧できるという事実だけを返す。順序とTransactionの扱いは登録用と同じ。
 */
export class PostgresExpenseViewingMembership {
  /**
   * @param dependencies 復号、索引の用途鍵、不整合の通知先。
   */
  constructor(private readonly dependencies: ExpenseMembershipDependencies) {}

  /**
   * @param input 対象のGroupと閲覧者。不在のGroupも障害にしない。
   * @returns 閲覧の可否だけを返す、参照用の在籍確認。
   * @throws ExpenseMembershipUnavailable 入力の形、鍵、digestの障害。
   */
  prepare(
    input: MembershipConfirmationInput,
  ): Promise<PreparedMembershipConfirmation<ExpenseViewingMembershipResult>> {
    return prepareConfirmation(this.dependencies, input, judgeExpenseViewing);
  }
}

/**
 * 支出の変更（訂正・取消）へ進めるかを、借りたTransactionで確かめるAdapter（#426）。順序と
 * Transactionの扱いは登録用と同じ。確認の後は、呼出し側のTransactionが終わるまで、退出・
 * Group終了の開始・Ownerの交代は確定しない。支出の行は、呼出し側がこの確認の後にLockする。
 */
export class PostgresExpenseChangeMembership {
  /**
   * @param dependencies 復号、索引の用途鍵、不整合の通知先。
   */
  constructor(private readonly dependencies: ExpenseMembershipDependencies) {}

  /**
   * @param input 対象のGroupと操作者。不在のGroupも障害にしない。
   * @returns 本人の参照・参加順と現在のOwnerかを返す、変更用の在籍確認。
   * @throws ExpenseMembershipUnavailable 入力の形、鍵、digestの障害。
   */
  prepare(
    input: MembershipConfirmationInput,
  ): Promise<PreparedMembershipConfirmation<ExpenseChangeMembershipResult>> {
    return prepareConfirmation(this.dependencies, input, judgeExpenseChange);
  }
}

/**
 * 支出1件の詳細を見てよいかを、借りたTransactionで確かめるAdapter（#426）。対象者は参照用と同じで、
 * 現在のOwnerかとGroupがActiveかを足して返す。順序とTransactionの扱いは登録用と同じ。
 */
export class PostgresExpenseDetailViewingMembership {
  /**
   * @param dependencies 復号、索引の用途鍵、不整合の通知先。
   */
  constructor(private readonly dependencies: ExpenseMembershipDependencies) {}

  /**
   * @param input 対象のGroupと閲覧者。不在のGroupも障害にしない。
   * @returns 閲覧の可否と、現在のOwnerか・GroupがActiveかを返す、詳細用の在籍確認。
   * @throws ExpenseMembershipUnavailable 入力の形、鍵、digestの障害。
   */
  prepare(
    input: MembershipConfirmationInput,
  ): Promise<
    PreparedMembershipConfirmation<ExpenseDetailViewingMembershipResult>
  > {
    return prepareConfirmation(
      this.dependencies,
      input,
      judgeExpenseDetailViewing,
    );
  }
}
