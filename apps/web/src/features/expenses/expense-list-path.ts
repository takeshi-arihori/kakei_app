/**
 * 支出一覧のURLを作る。続きの位置はURLを正本とし、戻る・再読込で同じページを開けるようにする。
 * @param groupId Group。URLから受け取った未検証の値でもよい。
 * @param after 前のページの最後の支出ID。先頭ではundefined。
 * @returns 相対Path。
 */
export const expenseListPath = (groupId: string, after?: string): string =>
  `/groups/${encodeURIComponent(groupId)}/expenses${
    after === undefined ? '' : `?after=${encodeURIComponent(after)}`
  }`;
