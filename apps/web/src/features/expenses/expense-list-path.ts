const expensesPath = (groupId: string): string =>
  `/groups/${encodeURIComponent(groupId)}/expenses`;
const positionQuery = (after: string | undefined): string =>
  after === undefined ? '' : `?after=${encodeURIComponent(after)}`;

/**
 * 支出一覧のURLを作る。続きの位置はURLを正本とし、戻る・再読込で同じページを開けるようにする。
 * @param groupId Group。URLから受け取った未検証の値でもよい。
 * @param after 前のページの最後の支出ID。先頭ではundefined。
 * @returns 相対Path。
 */
export const expenseListPath = (groupId: string, after?: string): string =>
  `${expensesPath(groupId)}${positionQuery(after)}`;

/**
 * 支出の詳細画面のURLを作る。登録画面と同じく`<a>`で開き、`next/link`では開かない。
 * 画面側のCacheに残った古い一覧を、支出を変えた後の「戻る」で見せないためである。
 * @param groupId Group。URLから受け取った未検証の値でもよい。
 * @param expenseId 支出。URLから受け取った未検証の値でもよい。
 * @param after 来た一覧のページの位置。詳細の表示には使わず、一覧へ戻すためだけに持つ。先頭ではundefined。
 * @returns 相対Path。
 */
export const expenseDetailPath = (
  groupId: string,
  expenseId: string,
  after?: string,
): string =>
  `${expensesPath(groupId)}/${encodeURIComponent(expenseId)}${positionQuery(after)}`;

/**
 * 支出の訂正画面のURLを作る。詳細と同じ理由で`<a>`で開く。
 * @param groupId Group。URLから受け取った未検証の値でもよい。
 * @param expenseId 支出。URLから受け取った未検証の値でもよい。
 * @param after 来た一覧のページの位置。詳細へ戻すときに渡す。先頭ではundefined。
 * @returns 相対Path。
 */
export const expenseCorrectionPath = (
  groupId: string,
  expenseId: string,
  after?: string,
): string =>
  `${expensesPath(groupId)}/${encodeURIComponent(expenseId)}/correct${positionQuery(after)}`;

/**
 * 支出の登録画面のURLを作る。`<a>`で開き、`next/link`では開かない。
 * 別の文書として開くと、結果が分からない間の「戻る」でも離脱を警告できる（ADR `manual-expense-public-contract` §6）。
 * @param groupId Group。URLから受け取った未検証の値でもよい。
 * @returns 相対Path。
 */
export const expenseRegistrationPath = (groupId: string): string =>
  `${expenseListPath(groupId)}/new`;
