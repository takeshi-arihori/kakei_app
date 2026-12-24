import { RecipientCodeSecret } from '../../shared/application/authentication/recipient-code-input.js';
import type { SessionCredential } from '../../shared/application/authentication/session-credential.js';
import { ActorSubject, GroupId, InvitationId } from '../domain/group.js';
import type { CreateGroupCommand } from './group-command-service.js';
import { OperationId } from './group-repository.js';
import type { AcceptRecipientInvitationCommand } from './use-cases/accept-recipient-invitation.js';
import type { CancelOwnerInvitationCommand } from './use-cases/cancel-owner-invitation.js';
import type { GetGroupOverviewQuery } from './use-cases/get-group-overview.js';
import type { ListMyGroupsQuery } from './use-cases/list-my-groups.js';
import type { ListMyPendingInvitationsQuery } from './use-cases/list-my-pending-invitations.js';
import type { CreateInvitationFromRecipientCodeCommand } from './use-cases/registered-recipient-invitation-service.js';

/**
 * 公開Transportが受けたprimitiveからGroup作成のCommandを組み立てる。
 * PresentationはDomainを参照しないため、Value Objectの生成をここへ置く。
 * 形式の公開検査（UUIDv4等）は呼出し側のPresentationが先に行う。
 * @param input 認証leaseが与えたActorと、Clientが生成したoperationId。
 * @returns Domain Value Objectで構成した凍結済みCommand。
 * @throws GroupInvariantViolation 空のActor・operationId。
 */
export const createGroupCommandFrom = (
  input: Readonly<{ actorSubject: string; operationId: string }>,
): CreateGroupCommand =>
  Object.freeze({
    actorSubject: ActorSubject.from(input.actorSubject),
    operationId: OperationId.from(input.operationId),
  });

/**
 * 公開Transportが受けたActorから自分のGroup一覧のQueryを組み立てる。
 * @param input 認証leaseが与えたActor。
 * @returns 凍結済みQuery。
 * @throws GroupInvariantViolation 空のActor。
 */
export const listMyGroupsQueryFrom = (
  input: Readonly<{ actorSubject: string }>,
): ListMyGroupsQuery =>
  Object.freeze({ actorSubject: ActorSubject.from(input.actorSubject) });

/** 専用leaseより前に固定する、コード入力のClient入力（ADR recipient-invitation-public-contract §2）。 */
export type RecipientCodeEntry = Readonly<{
  /** 正規形を検査済みの秘密値。原値の文字列は保持しない。 */
  code: RecipientCodeSecret;
  /** 入力先のGroup。認可はUse Caseが在籍索引とDomainで行う。 */
  groupId: GroupId;
  /** Ownerが`myGroups`で得た期待版。範囲はPresentationが先に検査する。 */
  expectedVersion: number;
  /** Clientが入力の操作ごとに生成し、結果不明の再試行で再利用するID。 */
  operationId: OperationId;
}>;

/**
 * コード入力のClient入力を、専用leaseより前に秘密値とValue Objectへ固定する（ADR §2）。
 * コードの形式（`[A-Za-z0-9_-]`の43文字、32 byte、再Encodeと完全一致）の正本は共有認証の
 * `RecipientCodeSecret.parse`とし、Presentationへ複製しない。`groupId`・`operationId`の
 * UUIDv4と`expectedVersion`の範囲は、呼出し側のPresentationが先に検査する。
 * @param input GraphQLのInputから受けた未検証のコードと、形式検査済みのID・期待版。
 * @returns 凍結済みの入力。コードが正規形でなければnull（入力値を例外へ含めない）。
 * @throws GroupInvariantViolation 空のID。
 */
export const recipientCodeEntryFrom = (
  input: Readonly<{
    code: string;
    groupId: string;
    expectedVersion: number;
    operationId: string;
  }>,
): RecipientCodeEntry | null => {
  const code = RecipientCodeSecret.parse(input.code);
  if (code === null) return null;
  return Object.freeze({
    code,
    groupId: GroupId.from(input.groupId),
    expectedVersion: input.expectedVersion,
    operationId: OperationId.from(input.operationId),
  });
};

