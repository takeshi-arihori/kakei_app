import type { ExpenseDetailViewingMembership } from './expense-detail-viewing-membership-port.js';
import type { ExpenseRegistration } from './expense-registration-store.js';

/** 支出1件の詳細の要求。形式は検査済み。 */
export type GroupExpenseDetailReadRequest = Readonly<{
  /** 支出のGroup。小文字canonicalのUUIDv4。 */
  groupId: string;
  /** 読む支出。小文字canonicalのUUIDv4。 */
  expenseId: string;
}>;

/** 支出1件の読取の結果。障害は結果にせず、例外にする。 */
export type GroupExpenseDetailReadResult =
  | Readonly<{
      /** 閲覧を確認し、支出を読めた。 */
      kind: 'Read';
      /** 訂正・取消の全履歴を持つ現在の支出と、登録時刻。 */
      registration: ExpenseRegistration;
      /** 支出の読取と同じTransactionで確かめた、閲覧者とGroupの事実。 */
      viewer: Extract<ExpenseDetailViewingMembership, { kind: 'Confirmed' }>;
    }>
  | Readonly<{
      /** 閲覧できないか、そのGroupにない支出である。区別は返さない。 */
      kind: 'NotFound';
    }>;

/** 支出1件の詳細の読取のTransactionを所有するPort。SQLと復号はAdapterが担う。 */
export interface GroupExpenseDetailReadPort<BorrowedQuery> {
  /**
   * READ COMMITTEDのTransactionを1つ開き、`confirmViewing`で閲覧の可否を確かめてから、同じ
   * Transactionで支出を読む。確かめるまでは支出に触れない。
   * @param request 支出のGroupと支出。両方に一致する支出だけを読む。
   * @param confirmViewing Transactionの最初に1回だけ呼ぶ閲覧の確認。例外なら全体をrollbackする。
   * @returns 読めた支出と閲覧者の事実、または理由を区別しない`NotFound`。
   * @throws Error 接続・SQL・鍵の障害、`confirmViewing`の例外、または復号・検証できない支出。
   */
  read(
    request: GroupExpenseDetailReadRequest,
    confirmViewing: (
      query: BorrowedQuery,
    ) => Promise<ExpenseDetailViewingMembership>,
  ): Promise<GroupExpenseDetailReadResult>;
}
