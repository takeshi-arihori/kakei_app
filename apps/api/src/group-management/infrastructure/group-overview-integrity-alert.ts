import type { GroupOverviewIntegrityAlertPort } from '../application/group-overview-read-port.js';

/**
 * Group概要で、索引行が残るのに再認可で否となったGroupの通知。Actor、Group本文、鍵版、
 * digestは含めない。`groupId`はRandom UUIDで、索引の不整合を調べる運用者が対象Groupを
 * 特定するためだけに渡す。一覧（`MyGroupListDeniedIndexHit`）と種類を分け、経路を区別できる
 * ようにする。
 */
export type GroupOverviewIntegritySignal = Readonly<{
  /** 固定の種別。Group概要の経路で起きた索引の不整合を示す。 */
  kind: 'GroupOverviewDeniedIndexHit';
  /** 不整合のあったGroupのID（Random UUID）。Actorやdigestは含めない。 */
  groupId: string;
}>;

/**
 * `GroupOverviewIntegrityAlertPort`を、Compositionが渡す通知先へ適合する（#358）。
 * 通知先の失敗は握り潰さない。Use Caseが概要全体を`UNAVAILABLE`にする（GO-FAIL-3）。
 * @param sink 監視・Logへの通知先。同期・非同期のどちらでもよい。
 * @returns 固定の種別`GroupOverviewDeniedIndexHit`と`groupId`だけを通知先へ渡し、通知先の失敗を
 *   rejectで伝えるAlert Port。
 */
export const createGroupOverviewIntegrityAlert = (
  sink: (signal: GroupOverviewIntegritySignal) => void | Promise<void>,
): GroupOverviewIntegrityAlertPort => ({
  async reportDeniedIndexHit({ groupId }) {
    await sink(
      Object.freeze({
        kind: 'GroupOverviewDeniedIndexHit',
        groupId: groupId.value,
      }),
    );
  },
});
