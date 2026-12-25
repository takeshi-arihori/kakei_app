/** 確認時点でActiveな参加者の事実。支出の登録時の参加者として固定する。 */
export type ExpenseRegistrationParticipant = Readonly<{
  /** 再参加で再利用しないParticipant参照。 */
  participantId: string;
  /** Group Managementが付与した1以上の一意な参加順。端数の配賦に使う。 */
  joinOrder: number;
}>;

/** 登録のための在籍確認の結果。 */
export type ExpenseRegistrationMembership =
  | Readonly<{
      /** 操作者はActiveなGroupのActive参加者で、Groupの行をLockしている。 */
      kind: 'Confirmed';
      /** 確認時点のActive参加者の全員（操作者を含む1〜4人）。 */
      participants: readonly ExpenseRegistrationParticipant[];
    }>
  | Readonly<{
      /** 不在、非在籍、退出済み、Active以外のGroupのどれか。区別は返さない。 */
      kind: 'NotAvailable';
    }>;

/** 1回の登録のために、接続を取る前の準備を終えた在籍確認。 */
export interface PreparedExpenseRegistrationMembership<BorrowedQuery> {
  /**
   * 借りたquery能力で、索引照会 → Group行の`FOR SHARE` → 索引の再照合 → 復号 → Active確認を行う。
   * 1つのTransactionで1回だけ呼ぶ。自分の表の`SELECT`だけを行い、能力を保持し続けない。
   * @param query 保存と同じTransactionのquery能力。commit・rollback・接続の解放を含まない。
   * @returns 確認できた参加者の全員、または理由を区別しない`NotAvailable`。
   * @throws Error 障害、版の不一致。呼出し側はTransaction全体をrollbackする。
   */
  confirm(query: BorrowedQuery): Promise<ExpenseRegistrationMembership>;
}

/**
 * 支出を登録してよいかを、Groupを所有するContextへ確かめるPort（ADR
 * `expense-registration-consistency-and-protection` §1・§2）。必要な事実をExpense Recordingが
 * 定義し、Group Managementの表・型・Lockの詳細には依存しない。再送の有無は渡さない。
 *
 * `BorrowedQuery`は保存のPortが貸す能力の型で、具体的な形はInfrastructureとCompositionが決める。
 * Applicationは中身を開かない。
 */
export interface ExpenseRegistrationMembershipPort<BorrowedQuery> {
  /**
   * 索引の照会に使うdigestなどを、業務接続を取る前に用意する。鍵の処理を待つ間に接続を占有しない。
   * @param input 対象のGroupと、認証で確立した操作者。
   * @returns Transactionの中で1回だけ使う在籍確認。Groupが不在でも例外にせず、`confirm`が
   *   `NotAvailable`を返す。例外にすると、Groupの有無が利用者に分かる。
   * @throws Error Groupの有無によらない、鍵などの障害。
   */
  prepare(
    input: Readonly<{
      /** 小文字canonicalのUUIDv4。 */
      groupId: string;
      /** Clientの申告から作らない、信頼済みの操作者。 */
      actorSubject: string;
    }>,
  ): Promise<PreparedExpenseRegistrationMembership<BorrowedQuery>>;
}
