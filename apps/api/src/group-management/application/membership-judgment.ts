import type { Group, ParticipantSnapshot } from '../domain/group.js';

/**
 * 他のContextのための在籍の判断に共通の、否の結果。操作ではActiveなGroupのActive参加者でない
 * こと、参照では閲覧の対象者でないことを表す。不在・非在籍・退出済み等の理由は持たない。
 */
export type MembershipNotAvailable = Readonly<{
  /** 理由を区別しない否の結果。 */
  kind: 'NotAvailable';
}>;

/** 用途と理由によらず同じ、断る結果。 */
export const MEMBERSHIP_NOT_AVAILABLE: MembershipNotAvailable = Object.freeze({
  kind: 'NotAvailable',
});

/**
 * @param group Lockで固定した版のGroup。
 * @param participant 同じGroupの参加者。
 * @returns 現在のOwnerか。Archivedには現在のOwnerがいないので、常にfalse。
 */
export const isCurrentOwner = (
  group: Group,
  participant: ParticipantSnapshot,
): boolean => group.ownerParticipantId?.equals(participant.id) ?? false;
