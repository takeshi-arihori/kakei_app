import type { MyPendingInvitationListIntegrityAlertPort } from '../application/my-pending-invitation-list-read-port.js';

/**
 * 宛先索引にhitしたが再認可で否となったGroupの通知。宛先のActor、Invitation、Group本文、
 * 鍵版、digestは含めない。
 */
export type MyPendingInvitationListIntegritySignal = Readonly<{
  /** 本人Pending一覧の索引不整合を表す固定の種別。 */
  kind: 'MyPendingInvitationListDeniedIndexHit';
  /** 索引の不整合を調べる運用者が対象Groupを特定するためだけのRandom UUID。 */
  groupId: string;
}>;

/**
 * `MyPendingInvitationListIntegrityAlertPort`を、Compositionが渡す通知先へ適合する（#352）。
 * 通知先の失敗は握り潰さない。Use Caseが一覧全体を`UNAVAILABLE`にする。
 * @param sink 監視・Logへの通知先。同期・非同期のどちらでもよい。
 * @returns 固定の種別と`groupId`だけを通知先へ渡すAlert Port。
 */
export const createMyPendingInvitationListIntegrityAlert = (
  sink: (
    signal: MyPendingInvitationListIntegritySignal,
  ) => void | Promise<void>,
): MyPendingInvitationListIntegrityAlertPort => ({
  async reportDeniedIndexHit({ groupId }) {
    await sink(
      Object.freeze({
        kind: 'MyPendingInvitationListDeniedIndexHit',
        groupId: groupId.value,
      }),
    );
  },
});
