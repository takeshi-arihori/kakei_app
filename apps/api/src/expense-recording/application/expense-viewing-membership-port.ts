/** 支出を見てよいかの確認の結果。参加者の情報は含まない。 */
export type ExpenseViewingMembership =
  | Readonly<{
      /** 閲覧者はGroup概要と同じ対象者（Active参加者。Archivedは終了時のOwnerだけ）である。 */
      kind: 'Confirmed';
    }>
  | Readonly<{
      /** 不在のGroupか、閲覧の対象者でない。区別は返さない。 */
      kind: 'NotAvailable';
    }>;

/** 1回の読取のために、接続を取る前の準備を終えた在籍確認。 */
export interface PreparedExpenseViewingMembership<BorrowedQuery> {
  /**
   * 借りたquery能力で、閲覧の可否を確かめる。1つのTransactionで1回だけ呼ぶ。自分の表の`SELECT`だけを
   * 行い、能力を保持し続けない。
   * @param query 支出の読取と同じTransactionのquery能力。commit・rollback・接続の解放を含まない。
   * @returns 閲覧できる事実、または理由を区別しない`NotAvailable`。
   * @throws Error 障害、版の不一致。呼出し側はTransaction全体をrollbackする。
   */
  confirm(query: BorrowedQuery): Promise<ExpenseViewingMembership>;
}

/**
 * Groupの支出を見てよいかを、Groupを所有するContextへ確かめるPort（ADR
 * `expense-registration-consistency-and-protection` §1の参照用）。登録用のPortと違い、閲覧の可否
 * だけを受け取る。一覧の参加者番号は、支出に保存した登録時の値から作るためである。
 *
 * `BorrowedQuery`は読取のPortが貸す能力の型で、Applicationは中身を開かない。
 */
export interface ExpenseViewingMembershipPort<BorrowedQuery> {
  /**
   * 索引の照会に使うdigestなどを、業務接続を取る前に用意する。
   * @param input 対象のGroupと、認証で確立した閲覧者。
   * @returns Transactionの中で1回だけ使う在籍確認。Groupが不在でも例外にせず、`confirm`が
   *   `NotAvailable`を返す。例外にすると、Groupの有無が利用者に分かる。
   * @throws Error Groupの有無によらない、鍵などの障害。
   */
  prepare(
    input: Readonly<{
      /** 小文字canonicalのUUIDv4。 */
      groupId: string;
      /** Clientの申告から作らない、信頼済みの閲覧者。 */
      actorSubject: string;
    }>,
  ): Promise<PreparedExpenseViewingMembership<BorrowedQuery>>;
}
