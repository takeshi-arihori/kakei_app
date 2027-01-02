// Cc: 制御文字（改行・Tabを含む）、Zl／Zp: 行・段落区切り、Cs: 対になっていないサロゲート。
const FORBIDDEN_CHARACTER = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;

/**
 * 固定した支出の内容と、却下・取り下げの理由に共通する文字の条件を確かめる。値は直さない。
 * 支出側の「内容」と同じ条件だが、Contextをまたいで参照しないため本Contextで持つ。
 * @param value 検査する値。
 * @param maxCodePoints 受け付ける最大の文字数（code point）。
 * @returns 1文字以上上限以下で、前後の空白、制御文字、行・段落区切り、対になっていないサロゲートを含まなければtrue。
 */
export const isSettlementText = (
  value: unknown,
  maxCodePoints: number,
): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  [...value].length <= maxCodePoints &&
  value.trim() === value &&
  !FORBIDDEN_CHARACTER.test(value);
