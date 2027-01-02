/** 1件の支出が精算の対象になれる回数。達した支出も、訂正と取消はできる。 */
export const MAX_SETTLEMENT_STARTS = 50;

/** 支出がいま精算とどう関わっているか。最後の出来事から求める。 */
export type ExpenseSettlementState =
  | {
      /** 一度も対象になっていないか、対象から外れた。 */
      readonly status: 'Unsettled';
    }
  | {
      /** 精算の対象として固定されているか、精算が終わった。どちらも内容を変えられない。 */
      readonly status: 'InSettlement' | 'Settled';
      /** 対象にしている、または終わらせた精算。 */
      readonly caseId: string;
    };

/** 精算中の支出を、外すか終える操作。精算の側の資格と状態はSettlementが確かめる。 */
export type ResolveExpenseSettlement = {
  /** 操作する精算のID。小文字canonicalのUUIDで、いまの精算と一致すること。 */
  readonly caseId: string;
  /** 信頼するCallerの時計による操作時刻。 */
  readonly at: Date;
};

/** 未精算の支出を精算の対象にする操作。 */
export type StartExpenseSettlement = ResolveExpenseSettlement & {
  /** 申請した人が見ていた支出の版。 */
  readonly expectedVersion: number;
};

/** 精算についての出来事の、変更できない記録。支出の内容は変わらないので持たない。 */
export type ExpenseSettlementEvent = {
  /** 対象になった、外れた、終わった。申請と同時に終わった場合は、`Completed`の1件だけになる。 */
  readonly kind: 'Started' | 'Released' | 'Completed';
  /** この出来事で進んだ版。訂正・取消の記録と番号を共有し、重ならない。 */
  readonly version: number;
  /** 操作時刻（UTC、ISO 8601）。版の順と一致するとは限らない。 */
  readonly at: string;
  /** どの精算の出来事か。参加者へ公開しない。 */
  readonly caseId: string;
};
