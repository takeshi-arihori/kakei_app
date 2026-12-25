import {
  isRecord,
  isUtcTimestamp,
  readBusinessGraphQLResponse,
  type BusinessGraphQLResult,
} from '../../../shared/graphql/business-graphql-response';
import type {
  CreateGroupMutation,
  GroupLifecycle,
  GroupRole,
  MyGroupsQuery,
} from '../../../shared/graphql/generated';

/** 自分のGroup一覧の検査済みの値。 */
export type MyGroupList = MyGroupsQuery['myGroups'];
/** 一覧の1行。Group名等の表示属性は持たない（#305）。 */
export type MyGroupSummary = MyGroupList['items'][number];
/** 作成結果。`groupId`だけを返す（#305 §1）。 */
export type CreatedGroup = CreateGroupMutation['createGroup'];

/**
 * 画面が扱い方を変える失敗の分類。
 * - `authentication-required`: ログイン導線へ移す。
 * - `rejected`: Origin・CSRF・Request形式で実行されなかった確定Error。
 * - `invalid-input`／`operation-mismatch`: 入力または操作IDの確定Error。
 * - `unavailable`: 結果不明・障害・想定外の応答。Mutationは同じ操作IDで再送できる。
 */
export type GroupGraphQLFailure =
  | 'authentication-required'
  | 'rejected'
  | 'invalid-input'
  | 'operation-mismatch'
  | 'unavailable';

/** 診断・生本文を含まないGroup GraphQLの結果。 */
export type GroupGraphQLResult<T> = BusinessGraphQLResult<
  T,
  GroupGraphQLFailure
>;

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[\x21-\x7e]{1,128}$/.test(value);
// 生成型のunionを網羅するRecordにし、Schemaの値の追加・削除をtypecheckで検出する。
const lifecycles: Readonly<Record<GroupLifecycle, true>> = {
  ACTIVE: true,
  CLOSING: true,
  CANCELING: true,
  ARCHIVED: true,
};
const roles: Readonly<Record<GroupRole, true>> = {
  OWNER: true,
  PARTICIPANT: true,
};
const isLifecycle = (value: unknown): value is GroupLifecycle =>
  typeof value === 'string' && Object.hasOwn(lifecycles, value);
const isRole = (value: unknown): value is GroupRole =>
  typeof value === 'string' && Object.hasOwn(roles, value);
const codes: Readonly<Record<string, GroupGraphQLFailure>> = {
  AUTHENTICATION_REQUIRED: 'authentication-required',
  REQUEST_REJECTED: 'rejected',
  INVALID_REQUEST: 'rejected',
  INVALID_INPUT: 'invalid-input',
  OPERATION_MISMATCH: 'operation-mismatch',
};

/**
 * 一覧の1行とGroup概要に共通の7項目（#305 §2、#331 §1）を検査する。
 * @param value 未検証の値。
 * @returns 7項目だけの値。形・enum・件数・時刻のどれかが契約外ならundefined。
 */
export const parseGroupSummary = (
  value: unknown,
): MyGroupSummary | undefined => {
  if (!isRecord(value)) return undefined;
  const {
    groupId,
    lifecycle,
    myRole,
    activeParticipantCount,
    createdAt,
    joinedAt,
    deleteEligibleAt,
  } = value;
  if (!identifier(groupId) || !isLifecycle(lifecycle) || !isRole(myRole))
    return undefined;
  if (
    typeof activeParticipantCount !== 'number' ||
    !Number.isSafeInteger(activeParticipantCount) ||
    activeParticipantCount < 0
  )
    return undefined;
  if (
    !isUtcTimestamp(createdAt) ||
    !isUtcTimestamp(joinedAt) ||
    !(deleteEligibleAt === null || isUtcTimestamp(deleteEligibleAt))
  )
    return undefined;
  return {
    groupId,
    lifecycle,
    myRole,
    activeParticipantCount,
    createdAt,
    joinedAt,
    deleteEligibleAt,
  };
};

/**
 * `myGroups`の`data`を契約どおりの値へ検査する。
 * @param data GraphQL応答の`data`。未検証。
 * @returns 最大50件の検査済み一覧。形・件数・enum・時刻のどれかが契約外ならundefined。
 */
export const parseMyGroups = (data: unknown): MyGroupList | undefined => {
  if (!isRecord(data) || !isRecord(data.myGroups)) return undefined;
  const { items, hasMore } = data.myGroups;
  if (
    !Array.isArray(items) ||
    items.length > 50 ||
    typeof hasMore !== 'boolean'
  )
    return undefined;
  const parsed = items.map(parseGroupSummary);
  return parsed.every((item): item is MyGroupSummary => item !== undefined)
    ? { items: parsed, hasMore }
    : undefined;
};

/**
 * `createGroup`の`data`を検査する。
 * @param data GraphQL応答の`data`。未検証。
 * @returns 作成されたGroupの`groupId`。契約外ならundefined。
 */
export const parseCreateGroup = (data: unknown): CreatedGroup | undefined =>
  isRecord(data) &&
  isRecord(data.createGroup) &&
  identifier(data.createGroup.groupId)
    ? { groupId: data.createGroup.groupId }
    : undefined;

/**
 * Group Operationの応答を、共通の読取り（#304 §5）とGroupのcode表で分類する。
 * @param response APIまたは同一Origin転送の応答。Bodyを1回だけ読む。
 * @param parse 成功時の`data`を検査する関数。
 * @returns 検査済みの値、または失敗の分類。表にない公開Error（`NOT_FOUND`等）と契約外の応答は`unavailable`。
 */
export const readGroupGraphQLResponse = <T>(
  response: Response,
  parse: (data: unknown) => T | undefined,
): Promise<GroupGraphQLResult<T>> =>
  readBusinessGraphQLResponse(response, parse, codes);
