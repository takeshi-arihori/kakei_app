import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

/** 在籍確認へ貸すquery能力。`SELECT`1文だけを通し、確認が終わると使えなくなる。 */
export interface ExpenseSqlQuery {
  /**
   * @param sql 貸した先が所有する表への、`;`を含まない`SELECT`1文。
   * @param values SQL本文へ連結しないbind値。
   * @returns 読んだ行。
   * @throws Error `SELECT`1文でないSQL、確認が終わった後の利用、またはDBの障害。
   */
  query<Row extends QueryResultRow = QueryResultRow>(
    sql: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<Row>>;
}

/** 能力を1回の確認の間だけ貸す。 */
const lendWhile = async <T>(
  client: PoolClient,
  use: (query: ExpenseSqlQuery) => Promise<T>,
): Promise<T> => {
  let lent = true;
  try {
    return await use(
      Object.freeze({
        query: async <Row extends QueryResultRow>(
          sql: string,
          values?: readonly unknown[],
        ) => {
          if (!lent || !/^\s*SELECT\b[^;]*$/.test(sql)) {
            throw new Error('The lent query is not usable');
          }
          return client.query<Row>(sql, values && [...values]);
        },
      }),
    );
  } finally {
    lent = false;
  }
};

/** rollbackできなかった接続は、Transactionが残りうるのでPoolへ戻さず破棄する。 */
const inTransaction = async <T>(
  pool: Pick<Pool, 'connect'>,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> => {
  const client = await pool.connect();
  // 貸出し中の接続が切れるとerror Eventが届く。監視がなければProcessが落ちる。
  // 失敗は次のqueryの例外で分かるので、ここでは何もしない。
  const ignoreConnectionError = () => undefined;
  client.on('error', ignoreConnectionError);
  let discard = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {
      discard = true;
    });
    throw error;
  } finally {
    client.release(discard);
    // 破棄する接続では、閉じ終わるまで監視を残す。
    if (!discard) client.off('error', ignoreConnectionError);
  }
};

/**
 * 支出を読むためのTransactionを開き、閲覧の可否を確かめられたときだけ`read`へ進む。支出の書込みには
 * 使わない。
 *
 * 在籍確認が`FOR SHARE`を使うので、Transactionを`READ ONLY`にはできない。鍵の処理を待つ間に接続と
 * Groupの行のLockを占有しないよう、復号は`read`の中で行わず、この関数が終わった後に行う。
 * @param pool 業務Pool。Lock timeout等の設定は、Poolを作るCompositionが持つ。
 * @param confirmViewing Transactionの最初に1回だけ呼ぶ、貸したquery能力による閲覧の確認。
 * @param read 閲覧の確認の後に支出の表を読む処理。確認の結果を受け取る。
 * @returns commitできた`read`の結果。閲覧できなければ、`read`を呼ばずに`null`。
 * @throws Error 接続・SQL・確認・commitの障害。元の例外のままなので、呼出し側が外へ出さない。
 */
export const readAfterViewingConfirmed = <
  Confirmed extends Readonly<{ kind: 'Confirmed' }>,
  Result extends object,
>(
  pool: Pick<Pool, 'connect'>,
  confirmViewing: (
    query: ExpenseSqlQuery,
  ) => Promise<Confirmed | Readonly<{ kind: 'NotAvailable' }>>,
  read: (client: PoolClient, viewer: Confirmed) => Promise<Result>,
): Promise<Result | null> =>
  inTransaction(pool, async (client) => {
    const viewer = await lendWhile(client, confirmViewing);
    return viewer.kind === 'Confirmed' ? read(client, viewer) : null;
  });
