import type { Pool, PoolClient } from 'pg';

// 失敗は実行中または次のqueryの例外で分かるので、ここでは何もしない。
const ignoreConnectionError = (): void => undefined;

/**
 * Poolから接続を借り、返すまで切断を監視する。Poolは貸出し中の接続を監視しないので、
 * 監視がないと、切断時の`error` Eventの受け手がなくProcessが終了する。
 * @param pool 業務Pool。
 * @returns 監視を付けた接続。必ず`returnConnection`で返す。
 * @throws Error 接続を取得できない場合。
 */
export const borrowConnection = async (
  pool: Pick<Pool, 'connect'>,
): Promise<PoolClient> => {
  const client = await pool.connect();
  client.on('error', ignoreConnectionError);
  return client;
};

/**
 * 借りた接続をPoolへ返す。破棄する接続では、閉じ終わるまで監視を残す。
 * @param client `borrowConnection`で借りた接続。
 * @param discard Transactionの状態が分からない等の理由で、再利用させずに破棄するか。
 */
export const returnConnection = (client: PoolClient, discard = false): void => {
  client.release(discard);
  if (!discard) client.off('error', ignoreConnectionError);
};
