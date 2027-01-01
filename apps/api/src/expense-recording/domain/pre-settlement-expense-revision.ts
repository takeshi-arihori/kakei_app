import type { GroupExpenseSnapshot } from './group-expense.js';

/** 1件の支出で受け付ける精算前の訂正の回数。取消は、この上限の後もできる。 */
export const MAX_PRE_SETTLEMENT_CORRECTIONS = 50;

/** Applicationが在籍確認で得た、操作者の事実。この値だけでは現在の認可の証拠にならない。 */
export type PreSettlementRevisionActor = {
  /** 本人性を確立済みの安定した識別子。登録者かどうかはこの値で判定する。 */
  readonly subject: string;
  /** 操作した時点の参加者。再参加で変わるので、資格の判定には使わない。 */
  readonly participantId: string;
  /** 操作した時点の参加者番号。 */
  readonly joinOrder: number;
  /** 同じ判断点で、支出が属するGroupの現在のOwnerか。`true`だけをOwnerとして扱う。 */
  readonly isCurrentOwner: boolean;
};

/** 精算前の支出に、ある人ができる操作。版・理由・内容の条件は含まない。 */
export type PreSettlementOptions = {
  /** 訂正できるか。上限に達した支出では`false`。 */
  readonly canCorrect: boolean;
  /** 取り消せるか。 */
  readonly canCancel: boolean;
};

/** 精算前の取消。手入力の支出で、まだ精算の対象でないことはApplicationが保証する。 */
export type CancelExpenseBeforeSettlement = {
  /** 操作者が見ていた支出の版。 */
  readonly expectedVersion: number;
  /** 操作者の事実。 */
  readonly actor: PreSettlementRevisionActor;
  /** 信頼するCallerの時計による操作時刻。 */
  readonly at: Date;
  /** 任意の理由。省略は`null`で、条件は「内容」と同じ。LogやErrorへ出さない。 */
  readonly reason: string | null;
};

/** 精算前の訂正。変えない項目も含め、訂正後の全項目を渡す。前提は取消と同じ。 */
export type CorrectExpenseBeforeSettlement = CancelExpenseBeforeSettlement & {
  /** 訂正後の購入暦日。今日までかどうかはApplicationが確かめる。 */
  readonly occurredOn: string;
  /** 訂正後のJPY整数額。手入力の下限（1円）はApplicationが確かめる。 */
  readonly amount: number;
  /** 訂正後の内容。内容なしは`null`。 */
  readonly description: string | null;
  /** 訂正後の実支払者。登録時の参加者に限る。 */
  readonly payerParticipantId: string;
  /** 登録時の参加者全員の割合。0%も明示する。並び順は問わない。 */
  readonly percentages: readonly {
    /** 登録時のParticipant参照。 */
    readonly participantId: string;
    /** 訂正後の10%刻みの割合。 */
    readonly percentage: number;
  }[];
};

/** 精算前の訂正または取消の、変更できない記録。公開・保存のSchemaではない。 */
export type PreSettlementExpenseRevision = {
  /** 操作の種別。取消の後に記録は増えない。 */
  readonly kind: 'Corrected' | 'Cancelled';
  /** 操作者の安定した識別子。公開もLogへの出力もしない。 */
  readonly actorSubject: string;
  /** 操作した時点の参加者。 */
  readonly actorParticipantId: string;
  /** 操作した時点の参加者番号。 */
  readonly actorJoinOrder: number;
  /** 操作時刻（UTC、ISO 8601）。版の順と一致するとは限らない。 */
  readonly at: string;
  /** 入力のままの理由。付けなかった場合は`null`。 */
  readonly reason: string | null;
  /** 操作の直前の版。 */
  readonly previousVersion: number;
  /** 操作で進んだ版。 */
  readonly version: number;
  /** 操作の直前の全事実。 */
  readonly before: GroupExpenseSnapshot;
  /** 操作の後の全事実。取消では直前と同じ。 */
  readonly after: GroupExpenseSnapshot;
};
