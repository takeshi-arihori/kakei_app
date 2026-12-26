// 内部TimestampはUTC、表示はAsia/Tokyoへ明示変換する（coding-standards）。
const dateTime = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * 画面の時刻をAsia/Tokyoの文字列にする。文中に埋め込む場合だけ直接使い、ほかは`Time`を使う。
 * @param value 検査済みのRFC 3339 UTC。
 * @returns 分までの日時。
 */
export const formatDateTime = (value: string): string =>
  dateTime.format(new Date(value));

/**
 * 画面の時刻をAsia/Tokyoで表示する。
 * @param props 表示する時刻。
 * @returns 元のUTCを`dateTime`に持つ`<time>`。
 */
export function Time(
  props: Readonly<{ /** 検査済みのRFC 3339 UTC。 */ value: string }>,
) {
  return <time dateTime={props.value}>{formatDateTime(props.value)}</time>;
}
