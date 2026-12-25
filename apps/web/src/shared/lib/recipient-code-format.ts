// 32 byteを表すbase64url 43文字。末尾の文字は余りの2 bitが0になる16文字だけ（API・#246 §2と同じ正規形）。
const canonicalCode = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

/**
 * 招待コードの正規形かを調べる。発行の応答の検査と、Ownerの入力の検証で共有する。
 * 有効なコードかどうかは分からない。値をLog・例外へ出さない。
 * @param value 未検証の値。空白の除去や大小変換はしない。
 * @returns 正規形の43文字ならtrue。
 */
export const isRecipientCode = (value: unknown): value is string =>
  typeof value === 'string' && canonicalCode.test(value);
