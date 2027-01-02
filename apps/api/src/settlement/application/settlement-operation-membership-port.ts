/** 精算の操作（申請・承認・却下・取り下げ）のための在籍確認の結果。 */
export type SettlementOperationMembership =
  | Readonly<{
      /**
       * 操作者はActiveなGroupのActive参加者で、Groupの行をLockしている。精算への関与や操作の資格が
       * あることは表さない。資格が要る操作では、精算を読んだ後にUse Caseが必ず判定する。
       */
      kind: 'Confirmed';
      /** 操作者の現在のParticipant参照。再参加した人では、以前の参照と違う。 */
      participantId: string;
      /** 操作者の1以上の参加順。 */
      joinOrder: number;
      /** 操作者が、確認時点のGroupのOwnerか。 */
      isCurrentOwner: boolean;
    }>
  | Readonly<{
      /** 不在、非在籍、退出済み、Active以外のGroupのどれか。区別は返さない。 */
      kind: 'NotAvailable';
    }>;

/** 1回の操作のために、接続を取る前の準備を終えた在籍確認。 */
export interface PreparedSettlementOperationMembership<BorrowedQuery> {
  /**
   * 借りたquery能力で、Groupの行を`FOR SHARE`で固定して在籍とOwnerを確かめる。1つのTransactionで
   * 1回だけ、精算と支出の行を固定する前に呼ぶ。自分の表の`SELECT`だけを行い、能力を保持し続けない。
   * @param query 保存と同じTransactionのquery能力。commit・rollback・接続の解放を含まない。
   * @returns 操作者本人の事実、または理由を区別しない`NotAvailable`。
   * @throws Error 障害、版の不一致。呼出し側はTransaction全体をrollbackする。
   */
  confirm(query: BorrowedQuery): Promise<SettlementOperationMembership>;
}

/**
 * 精算を操作する人の在籍とOwnerかどうかを、Groupを所有するContextへ確かめるPort（ADR
 * `settlement-request-and-approval` §8）。操作者本人の事実だけを受け取り、精算の中身は渡さない。
 *
 * `BorrowedQuery`は保存のPortが貸す能力の型で、Applicationは中身を開かない。
 */
export interface SettlementOperationMembershipPort<BorrowedQuery> {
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
  ): Promise<PreparedSettlementOperationMembership<BorrowedQuery>>;
}
