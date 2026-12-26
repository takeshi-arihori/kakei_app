/**
 * 診断・生本文を含まない業務GraphQLの結果。
 * 失敗の分類（`F`）は各Featureが公開Error codeから決め、対応のないcodeと契約外の応答は`unavailable`にする。
 */
export type BusinessGraphQLResult<T, F extends string> =
  | Readonly<{
      /** 契約どおりの応答。 */ status: 'ok';
      /** Featureが検査した値。 */ value: T;
    }>
  | Readonly<{
      /** 失敗の分類。`unavailable`は結果不明・障害・想定外の応答。 */ status:
        F | 'unavailable';
    }>;

/**
 * @param value 未検証の値。
 * @returns 配列とnullを除くObjectならtrue。
 */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * @param value 未検証の値。大小変換はしない。
 * @returns APIが返すIDの正規形（小文字のUUIDv4）ならtrue。
 */
export const isUuidV4 = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
    value,
  );

/**
 * APIはRFC 3339 UTC（ミリ秒）で時刻を返す（#305 §2、#246 §2）。存在しない日付はDateの往復で除く。
 * @param value 未検証の値。
 * @returns `YYYY-MM-DDTHH:mm:ss.sssZ`の実在する時刻ならtrue。
 */
export const isUtcTimestamp = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString() === value;

/**
 * 業務GraphQLの応答を、公開Error code（#304 §5）だけに基づいて分類する。
 * Group・招待等のFeatureで同じ意味を持つTransportの読取りであり、Featureはcodeの対応表と`data`の検査だけを持つ。
 * @param response APIまたは同一Origin転送の応答。Bodyを1回だけ読む。
 * @param parse 成功時の`data`を検査する関数。契約外ならundefinedを返す。
 * @param codes 公開Error codeからFeatureの分類への対応表。自身のKeyだけを引く。
 * @returns 検査済みの値、または失敗の分類。JSON以外・形式不正・HTTP失敗でErrorなし・表にないcodeは`unavailable`。Errorがあれば`data`は読まない。
 */
export const readBusinessGraphQLResponse = async <T, F extends string>(
  response: Response,
  parse: (data: unknown) => T | undefined,
  codes: Readonly<Record<string, F>>,
): Promise<BusinessGraphQLResult<T, F>> => {
  const mediaType = response.headers
    .get('content-type')
    ?.split(';')[0]
    .trim()
    .toLowerCase();
  if (
    mediaType !== 'application/json' &&
    mediaType !== 'application/graphql-response+json'
  )
    return { status: 'unavailable' };
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { status: 'unavailable' };
  }
  if (!isRecord(payload)) return { status: 'unavailable' };
  if ('errors' in payload) {
    const { errors } = payload;
    if (!Array.isArray(errors) || errors.length === 0)
      return { status: 'unavailable' };
    const first: unknown = errors[0];
    const code =
      isRecord(first) && isRecord(first.extensions)
        ? first.extensions.code
        : undefined;
    // Prototype名（`constructor`・`__proto__`等）を分類へ混ぜないよう、自身のKeyだけを引く。
    return {
      status:
        typeof code === 'string' && Object.hasOwn(codes, code)
          ? codes[code]
          : 'unavailable',
    };
  }
  if (response.status !== 200) return { status: 'unavailable' };
  const value = parse(payload.data);
  return value === undefined
    ? { status: 'unavailable' }
    : { status: 'ok', value };
};
