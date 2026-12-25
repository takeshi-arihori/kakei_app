import 'server-only';

// 開発用Compositionの固定名（#304 §3）。Productionの`__Host-`名はProduction Gateまで扱わない。
const sessionCookieName = 'kakei_dev_auth_session';
// RFC 6265のcookie-octet。CTL・空白・`"`・`,`・`;`・`\`を含む値は転送しない。
const cookieValue = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{1,4096}$/;

type SessionCookie =
  | Readonly<{ status: 'found'; value: string }>
  | Readonly<{ status: 'absent' }>
  | Readonly<{ status: 'invalid' }>;

const selectSessionCookie = (header: string | null): SessionCookie => {
  const values: string[] = [];
  for (const part of (header ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== sessionCookieName)
      continue;
    values.push(part.slice(separator + 1).trim());
  }
  if (values.length === 0) return { status: 'absent' };
  // 重複は本人性を一意に決められないため、APIへ渡して選ばせず取得不能にする。
  if (values.length > 1 || !cookieValue.test(values[0]))
    return { status: 'invalid' };
  return { status: 'found', value: values[0] };
};

/** Server間Queryの実行条件。Testだけが差し替える。 */
export interface ServerGraphQLOptions {
  /** 実行Mode。`development`以外はAPIへ接続しない。省略時は`process.env.NODE_ENV`。 */
  readonly mode?: string;
  /** Server間通信の境界。省略時はRuntimeの`fetch`。 */
  readonly fetcher?: typeof fetch;
}

/** Server ComponentがServer間で送るQuery。Mutationは送らない（#304 §4）。 */
export interface ServerGraphQLQuery {
  /** Featureが定数で持つQuery文書。 */
  readonly document: string;
  /** 文書内のOperation名。 */
  readonly operationName: string;
  /** Queryの変数。不要なら省略する。値をLogへ出さない。 */
  readonly variables?: Readonly<Record<string, unknown>>;
}

/** 送信前または通信で決まる失敗。Featureの分類にも同じ値がある。 */
export type ServerGraphQLFailure = Readonly<{
  /** Cookieなしは未認証、それ以外は取得不能。 */ status:
    'authentication-required' | 'unavailable';
}>;

/**
 * Server ComponentからQueryだけをAPIへServer間で送る（#304 §4）。
 * 受信Requestの開発Session Cookie 1つだけを転送し、`X-Kakei-Request: 1`とJSONを付け、Originは付けない。
 * @param cookieHeader 受信RequestのCookie Header。値をLog・応答へ出さない。
 * @param query 送るQuery。
 * @param read 応答をFeatureの結果へ読む関数（`readBusinessGraphQLResponse`とFeatureの検査）。
 * @param options 実行Modeと通信境界。
 * @returns Featureの結果。Cookieなしは送信せず`authentication-required`、Cookie重複・形式不正・development以外・接続障害・読取りの例外は`unavailable`。
 */
export const sendServerGraphQL = async <R>(
  cookieHeader: string | null,
  query: ServerGraphQLQuery,
  read: (response: Response) => Promise<R>,
  options: ServerGraphQLOptions = {},
): Promise<R | ServerGraphQLFailure> => {
  const mode = 'mode' in options ? options.mode : process.env.NODE_ENV;
  if (mode !== 'development') return { status: 'unavailable' };
  const cookie = selectSessionCookie(cookieHeader);
  if (cookie.status === 'absent') return { status: 'authentication-required' };
  if (cookie.status === 'invalid') return { status: 'unavailable' };
  try {
    const response = await (options.fetcher ?? fetch)(
      'http://127.0.0.1:3001/graphql',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Kakei-Request': '1',
          Cookie: `${sessionCookieName}=${cookie.value}`,
        },
        body: JSON.stringify({
          query: query.document,
          operationName: query.operationName,
          ...(query.variables === undefined
            ? {}
            : { variables: query.variables }),
        }),
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      },
    );
    return await read(response);
  } catch {
    return { status: 'unavailable' };
  }
};
