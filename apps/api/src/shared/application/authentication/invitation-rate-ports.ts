/**
 * 招待の6操作（ADR recipient-invitation-public-contract §7）。GraphQLのfield名ではなく共有認証の固定名で、
 * 発行・状態・取消・コード入力・本人Pending一覧・受諾の順に対応する。
 */
export const invitationRateOperations = Object.freeze([
  'recipient-code-issue',
  'recipient-code-inspect',
  'recipient-code-revoke',
  'recipient-code-use',
  'pending-invitation-list',
  'invitation-accept',
] as const);

/** 予約する招待操作。Serverが入口から固定し、Clientに選ばせない。 */
export type InvitationRateOperation = (typeof invitationRateOperations)[number];

/** 予約は業務Transactionと独立にcommitし、後続の拒否やrollbackで戻さない。 */
export type InvitationRateDecision =
  | Readonly<{ /** Actor別と全体の予算を予約できた。 */ status: 'allowed' }>
  | Readonly<{
      /** どちらかの予算が上限に達した。待ち時間は公開しない。 */ status: 'limited';
    }>
  | Readonly<{
      /** 設定・DB・鍵の障害、commit結果不明、中断。無制限にfallbackしない。 */ status: 'unavailable';
    }>;

/** Actor別と全体の1分固定Windowを全API instanceで共有する招待のRate。 */
export interface InvitationRate {
  /**
   * 本人性とCSRFを確認した後、業務より前に予約する。
   * @param operation 入口が固定した招待操作。
   * @param actorSubject 有効Sessionから解決したActor。保存時は専用HMACで仮名化する。
   * @param signal 任意の中断。中断後は予約したと主張しない。
   * @returns 予約、上限超過、または業務を呼ばずに封鎖する障害。
   */
  reserve(
    operation: InvitationRateOperation,
    actorSubject: string,
    signal?: AbortSignal,
  ): Promise<InvitationRateDecision>;
}
