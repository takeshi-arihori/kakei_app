import {
  isRecord,
  isUtcTimestamp,
  isUuidV4,
  readBusinessGraphQLResponse,
  type BusinessGraphQLResult,
} from '../../../shared/graphql/business-graphql-response';
import type {
  AcceptInvitationMutation,
  MyPendingInvitationsQuery,
} from '../../../shared/graphql/generated';

/** 自分宛ての返事待ちの招待の検査済みの一覧。Groupの閲覧権限にはならない（#246 §5）。 */
export type MyPendingInvitationList =
  MyPendingInvitationsQuery['myPendingInvitations'];
/** 届いている招待1件。Group名とOwnerは含まない。`groupVersion`は新しい受諾の期待版にだけ使う。 */
export type MyPendingInvitation = MyPendingInvitationList['items'][number];
/** 受諾の結果。`version`とParticipantのIDは返らない。 */
export type AcceptedInvitation = AcceptInvitationMutation['acceptInvitation'];

/**
 * 画面が扱い方を変える失敗の分類（#246 §3）。
 * - `authentication-required`: 戻り先なしでログイン画面へ移す。
 * - `rejected`: Origin・CSRF・Request形式・入力形式・操作IDで実行されなかった確定Error。
 * - `not-found`: 参加できない招待。取消・期限切れ・満員等の理由をAPIは区別しない。
 * - `conflict`: 一覧を読んだ後にGroupの版が進んだ。
 * - `rate-limited`: 予約の超過（#246 §7）。実行していないので、同じ操作IDで後から送れる。
 * - `unavailable`: 結果不明・障害・想定外の応答。受諾は同じ操作IDで再送できる。
 */
export type PendingInvitationFailure =
  | 'authentication-required'
  | 'rejected'
  | 'not-found'
  | 'conflict'
  | 'rate-limited'
  | 'unavailable';

/** 診断・生本文を含まない一覧・受諾の結果。 */
export type PendingInvitationResult<T> = BusinessGraphQLResult<
  T,
  PendingInvitationFailure
>;

const codes: Readonly<Record<string, PendingInvitationFailure>> = {
  AUTHENTICATION_REQUIRED: 'authentication-required',
  REQUEST_REJECTED: 'rejected',
  INVALID_REQUEST: 'rejected',
  INVALID_INPUT: 'rejected',
  OPERATION_MISMATCH: 'rejected',
  NOT_FOUND: 'not-found',
  CONFLICT: 'conflict',
  RATE_LIMITED: 'rate-limited',
};

const integerFrom = (minimum: number, value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;

const pendingInvitation = (value: unknown): MyPendingInvitation | undefined => {
  if (!isRecord(value)) return undefined;
  const {
    invitationId,
    groupId,
    groupVersion,
    invitedAt,
    expiresAt,
    activeParticipantCount,
  } = value;
  // 期待版は+1してもsafe integerであることが受諾の入力条件。
  if (
    !isUuidV4(invitationId) ||
    !isUuidV4(groupId) ||
    !integerFrom(1, groupVersion) ||
    !Number.isSafeInteger(groupVersion + 1) ||
    !isUtcTimestamp(invitedAt) ||
    !isUtcTimestamp(expiresAt) ||
    !integerFrom(0, activeParticipantCount)
  )
    return undefined;
  return {
    invitationId,
    groupId,
    groupVersion,
    invitedAt,
    expiresAt,
    activeParticipantCount,
  };
};

/**
 * `myPendingInvitations`の`data`を検査する。
 * @param data GraphQL応答の`data`。未検証。
 * @returns 最大20件の検査済みの一覧。1件でも契約外なら、一部だけを使わずundefined。
 */
export const parseMyPendingInvitations = (
  data: unknown,
): MyPendingInvitationList | undefined => {
  if (!isRecord(data) || !isRecord(data.myPendingInvitations)) return undefined;
  const { items, hasMore } = data.myPendingInvitations;
  if (
    !Array.isArray(items) ||
    items.length > 20 ||
    typeof hasMore !== 'boolean'
  )
    return undefined;
  const parsed = items.map(pendingInvitation);
  return parsed.every((item): item is MyPendingInvitation => item !== undefined)
    ? { items: parsed, hasMore }
    : undefined;
};

/**
 * `acceptInvitation`の`data`を検査する。
 * @param data GraphQL応答の`data`。未検証。
 * @returns 参加したGroupのID。契約外ならundefined。
 */
export const parseAcceptInvitation = (
  data: unknown,
): AcceptedInvitation | undefined =>
  isRecord(data) &&
  isRecord(data.acceptInvitation) &&
  isUuidV4(data.acceptInvitation.groupId)
    ? { groupId: data.acceptInvitation.groupId }
    : undefined;

/**
 * 一覧・受諾の応答を、共通の読取り（#304 §5）と#246 §3のcode表で分類する。
 * @param response APIまたは同一Origin転送の応答。Bodyを1回だけ読む。
 * @param parse 成功時の`data`を検査する関数。
 * @returns 検査済みの値、または失敗の分類。表にない公開Errorと契約外の応答は`unavailable`。
 */
export const readPendingInvitationResponse = <T>(
  response: Response,
  parse: (data: unknown) => T | undefined,
): Promise<PendingInvitationResult<T>> =>
  readBusinessGraphQLResponse(response, parse, codes);