/**
 * 固定したコード入力と、共通GraphQLが作ったcredential handleからCommandを組み立てる。
 * handleの中身は開かず、そのままUse Caseと専用leaseへ渡す（ADR §1）。
 * @param entry `recipientCodeEntryFrom`が固定した入力。
 * @param credential `SessionBoundOperation`が渡したSession CookieとCSRF Tokenのhandle。
 * @returns 凍結済みCommand。
 */
export const createInvitationFromRecipientCodeCommandFrom = (
  entry: RecipientCodeEntry,
  credential: SessionCredential,
): CreateInvitationFromRecipientCodeCommand =>
  Object.freeze({
    credential,
    code: entry.code,
    groupId: entry.groupId,
    expectedVersion: entry.expectedVersion,
    operationId: entry.operationId,
  });

/**
 * 公開Transportが受けたActorから本人Pending一覧のQueryを組み立てる。
 * @param input 認証leaseが与えた宛先本人。
 * @returns 凍結済みQuery。
 * @throws GroupInvariantViolation 空のActor。
 */
export const listMyPendingInvitationsQueryFrom = (
  input: Readonly<{ actorSubject: string }>,
): ListMyPendingInvitationsQuery =>
  Object.freeze({ actorSubject: ActorSubject.from(input.actorSubject) });

/**
 * 公開Transportが受けたprimitiveから受諾のCommandを組み立てる。
 * 形式の公開検査（UUIDv4、期待版の範囲）は呼出し側のPresentationが先に行う。
 * @param input 認証leaseが与えた宛先本人と、Clientの入力。
 * @returns Domain Value Objectで構成した凍結済みCommand。
 * @throws GroupInvariantViolation 空のActor・ID。
 */
export const acceptRecipientInvitationCommandFrom = (
  input: Readonly<{
    actorSubject: string;
    operationId: string;
    groupId: string;
    invitationId: string;
    expectedVersion: number;
  }>,
): AcceptRecipientInvitationCommand =>
  Object.freeze({
    actorSubject: ActorSubject.from(input.actorSubject),
    operationId: OperationId.from(input.operationId),
    groupId: GroupId.from(input.groupId),
    invitationId: InvitationId.from(input.invitationId),
    expectedVersion: input.expectedVersion,
  });

/**
 * 公開Transportが受けたprimitiveからGroup概要のQueryを組み立てる。
 * `groupId`のUUIDv4の検査は呼出し側のPresentationが先に行う。
 * @param input 認証leaseが与えた閲覧者と、Clientが指定したGroup。
 * @returns 凍結済みQuery。
 * @throws GroupInvariantViolation 空のActor・ID。
 */
export const getGroupOverviewQueryFrom = (
  input: Readonly<{ actorSubject: string; groupId: string }>,
): GetGroupOverviewQuery =>
  Object.freeze({
    actorSubject: ActorSubject.from(input.actorSubject),
    groupId: GroupId.from(input.groupId),
  });

/**
 * 公開Transportが受けたprimitiveからOwnerの招待取消のCommandを組み立てる。
 * 形式の公開検査（UUIDv4、期待版の範囲）は呼出し側のPresentationが先に行う。
 * @param input 認証leaseが与えた操作者と、Clientの入力。
 * @returns Domain Value Objectで構成した凍結済みCommand。
 * @throws GroupInvariantViolation 空のActor・ID。
 */
export const cancelOwnerInvitationCommandFrom = (
  input: Readonly<{
    actorSubject: string;
    operationId: string;
    groupId: string;
    invitationId: string;
    expectedVersion: number;
  }>,
): CancelOwnerInvitationCommand =>
  Object.freeze({
    actorSubject: ActorSubject.from(input.actorSubject),
    operationId: OperationId.from(input.operationId),
    groupId: GroupId.from(input.groupId),
    invitationId: InvitationId.from(input.invitationId),
    expectedVersion: input.expectedVersion,
  });
