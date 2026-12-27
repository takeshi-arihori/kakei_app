import {
  GroupLifecycle,
  GroupRole,
  type AcceptInvitationResult,
  type CancelInvitationResult,
  type CreateGroupResult,
  type CreateInvitationFromRecipientCodeResult,
  type GroupActiveParticipant as GroupActiveParticipantOutput,
  type GroupOverview as GroupOverviewOutput,
  type GroupPendingInvitation as GroupPendingInvitationOutput,
  type MyGroupList as MyGroupListOutput,
  type MyGroupSummary as MyGroupSummaryOutput,
  type MyPendingInvitation as MyPendingInvitationOutput,
  type MyPendingInvitationList as MyPendingInvitationListOutput,
} from '../../../presentation/graphql/generated/resolvers.js';
import type {
  GroupCreatedResult,
  InvitationAcceptedResult,
} from '../../application/group-repository.js';
import type { OwnerInvitationCancelled } from '../../application/use-cases/cancel-owner-invitation.js';
import type {
  GroupOverview,
  GroupOverviewParticipant,
  GroupOverviewPendingInvitation,
} from '../../application/use-cases/get-group-overview.js';
import type {
  MyGroupLifecycle,
  MyGroupList,
  MyGroupRole,
  MyGroupSummary,
} from '../../application/use-cases/list-my-groups.js';
import type {
  MyPendingInvitation,
  MyPendingInvitationList,
} from '../../application/use-cases/list-my-pending-invitations.js';
import type { RecipientInvitationCreated } from '../../application/use-cases/registered-recipient-invitation-service.js';

const canonicalUuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * `operationId`が小文字canonicalのUUIDv4か（#305 §1）。Clientの`crypto.randomUUID()`の形だけを受ける。
 * @param value GraphQLの`ID`として受けた未検証値。
 * @returns 形式が正しければtrue。
 */
export const isCanonicalOperationId = (value: string): boolean =>
  canonicalUuidV4.test(value);

/**
 * GroupId・InvitationIdが小文字canonicalのUUIDv4か（ADR recipient-invitation-public-contract §2）。
 * @param value GraphQLの`ID`として受けた未検証値。
 * @returns 形式が正しければtrue。
 */
export const isCanonicalEntityId = (value: string): boolean =>
  canonicalUuidV4.test(value);

/**
 * 期待版が1以上で、+1しても安全な整数か（ADR §2）。GraphQLの`Int`は32 bitなので上限は入口で止まる。
 * @param value GraphQLの`Int`として受けた値。
 * @returns 受け付けられる期待版ならtrue。
 */
export const isAcceptableExpectedVersion = (value: number): boolean =>
  Number.isSafeInteger(value) && value >= 1 && Number.isSafeInteger(value + 1);

/** GraphQLの`Int`（符号付き32 bit）の上限。 */
const intMax = 2 ** 31 - 1;
/**
 * Use Caseの整数をGraphQLの`Int`として返せる範囲に限る。範囲外は一覧・概要全体の失敗にする（一部だけ返さない）。
 * @param value 版・参加者番号・人数等の非負整数。
 * @param minimum 許す最小値（版と参加者番号は1、人数は0）。
 * @returns 同じ値。
 * @throws 範囲外・整数でない値（呼出し側でSERVICE_UNAVAILABLEへmaskする）。
 */
const publicInt = (value: number, minimum: 0 | 1): number => {
  if (!Number.isSafeInteger(value) || value < minimum || value > intMax)
    throw new Error('整数を公開形へ写像できません');
  return value;
};

const lifecycles: Readonly<Record<MyGroupLifecycle, GroupLifecycle>> =
  Object.freeze({
    Active: GroupLifecycle.Active,
    Closing: GroupLifecycle.Closing,
    Canceling: GroupLifecycle.Canceling,
    Archived: GroupLifecycle.Archived,
  });
const roles: Readonly<Record<MyGroupRole, GroupRole>> = Object.freeze({
  Owner: GroupRole.Owner,
  Participant: GroupRole.Participant,
});

/** Use Caseの値を許可した写像だけで変換する。未知の値は一覧・概要全体の失敗にする。 */
const mapped = <K extends string, V>(
  table: Readonly<Record<K, V>>,
  key: K,
): V => {
  if (!Object.hasOwn(table, key))
    throw new Error('Groupの値を公開形へ写像できません');
  return table[key];
};

/** `myGroups`の1行とGroup概要で共通の項目（7項目と`version`）を写像する。 */
const toSummary = (
  summary: MyGroupSummary,
): Omit<MyGroupSummaryOutput, '__typename'> => ({
  groupId: summary.groupId.value,
  lifecycle: mapped(lifecycles, summary.lifecycle),
  myRole: mapped(roles, summary.myRole),
  activeParticipantCount: summary.activeParticipantCount,
  createdAt: summary.createdAt.value,
  joinedAt: summary.joinedAt.value,
  deleteEligibleAt: summary.deleteEligibleAt?.value ?? null,
  version: publicInt(summary.version, 1),
});

