import {
  isRecord,
  isUtcTimestamp,
  readBusinessGraphQLResponse,
  type BusinessGraphQLResult,
} from '../../../shared/graphql/business-graphql-response';
import type {
  CancelInvitationMutation,
  GroupOverviewQuery,
} from '../../../shared/graphql/generated';
import { parseGroupSummary } from './group-graphql-response';

/** Group概要の検査済みの値。`version`は新しい取消の期待版にだけ使う（#331 §9）。 */
export type GroupOverview = GroupOverviewQuery['group'];
/** Active Groupの現在Ownerにだけ返るPending招待一覧。それ以外の閲覧者ではnull。 */
export type GroupPendingInvitationList = NonNullable<
  GroupOverview['pendingInvitations']
>;
/** 返事待ちの招待1件。宛先・発行者は含まない。 */
export type GroupPendingInvitation =
  GroupPendingInvitationList['items'][number];
/** 取消の結果。`version`は返らない（成功再送で古くなるため）。 */
export type CanceledInvitation = CancelInvitationMutation['cancelInvitation'];

/**
 * 画面が扱い方を変える失敗の分類（#331 §10）。
 * - `authentication-required`: ログイン導線へ移す。
 * - `rejected`: Origin・CSRF・Request形式で実行されなかった確定Error。
 * - `invalid-input`／`operation-mismatch`: 入力または操作IDの確定Error。
 * - `not-found`: 不在・権限外、または取消できない招待。APIは理由を区別しない。
 * - `conflict`: 概要を読んだ後にGroupの版が進んだ。
 * - `unavailable`: 結果不明・障害・想定外の応答。取消は同じ操作IDで再送できる。
 */
export type GroupOverviewFailure =
  | 'authentication-required'
  | 'rejected'
  | 'invalid-input'
  | 'operation-mismatch'
  | 'not-found'
  | 'conflict'
  | 'unavailable';

/** 診断・生本文を含まないGroup概要・取消の結果。 */
export type GroupOverviewResult<T> = BusinessGraphQLResult<
  T,
  GroupOverviewFailure
>;

const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && uuidV4.test(value);
/** 概要・取消・コード入力に共通の、公開Error codeの対応表。 */
export const groupOverviewCodes: Readonly<
  Record<string, GroupOverviewFailure>
> = {
  AUTHENTICATION_REQUIRED: 'authentication-required',
  REQUEST_REJECTED: 'rejected',
  INVALID_REQUEST: 'rejected',
  INVALID_INPUT: 'invalid-input',
  OPERATION_MISMATCH: 'operation-mismatch',
  NOT_FOUND: 'not-found',
  CONFLICT: 'conflict',
};

const pendingInvitation = (
  value: unknown,
): GroupPendingInvitation | undefined => {
  if (!isRecord(value)) return undefined;
  const { invitationId, invitedAt, expiresAt } = value;
  return isUuid(invitationId) &&
    isUtcTimestamp(invitedAt) &&
    isUtcTimestamp(expiresAt)
    ? { invitationId, invitedAt, expiresAt }
    : undefined;
};

const pendingInvitationList = (
  value: unknown,
): GroupPendingInvitationList | null | undefined => {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { items, hasMore } = value;
  if (
    !Array.isArray(items) ||
    items.length > 20 ||
    typeof hasMore !== 'boolean'
  )
    return undefined;
  const parsed = items.map(pendingInvitation);
  return parsed.every(
    (item): item is GroupPendingInvitation => item !== undefined,
  )
    ? { items: parsed, hasMore }
    : undefined;
};

/**
 * `group`の`data`を契約どおりの値へ検査する。
 * @param data GraphQL応答の`data`。未検証。
 * @returns 検査済みの概要。要約・版・一覧（最大20件）のどれかが契約外ならundefined。
 */
export const parseGroupOverview = (
  data: unknown,
): GroupOverview | undefined => {
  if (!isRecord(data) || !isRecord(data.group)) return undefined;
  const { version } = data.group;
  const summary = parseGroupSummary(data.group);
  const pendingInvitations = pendingInvitationList(
    data.group.pendingInvitations,
  );
  // 期待版は+1してもsafe integerであることが取消の入力条件（#331 §4）。
  if (
    summary === undefined ||
    pendingInvitations === undefined ||
    typeof version !== 'number' ||
    !Number.isSafeInteger(version + 1) ||
    version < 1
  )
    return undefined;
  return { ...summary, version, pendingInvitations };
};

/**
 * 取消とコード入力の結果に共通の、Groupと招待のIDを検査する。
 * @param value 未検証の値。
 * @returns 2つのIDだけの値。契約外ならundefined。
 */
export const parseInvitationReference = (
  value: unknown,
): CanceledInvitation | undefined => {
  if (!isRecord(value)) return undefined;
  const { groupId, invitationId } = value;
  return isUuid(groupId) && isUuid(invitationId)
    ? { groupId, invitationId }
    : undefined;
};

/**
 * `cancelInvitation`の`data`を検査する。
 * @param data GraphQL応答の`data`。未検証。
 * @returns 取り消したGroupと招待のID。契約外ならundefined。
 */
export const parseCancelInvitation = (
  data: unknown,
): CanceledInvitation | undefined =>
  isRecord(data) ? parseInvitationReference(data.cancelInvitation) : undefined;

/**
 * Group概要・取消の応答を、共通の読取り（#304 §5）と#331 §10のcode表で分類する。
 * @param response APIまたは同一Origin転送の応答。Bodyを1回だけ読む。
 * @param parse 成功時の`data`を検査する関数。
 * @returns 検査済みの値、または失敗の分類。表にない公開Errorと契約外の応答は`unavailable`。
 */
export const readGroupOverviewResponse = <T>(
  response: Response,
  parse: (data: unknown) => T | undefined,
): Promise<GroupOverviewResult<T>> =>
  readBusinessGraphQLResponse(response, parse, groupOverviewCodes);
