import type { ExpenseRegistration } from './expense-registration-store.js';
import type { ExpenseViewingMembership } from './expense-viewing-membership-port.js';

/** 一覧の1ページの要求。形式は検査済み。 */
export type GroupExpenseListReadRequest = Readonly<{
  /** 読むGroup。小文字canonicalのUUIDv4。 */
  groupId: string;
  /** この支出の次から読む。先頭から読むときは`null`。 */
  after: string | null;
  /** 返す最大件数。 */
  limit: number;
}>;

/** 1ページの読取の結果。障害は結果にせず、例外にする。 */
export type GroupExpenseListReadResult =
  | Readonly<{
      /** 要求したページのすべてを読めた。 */
      kind: 'Read';
      /** 登録の新しい順（同時刻は支出IDの昇順）の登録事実。 */
      registrations: readonly ExpenseRegistration[];
      /** この後にも支出があるか。 */
      hasMore: boolean;
    }>
  | Readonly<{
      /** 閲覧を確認できなかった。支出も`after`も調べていない。 */
      kind: 'NotViewable';
    }>
  | Readonly<{
      /** `after`がこのGroupの支出でない。別のGroupの支出か不在かは区別しない。 */
      kind: 'AfterNotFound';
    }>;

/** 支出の一覧の読取のTransactionを所有するPort。SQLと復号はAdapterが担う。 */
export interface GroupExpenseListReadPort<BorrowedQuery> {
  /**
   * READ COMMITTEDのTransactionを1つ開き、`confirmViewing`で閲覧の可否を確かめてから、同じ
   * Transactionで`after`と支出を読む。確かめるまでは支出に触れない。
   * @param request 読むGroup、位置、件数。
   * @param confirmViewing Transactionの最初に1回だけ呼ぶ閲覧の確認。例外なら全体をrollbackする。
   * @returns 読めたページ、閲覧の否、または`after`の不一致。
   * @throws Error 接続・SQL・鍵の障害、`confirmViewing`の例外、または1件でも復号・検証できない
   *   支出。読めた分だけを返すことはない。
   */
  read(
    request: GroupExpenseListReadRequest,
    confirmViewing: (query: BorrowedQuery) => Promise<ExpenseViewingMembership>,
  ): Promise<GroupExpenseListReadResult>;
}
