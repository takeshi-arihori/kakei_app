import {
  EXPENSE_MEMBERSHIP_NOT_AVAILABLE,
  judgeExpenseChange,
  judgeExpenseDetailViewing,
  judgeExpenseRegistration,
  judgeExpenseViewing,
  type ExpenseChangeMembershipResult,
  type ExpenseDetailViewingMembershipResult,
  type ExpenseRegistrationMembershipResult,
  type ExpenseViewingMembershipResult,
} from '../../application/expense-membership.js';
import type { GroupPolicyDigestPort } from '../../application/group-policy-digest.js';
import { viewerParticipantOf } from '../../application/use-cases/group-viewer-summary.js';
import { ActorSubject, GroupId, type Group } from '../../domain/group.js';
import {
  readAccessIndexedGroup,
  type AccessIndexedGroupDecryption,
} from './access-indexed-group-read.js';
import { prepareGroupActorAccessIndexLookup } from './group-actor-access-index.js';
import type { GroupSqlQuery } from './group-storage-contracts.js';

/**
 * 在籍確認で、索引行が残るのに操作者が閲覧の対象者でなかったGroupの通知。Actor、digest、
 * Group本文、用途は含めない。
 */
export type ExpenseMembershipIntegritySignal = Readonly<{
  /** 固定の種別。支出のための在籍確認で起きた索引の不整合を示す。 */
  kind: 'ExpenseMembershipDeniedIndexHit';
  /** 不整合のあったGroupのID（Random UUID）。 */
  groupId: string;
}>;

/** 在籍確認の障害。原因・入力・識別子を持たない。呼出し側はTransaction全体をrollbackする。 */
export class ExpenseMembershipUnavailable extends Error {
  constructor() {
    super('Expense membership is unavailable');
    this.name = 'ExpenseMembershipUnavailable';
  }
}

/** 全用途の在籍確認が共有する依存。PoolとTransactionの制御を受け取らない。 */
export type ExpenseMembershipDependencies = AccessIndexedGroupDecryption &
  Readonly<{
    /**
     * 書込と同じGroup単位の用途鍵。現行版のdigestだけで照会する。不在のGroupにも同じように
     * digestを返すこと。失敗させると、Groupの有無が障害として利用者に分かる。
     */
    accessIndexDigests: Pick<GroupPolicyDigestPort, 'digest'>;
    /**
     * 索引の不整合の通知先。呼出し側のTransactionとLockの中で完了を待つので、短時間で終えること。
     * 失敗すると在籍確認全体を障害にする。
     */
    onDeniedIndexHit: (
      signal: ExpenseMembershipIntegritySignal,
    ) => void | Promise<void>;
  }>;

/** 在籍確認の対象。 */
export type ExpenseMembershipInput = Readonly<{
  /** 小文字canonicalのUUID。 */
  groupId: string;
  /** 認証で確立した操作者・閲覧者。Clientの申告から作らない。 */
  actorSubject: string;
}>;

/** 接続を取る前の準備を終えた在籍確認。 */
export type PreparedExpenseMembership<Result> = Readonly<{
  /**
   * 借りたquery能力で、索引照会 → Group行の`FOR SHARE` → 索引の再照合 → 復号 → 判断を行う。
   * 1つのTransactionで1回だけ呼ぶ。Lockは呼出し側のTransactionが終わるまで残る。
   * @param query 呼出し側が開始したREAD COMMITTEDのTransactionのquery能力。保持し続けない。
   * @returns 在籍の判断、または理由を区別しない`NotAvailable`。
   * @throws ExpenseMembershipUnavailable SQL・Lock・復号・版の不一致・通知先の障害。
   */
  confirm(query: GroupSqlQuery): Promise<Result>;
}>;

const orUnavailable = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch {
    // SQL・鍵・通知先の例外は、入力や識別子を含みうるので引き継がない。
    throw new ExpenseMembershipUnavailable();
  }
};

const prepareConfirmation = <Result>(
  dependencies: ExpenseMembershipDependencies,
  input: ExpenseMembershipInput,
  judge: (group: Group, actorSubject: ActorSubject) => Result,
): Promise<
  PreparedExpenseMembership<Result | typeof EXPENSE_MEMBERSHIP_NOT_AVAILABLE>
> =>
  orUnavailable(async () => {
    const groupId = GroupId.from(input.groupId);
    const actorSubject = ActorSubject.from(input.actorSubject);
    const lookup = await prepareGroupActorAccessIndexLookup(
      dependencies.accessIndexDigests,
      groupId,
      actorSubject,
    );
    return Object.freeze({
      confirm: (query: GroupSqlQuery) =>
        orUnavailable(async () => {
          const loaded = await readAccessIndexedGroup(
            query,
            groupId,
            lookup,
            dependencies,
          );
          if (loaded === null) {
            return EXPENSE_MEMBERSHIP_NOT_AVAILABLE;
          }
          // 索引に載る条件はGroup概要の対象者と同じ。満たさないのに行が残るときだけが不整合で、
          // Closing中のActive参加者の登録を断るのは正常である。
          if (viewerParticipantOf(loaded.group, actorSubject) === null) {
            await dependencies.onDeniedIndexHit(
              Object.freeze({
                kind: 'ExpenseMembershipDeniedIndexHit',
                groupId: groupId.value,
              }),
            );
          }
          return judge(loaded.group, actorSubject);
        }),
    });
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
    input: ExpenseMembershipInput,
  ): Promise<PreparedExpenseMembership<ExpenseRegistrationMembershipResult>> {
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
    input: ExpenseMembershipInput,
  ): Promise<PreparedExpenseMembership<ExpenseViewingMembershipResult>> {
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
    input: ExpenseMembershipInput,
  ): Promise<PreparedExpenseMembership<ExpenseChangeMembershipResult>> {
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
    input: ExpenseMembershipInput,
  ): Promise<PreparedExpenseMembership<ExpenseDetailViewingMembershipResult>> {
    return prepareConfirmation(
      this.dependencies,
      input,
      judgeExpenseDetailViewing,
    );
  }
}
