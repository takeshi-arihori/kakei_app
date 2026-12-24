/** Browserから送る業務GraphQLの1 Operation。 */
export interface BrowserGraphQLRequest {
  /** Featureが定数で持つOperation文書。利用者の入力を連結しない。 */
  readonly document: string;
  /** 文書内のOperation名。 */
  readonly operationName: string;
  /** Operationの変数。Queryで不要なら省略する。値をLogへ出さない。 */
  readonly variables?: Readonly<Record<string, unknown>>;
}

/**
 * 同一Originの`/graphql`へ業務GraphQLを1回送る（#304 §3・§4）。Origin・CookieはBrowserに任せる。
 * @param fetcher 通信境界。画面ではBrowserの`fetch`、Testだけが差し替える。
 * @param request 送るOperation。
 * @param csrfToken `/auth/session`が返したSession束縛のCSRF Token。Mutationでは必ず渡し、Queryでは省略する。表示・保存しない。
 * @returns 未読の応答。分類はFeatureが`readBusinessGraphQLResponse`で行う。
 * @throws 通信断・30秒の期限切れ・redirect。呼出し元は結果不明として扱う。
 */
export const postBrowserGraphQL = (
  fetcher: typeof fetch,
  request: BrowserGraphQLRequest,
  csrfToken?: string,
): Promise<Response> =>
  fetcher('/graphql', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    headers: {
      'Content-Type': 'application/json',
      'X-Kakei-Request': '1',
      ...(csrfToken === undefined ? {} : { 'X-CSRF-Token': csrfToken }),
    },
    body: JSON.stringify({
      query: request.document,
      operationName: request.operationName,
      ...(request.variables === undefined
        ? {}
        : { variables: request.variables }),
    }),
  });
