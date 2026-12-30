/** 支出の変更（訂正・取消）のための在籍確認の結果。 */
export type ExpenseChangeMembership =
  | Readonly<{
      /**
       * 操作者はActiveなGroupのActive参加者で、Groupの行をLockしている。支出を変更する資格が
       * あることは表さない。資格は、支出の登録者かどうかと合わせて判定する。
       */
      kind: 'Confirmed';
      /** 操作者の現在のParticipant参照。履歴に残す。再参加した人では、以前の参照と違う。 */
      participantId: string;
      /** 操作者の1以上の参加順。履歴に残す。 */
      joinOrder: number;
      /** 操作者が、確認時点のGroupのOwnerか。 */
      isCurrentOwner: boolean;
    }>
  | Readonly<{
      /** 不在、非在籍、退出済み、Active以外のGroupのどれか。区別は返さない。 */
      kind: 'NotAvailable';
    }>;

/** 1回の変更のために、接続を取る前の準備を終えた在籍確認。 */
export interface PreparedExpenseChangeMembership<BorrowedQuery> {
  /**
   * 借りたquery能力で、Groupの行を`FOR SHARE`で固定して在籍とOwnerを確かめる。1つのTransactionで
   * 1回だけ、支出の行を固定する前に呼ぶ。自分の表の`SELECT`だけを行い、能力を保持し続けない。
   * @param query 保存と同じTransactionのquery能力。commit・rollback・接続の解放を含まない。
   * @returns 操作者本人の事実、または理由を区別しない`NotAvailable`。
   * @throws Error 障害、版の不一致。呼出し側はTransaction全体をrollbackする。
   */
  confirm(query: BorrowedQuery): Promise<ExpenseChangeMembership>;
}

/**
 * 支出を変更する人の在籍とOwnerかどうかを、Groupを所有するContextへ確かめるPort（ADR
 * `manual-expense-correction-and-cancellation` §5・§6）。操作者本人の事実だけを受け取り、
 * 支出の内容や登録者は渡さない。
 *
 * `BorrowedQuery`は保存のPortが貸す能力の型で、Applicationは中身を開かない。
 */
export interface ExpenseChangeMembershipPort<BorrowedQuery> {
  /**
   * 索引の照会に使うdigestなどを、業務接続を取る前に用意する。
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
  ): Promise<PreparedExpenseChangeMembership<BorrowedQuery>>;
}
