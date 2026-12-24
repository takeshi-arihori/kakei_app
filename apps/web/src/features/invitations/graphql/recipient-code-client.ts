import {
  postBrowserGraphQL,
  type BrowserGraphQLRequest,
} from '../../../shared/graphql/business-graphql-browser';
import {
  ISSUE_RECIPIENT_CODE_DOCUMENT,
  MY_RECIPIENT_CODE_DOCUMENT,
  REVOKE_RECIPIENT_CODE_DOCUMENT,
} from './operations';
import {
  parseIssueRecipientCode,
  parseMyRecipientCode,
  parseRevokeRecipientCode,
  readRecipientCodeResponse,
  type IssuedRecipientCode,
  type RecipientCodeResult,
  type RecipientCodeStatus,
  type RevokeRecipientCodeStatus,
} from './recipient-code-response';

/** Browserから招待コードの3操作を送る能力。Cookieには触れず、原値・CSRF Tokenを保存しない。 */
export interface RecipientCodeClient {
  /**
   * 自分の招待コードの状態を確かめる（Query。CSRF Tokenは不要）。
   * @returns 状態、本人のRecordがなければnull、または失敗の分類。
   */
  inspect(): Promise<RecipientCodeResult<RecipientCodeStatus | null>>;
  /**
   * 招待コードを1回発行する。結果不明でも呼出し元は自動で再送しない（#246 §9）。
   * @param csrfToken `/auth/session`が返したSession束縛のCSRF Token。
   * @returns 原値・`codeId`・期限、または失敗の分類。
   */
  issue(csrfToken: string): Promise<RecipientCodeResult<IssuedRecipientCode>>;
  /**
   * 自分の招待コードを取り消す。結果不明なら同じ`codeId`で再送できる。
   * @param codeId 状態確認または発行で得た小文字UUIDv4。
   * @param csrfToken `/auth/session`が返したSession束縛のCSRF Token。
   * @returns 取消の結果、または失敗の分類。
   */
  revoke(
    codeId: string,
    csrfToken: string,
  ): Promise<RecipientCodeResult<RevokeRecipientCodeStatus>>;
}

/**
 * Browserが付けるOrigin・Cookieをそのまま使う、同一Origin`/graphql`のClientを作る（#304 §4）。
 * @param fetcher 通信境界。既定はBrowserの`fetch`、Testだけが差し替える。
 * @returns 例外の診断を外へ出さない招待コードClient。通信断・期限切れは`unavailable`。
 */
export const createRecipientCodeClient = (
  fetcher: typeof fetch = fetch,
): RecipientCodeClient => {
  const send = async <T>(
    request: BrowserGraphQLRequest,
    parse: (data: unknown) => T | undefined,
    csrfToken?: string,
  ): Promise<RecipientCodeResult<T>> => {
    try {
      return await readRecipientCodeResponse(
        await postBrowserGraphQL(fetcher, request, csrfToken),
        parse,
      );
    } catch {
      return { status: 'unavailable' };
    }
  };
  return {
    inspect: () =>
      send(
        {
          document: MY_RECIPIENT_CODE_DOCUMENT,
          operationName: 'MyRecipientCode',
        },
        parseMyRecipientCode,
      ),
    issue: (csrfToken) =>
      send(
        {
          document: ISSUE_RECIPIENT_CODE_DOCUMENT,
          operationName: 'IssueRecipientCode',
        },
        parseIssueRecipientCode,
        csrfToken,
      ),
    revoke: (codeId, csrfToken) =>
      send(
        {
          document: REVOKE_RECIPIENT_CODE_DOCUMENT,
          operationName: 'RevokeRecipientCode',
          variables: { input: { codeId } },
        },
        parseRevokeRecipientCode,
        csrfToken,
      ),
  };
};