/**
 * 自分のGroup一覧をSDLの形へ写像する（#305 §2、`version`はADR recipient-invitation-public-contract §4）。
 * 並び・件数・`hasMore`はUse Caseの結果を保つ。
 * 時刻は`UtcInstant`のRFC 3339 UTC（ミリ秒）表記をそのまま使う。
 * @param list Use Caseの結果。
 * @returns 表示属性・ParticipantIdを含まない公開形。
 * @throws 写像表にない値（一部だけ返さないため呼出し側でmaskする）。
 */
export const toMyGroupListOutput = (list: MyGroupList): MyGroupListOutput => ({
  items: list.items.map(toSummary),
  hasMore: list.hasMore,
});

/**
 * Group作成の結果を公開形へ写像する（#305 §1）。`participantId`と`version`は返さない。
 * @param result Use Caseの結果。
 * @returns `groupId`だけの公開形。
 */
export const toCreateGroupOutput = (
  result: GroupCreatedResult,
): CreateGroupResult => ({ groupId: result.groupId.value });

const toPendingInvitation = (
  invitation: MyPendingInvitation,
): MyPendingInvitationOutput => ({
  invitationId: invitation.invitationId.value,
  groupId: invitation.groupId.value,
  groupVersion: publicInt(invitation.groupVersion, 1),
  invitedAt: invitation.invitedAt.value,
  expiresAt: invitation.expiresAt.value,
  activeParticipantCount: publicInt(invitation.activeParticipantCount, 0),
});

/**
 * 本人Pending一覧をSDLの最小項目へ写像する（ADR §2・§6）。並び・件数・`hasMore`はUse Caseの結果を保つ。
 * @param list Use Caseの結果。
 * @returns Group名・Owner・ParticipantIdを含まない公開形。
 * @throws `Int`の範囲外の値（一部だけ返さないため呼出し側でmaskする）。
 */
export const toMyPendingInvitationListOutput = (
  list: MyPendingInvitationList,
): MyPendingInvitationListOutput => ({
  items: list.items.map(toPendingInvitation),
  hasMore: list.hasMore,
});

/**
 * コード入力の結果を公開形へ写像する（ADR §2）。成功再送で作成直後の版を返さないよう`version`を含めない。
 * @param created Applicationが確定本文から読んだ2項目。
 * @returns `groupId`と`invitationId`だけの公開形。
 */
export const toCreateInvitationFromRecipientCodeOutput = (
  created: RecipientInvitationCreated,
): CreateInvitationFromRecipientCodeResult => ({
  groupId: created.groupId.value,
  invitationId: created.invitationId.value,
});

/**
 * 受諾の結果を公開形へ写像する（ADR §2）。`participantId`と`version`は返さない。
 * @param result Use Caseの結果。
 * @returns `groupId`だけの公開形。
 */
export const toAcceptInvitationOutput = (
  result: InvitationAcceptedResult,
): AcceptInvitationResult => ({ groupId: result.groupId.value });

const toGroupPendingInvitation = (
  invitation: GroupOverviewPendingInvitation,
): GroupPendingInvitationOutput => ({
  invitationId: invitation.invitationId.value,
  invitedAt: invitation.invitedAt.value,
  expiresAt: invitation.expiresAt.value,
});

const toGroupActiveParticipant = (
  participant: GroupOverviewParticipant,
): GroupActiveParticipantOutput => ({
  participantId: participant.participantId.value,
  joinOrder: publicInt(participant.joinOrder, 1),
  isMe: participant.isMe,
  isOwner: participant.isOwner,
});

/**
 * Group概要をSDLの形へ写像する（ADR group-overview-and-owner-invitation-cancel-contract §1・§2、
 * manual-expense-public-contract §2）。
 * 7項目と`version`は`myGroups`の1行と同じ写像を使う。一覧の`null`（対象外）と空の一覧を区別し、
 * 並び・件数・`hasMore`はUse Caseの結果を保つ。
 * @param overview Use Caseの結果。
 * @returns 宛先・発行者・Actorの識別子を含まない公開形。
 * @throws 写像表にない値、`Int`の範囲外の版・参加者番号（一部だけ返さないため呼出し側でmaskする）。
 */
export const toGroupOverviewOutput = (
  overview: GroupOverview,
): GroupOverviewOutput => ({
  ...toSummary(overview),
  activeParticipants: overview.activeParticipants.map(toGroupActiveParticipant),
  pendingInvitations:
    overview.pendingInvitations === null
      ? null
      : {
          items: overview.pendingInvitations.items.map(
            toGroupPendingInvitation,
          ),
          hasMore: overview.pendingInvitations.hasMore,
        },
});

/**
 * 招待取消の結果を公開形へ写像する（同ADR §4）。`version`は返さない。
 * @param cancelled Use Caseの結果。
 * @returns `groupId`と`invitationId`だけの公開形。
 */
export const toCancelInvitationOutput = (
  cancelled: OwnerInvitationCancelled,
): CancelInvitationResult => ({
  groupId: cancelled.groupId.value,
  invitationId: cancelled.invitationId.value,
});
