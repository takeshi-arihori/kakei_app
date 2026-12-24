import {
  isRecord,
  isUtcTimestamp,
  readBusinessGraphQLResponse,
  type BusinessGraphQLResult,
} from '../../../shared/graphql/business-graphql-response';
import type {
  IssueRecipientCodeMutation,
  MyRecipientCodeQuery,
  RecipientCodeRevokeStatus,
  RecipientCodeState,
} from '../../../shared/graphql/generated';

/** 自分の招待コードの最新Recordの状態。原値は含まない（#246 §2、R1）。 */
export type RecipientCodeStatus = NonNullable<
  MyRecipientCodeQuery['myRecipientCode']
>;
/** 発行の成功結果。`code`は原値で、この応答でだけ1回返る。memoryの外へ出さない（#246 §9）。 */
export type IssuedRecipientCode =
  IssueRecipientCodeMutation['issueRecipientCode'];
/** 取消の結果。他人の`codeId`・不在・終端は`ALREADY_INACTIVE`で区別されない（#246 §3）。 */
export type RevokeRecipientCodeStatus = RecipientCodeRevokeStatus;

/**
 * 招待コード画面が扱い方を変える失敗の分類。
 * - `authentication-required`: 戻り先なしでログイン画面へ移す。
 * - `rejected`: Origin・CSRF・Request形式・入力形式で実行されなかった確定Error。再読み込みを案内する。
 * - `rate-limited`: 予約の超過（#246 §7）。自動で再試行せず、60秒ほど待つよう案内する。
 * - `unavailable`: 障害・結果不明・想定外の応答。取消の`unavailable-to-actor`もAPIがここへ写像する（#335）。
 */
export type RecipientCodeFailure =
  'authentication-required' | 'rejected' | 'rate-limited' | 'unavailable';

/** 診断・生本文を含まない招待コード操作の結果。 */
export type RecipientCodeResult<T> = BusinessGraphQLResult<
  T,
  RecipientCodeFailure
>;

const canonicalUuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// 32 byteを表すbase64url 43文字。末尾の文字は余りの2 bitが0になる16文字だけ（API・#246 §2と同じ正規形）。
const canonicalCode = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
// 生成型のunionを網羅するRecordにし、Schemaの値の追加・削除をtypecheckで検出する。
const states: Readonly<Record<RecipientCodeState, true>> = {
  ISSUED: true,
  CONSUMED: true,
  REPLACED: true,
  REVOKED: true,
  EXPIRED: true,
};
const revokeStatuses: Readonly<Record<RecipientCodeRevokeStatus, true>> = {
  REVOKED: true,
  ALREADY_INACTIVE: true,
};
const codes: Readonly<Record<string, RecipientCodeFailure>> = {
  AUTHENTICATION_REQUIRED: 'authentication-required',
  REQUEST_REJECTED: 'rejected',
  INVALID_REQUEST: 'rejected',
  INVALID_INPUT: 'rejected',
  RATE_LIMITED: 'rate-limited',
};

const isState = (value: unknown): value is RecipientCodeState =>
  typeof value === 'string' && Object.hasOwn(states, value);
const isCodeId = (value: unknown): value is string =>
  typeof value === 'string' && canonicalUuidV4.test(value);

/**
 * `myRecipientCode`の`data`を検査する。
 * @param data GraphQL応答の`data`。未検証。
 * @returns 状態、本人のRecordがなければnull。形・enum・UUID・時刻のどれかが契約外ならundefined。
 */
export const parseMyRecipientCode = (
  data: unknown,
): RecipientCodeStatus | null | undefined => {
  if (!isRecord(data) || !Object.hasOwn(data, 'myRecipientCode'))
    return undefined;
  const value = data.myRecipientCode;
  if (value === null) return null;
  if (
    !isRecord(value) ||
    !isCodeId(value.codeId) ||
    !isState(value.state) ||
    !isUtcTimestamp(value.expiresAt)
  )
    return undefined;
  return {
    codeId: value.codeId,
    state: value.state,
    expiresAt: value.expiresAt,
  };
};

/**
 * `issueRecipientCode`の`data`を検査する。原値をLog・例外へ出さない。
 * @param data GraphQL応答の`data`。未検証。
 * @returns 原値・`codeId`・期限。原値が正規形でない等、契約外ならundefined。
 */
export const parseIssueRecipientCode = (
  data: unknown,
): IssuedRecipientCode | undefined => {
  if (!isRecord(data) || !isRecord(data.issueRecipientCode)) return undefined;
  const { code, codeId, expiresAt } = data.issueRecipientCode;
  if (
    typeof code !== 'string' ||
    !canonicalCode.test(code) ||
    !isCodeId(codeId) ||
    !isUtcTimestamp(expiresAt)
  )
    return undefined;
  return { code, codeId, expiresAt };
};

/**
 * `revokeRecipientCode`の`data`を検査する。
 * @param data GraphQL応答の`data`。未検証。
 * @returns `REVOKED`または`ALREADY_INACTIVE`。契約外ならundefined。
 */
export const parseRevokeRecipientCode = (
  data: unknown,
): RevokeRecipientCodeStatus | undefined => {
  if (!isRecord(data) || !isRecord(data.revokeRecipientCode)) return undefined;
  const { status } = data.revokeRecipientCode;
  return typeof status === 'string' && Object.hasOwn(revokeStatuses, status)
    ? (status as RevokeRecipientCodeStatus)
    : undefined;
};

/**
 * 招待コード操作の応答を、共通の読取り（#304 §5）と招待コードのcode表で分類する。
 * @param response APIまたは同一Origin転送の応答。Bodyを1回だけ読む。
 * @param parse 成功時の`data`を検査する関数。
 * @returns 検査済みの値、または失敗の分類。表にない公開Errorと契約外の応答は`unavailable`。
 */
export const readRecipientCodeResponse = <T>(
  response: Response,
  parse: (data: unknown) => T | undefined,
): Promise<RecipientCodeResult<T>> =>
  readBusinessGraphQLResponse(response, parse, codes);
