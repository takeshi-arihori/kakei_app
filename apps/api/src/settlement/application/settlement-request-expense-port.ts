import type { SnapshotExpenseFact } from '../domain/value-objects/settlement-snapshot-content.js';

/** 申請のために行を固定して読んだ、選ばれた支出の現在の事実。 */
export type SettlementRequestExpense = SnapshotExpenseFact &
  Readonly<{
    /**
     * 新しい精算の対象にできるか。取消済み、精算中、精算済み、回数の上限に達した支出ではfalse。
     * 理由は区別しない。版の一致は含まず、Use Caseが`version`と比べる。
     */
    canBeSettled: boolean;
  }>;

/** 支出を所有するContextが、支出の履歴に残す申請の事実。 */
export type SettlementStartFact = Readonly<{
  /** 新しい精算のID。 */
  settlementId: string;
  /** 申請の時刻。 */
  at: Date;
}>;

/**
 * 行を固定した、選ばれた支出の全件。どちらかの変更を1回だけ呼ぶ。変更は借りたTransactionの中に
 * 留まり、精算の保存と一緒に確定するか、一緒に消える。
 */
export interface LockedSettlementRequestExpenses {
  /** 選ばれた支出の全件。順序は決めない。 */
  readonly expenses: readonly SettlementRequestExpense[];
  /**
   * 全件を精算中にする。
   * @param fact 対象にする精算と、申請の時刻。
   * @throws Error 障害、または固定した支出が期待した状態でない。競合ではない。
   */
  startSettlement(fact: SettlementStartFact): Promise<void>;
  /**
   * 申請と同時に終わる精算のために、全件を精算中を経ずに精算済みにする。
   * @param fact 終わらせた精算と、申請の時刻。
   * @throws Error `startSettlement`と同じ。
   */
  settleAtOnce(fact: SettlementStartFact): Promise<void>;
}

/**
 * 申請で選んだ支出を、支出を所有するContextに固定・読取・変更してもらうPort（ADR
 * `settlement-request-and-approval` §8）。相手は支出の表だけに触れ、commitとrollbackをしない。
 * 申請者には支出の登録者である必要がないので、操作者は渡さない。
 */
export interface SettlementRequestExpensePort<BorrowedQuery> {
  /**
   * 選ばれた支出の行を、IDの昇順に`FOR UPDATE`で固定して読む。在籍確認でGroupの行を固定した後に、
   * 1つのTransactionで1回だけ呼ぶ。
   * @param query 保存と同じTransactionのquery能力。
   * @param selection 認可したGroupと、昇順で重複のない1〜100件の支出のID。
   * @returns 固定した支出の全件。1件でもそのGroupになければ`null`で、どの支出か、別のGroupに
   *   あるかは区別しない。
   * @throws Error 接続・鍵の障害、Lock timeout、復号・検証できない保存値。
   */
  lock(
    query: BorrowedQuery,
    selection: Readonly<{
      /** 在籍を確かめたGroup。 */
      groupId: string;
      /** 選ばれた支出のID。 */
      expenseIds: readonly string[];
    }>,
  ): Promise<LockedSettlementRequestExpenses | null>;
}
