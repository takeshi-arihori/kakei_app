const MAX_CODE_POINTS = 50;

// Cc: 制御文字（改行・Tabを含む）、Zl／Zp: 行・段落区切り、Cs: 対になっていないサロゲート。
const FORBIDDEN_CHARACTER = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;

/**
 * 支出の「内容」と、訂正・取消の理由に共通する文字の条件を確かめる。値は直さない。
 * 条件を変えると、保存済みの支出を復号時に組み立てられなくなるおそれがある。
 * @param value 検査する値。
 * @returns code pointで1〜50文字で、前後の空白、制御文字、行・段落区切り、対になっていないサロゲートを含まなければtrue。
 */
export const isExpenseText = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  [...value].length <= MAX_CODE_POINTS &&
  value.trim() === value &&
  !FORBIDDEN_CHARACTER.test(value);
