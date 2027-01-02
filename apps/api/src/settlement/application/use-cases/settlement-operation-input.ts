const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** GraphQL `Int`の上限。Domainの安全な整数の制限より狭い、公開契約の上限。 */
const MAX_GRAPHQL_INT = 2_147_483_647;

/**
 * @param value 検査する識別子。
 * @returns 小文字canonicalのUUIDv4ならtrue。
 */
export const isUuidV4 = (value: string): boolean => UUID_V4.test(value);

/**
 * @param value 検査する版。
 * @returns 公開契約で扱える1以上の整数ならtrue。
 */
export const isVersion = (value: number): boolean =>
  Number.isInteger(value) && value >= 1 && value <= MAX_GRAPHQL_INT;
