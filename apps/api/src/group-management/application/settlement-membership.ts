import type { ActorSubject, Group } from '../domain/group.js';
import {
  isCurrentOwner,
  MEMBERSHIP_NOT_AVAILABLE,
  type MembershipNotAvailable,
} from './membership-judgment.js';
import { viewerParticipantOf } from './use-cases/group-viewer-summary.js';

/**
 * 精算の操作（申請・承認・却下・取り下げ）のための在籍の判断。本人の事実だけを返す。精算への関与と
 * 操作の資格は、精算を所有する呼出し側が判定する。Settlementとは型を共有しない。
 */
export type SettlementOperationMembershipResult =
  | Readonly<{
      /** 操作者はActiveなGroupのActive参加者である。操作の資格があることまでは表さない。 */
      kind: 'Confirmed';
      /** 操作者の現在のParticipant参照。再参加した人では、以前の参照と違う。 */
      participantId: string;
      /** 操作者の1以上の一意な参加順。 */
      joinOrder: number;
      /** 操作者が、Lockで固定した時点のOwnerか。 */
      isCurrentOwner: boolean;
    }>
  | MembershipNotAvailable;

/**
 * 精算の参照のための在籍の判断。本人の事実だけを返す。どの精算を見せるかは、精算を所有する
 * 呼出し側が、復号した後に関与から判定する。
 */
export type SettlementViewingMembershipResult =
  | Readonly<{
      /** 閲覧者はGroupを見てよい対象者である。どの精算も見てよいことは表さない。 */
      kind: 'Confirmed';
      /** 閲覧者の現在のParticipant参照。再参加した人では、以前の参照と違う。 */
      participantId: string;
      /** 閲覧者の1以上の一意な参加順。 */
      joinOrder: number;
      /**
       * Ownerの参照範囲（Groupの全精算）を持つか。現在のOwnerと、Archivedの`ownerAtArchive`で
       * true（ADR #55 §4）。操作の資格には使わない。
       */
      isOwner: boolean;
      /** GroupがActiveか。Closing中（取消中を含む）とArchivedはfalse。 */
      isGroupActive: boolean;
    }>
  | MembershipNotAvailable;

/**
 * 操作者が精算の操作へ進めるかを判断する。Closing中とArchivedは、Ownerでも断る。
 * @param group Lockで固定した版のGroup。索引のhitだけを根拠にしない再認可の対象。
 * @param actorSubject 認証で確立した操作者。
 * @returns 本人の参照・参加順と現在のOwnerか、または理由を区別しない`NotAvailable`。
 */
export const judgeSettlementOperation = (
  group: Group,
  actorSubject: ActorSubject,
): SettlementOperationMembershipResult => {
  const actor = viewerParticipantOf(group, actorSubject);
  return group.status !== 'Active' || actor === null
    ? MEMBERSHIP_NOT_AVAILABLE
    : Object.freeze({
        kind: 'Confirmed',
        participantId: actor.id.value,
        joinOrder: actor.joinOrder,
        isCurrentOwner: isCurrentOwner(group, actor),
      });
};

/**
 * 閲覧者が精算の参照へ進めるかを判断する。対象者は支出の参照と同じ（Active参加者。Archivedは
 * `ownerAtArchive`だけ）。
 * @param group Lockで固定した版のGroup。
 * @param actorSubject 認証で確立した閲覧者。
 * @returns 本人の参照・参加順、Ownerの参照範囲を持つか、GroupがActiveか、または理由を区別しない
 *   `NotAvailable`。
 */
export const judgeSettlementViewing = (
  group: Group,
  actorSubject: ActorSubject,
): SettlementViewingMembershipResult => {
  const viewer = viewerParticipantOf(group, actorSubject);
  return viewer === null
    ? MEMBERSHIP_NOT_AVAILABLE
    : Object.freeze({
        kind: 'Confirmed',
        participantId: viewer.id.value,
        joinOrder: viewer.joinOrder,
        // Archivedの対象者は`ownerAtArchive`だけなので、状態だけで決まる。
        isOwner: group.status === 'Archived' || isCurrentOwner(group, viewer),
        isGroupActive: group.status === 'Active',
      });
};
