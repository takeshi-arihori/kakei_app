import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

import type { ExpenseRegistrationReplay } from '../../application/expense-registration-store.js';
import {
  EXPENSE_OPERATION_DIGEST_KEY_VERSION,
  type ExpenseOperationDigests,
} from '../expense-operation-digest.js';
import type { ProtectedExpenseRecord } from '../expense-record-protection.js';

/**
 * 在籍確認へ貸すquery能力。支出を書き込むTransactionの中で`SELECT`1文だけを実行できる。
 * commit・rollback・接続の解放を含まない。
 */
export interface ExpenseBorrowedQuery {
  /**
   * @param sql `SELECT`で始まる1文（Lock句を含められる）。`;`を含めない。
   * @param values SQL本文へ連結しないbind値。
   * @returns 読んだ行。
   * @throws Error `SELECT`1文でない、Transactionの判断が終わっている、またはDBの障害。
   */
  query<Row extends QueryResultRow = QueryResultRow>(
    sql: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<Row>>;
}

/** Transactionの終わらせ方と、その通りに終えられた場合に返す値。 */
export type ExpenseWriteEnding<Outcome> = Readonly<{
  /** `true`ならcommit、`false`なら全体をrollbackする。 */
  commit: boolean;
  /** 終えた後に返す値。 */
  outcome: Outcome;
}>;

const SELECT_ONLY = /^\s*SELECT\b[^;]*$/i;

const rollback = async (client: PoolClient): Promise<boolean> => {
  try {
    await client.query('ROLLBACK');
    return true;
  } catch {
    // 接続を破棄すればDB側でも取り消される。決まった結果や元の失敗を置き換えない。
    return false;
  }
};

/**
 * 支出を書き込むための接続とTransactionを所有する。読取だけの処理には使わない。
 * @param pool 業務Pool。Lock timeout等の上限は、Poolを作るCompositionが設定する。
 * @param work Transactionの中の処理。例外を投げたら全体をrollbackする。
 * @returns `work`が決めたとおりに終えた後の値。
 * @throws Error 接続・SQL・`work`の障害、commitの結果不明。元の例外のままなので、呼出し側が
 *   外へ出さない。自動で再実行しない。
 */
export const inExpenseWriteTransaction = async <Outcome>(
  pool: Pick<Pool, 'connect'>,
  work: (client: PoolClient) => Promise<ExpenseWriteEnding<Outcome>>,
): Promise<Outcome> => {
  const client = await pool.connect();
  // 貸出し中の接続が切れるとerror Eventが届く。監視がなければProcessが落ちる。
  // 失敗は次のqueryの例外で分かるので、ここでは何もしない。
  const ignoreConnectionError = () => undefined;
  client.on('error', ignoreConnectionError);
  let reusable = false;
  try {
    let ended: ExpenseWriteEnding<Outcome>;
    try {
      // 他のTransactionのcommitを、文ごとに読み直せる分離levelに固定する。
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      ended = await work(client);
    } catch (error) {
      reusable = await rollback(client);
      throw error;
    }
    if (ended.commit) {
      // 失敗しても確定したかは分からない。rollbackで失敗と決めず、接続を破棄する。
      await client.query('COMMIT');
      reusable = true;
    } else {
      reusable = await rollback(client);
    }
    return ended.outcome;
  } finally {
    client.release(!reusable);
    // 破棄する接続では、閉じ終わるまで監視を残す。
    if (reusable) client.off('error', ignoreConnectionError);
  }
};

/** 判断の間だけ使える能力。 */
export type ExpenseDecisionLease = Readonly<{
  /** 在籍確認へ貸すquery能力。 */
  query: ExpenseBorrowedQuery;
  /**
   * 判断が終わった後は実行せずに拒否する。
   * @param work 判断の間だけ許す処理。
   * @returns `work`の結果。
   * @throws Error 判断が終わっている、または`work`の障害。
   */
  whileDeciding: <T>(work: () => Promise<T>) => Promise<T>;
}>;

/**
 * 判断の間だけ使える能力を渡し、判断が終わったら失効させる。
 * @param client Transactionを開始した接続。
 * @param decide 能力を使う判断。
 * @returns `decide`の結果。
 * @throws Error `decide`の例外。
 */
export const decideWithLease = async <T>(
  client: PoolClient,
  decide: (lease: ExpenseDecisionLease) => Promise<T>,
): Promise<T> => {
  let active = true;
  const whileDeciding = <U>(work: () => Promise<U>): Promise<U> =>
    active
      ? work()
      : Promise.reject(new Error('The expense decision has ended'));
  try {
    return await decide(
      Object.freeze({
        query: Object.freeze({
          query: <Row extends QueryResultRow>(
            sql: string,
            values?: readonly unknown[],
          ) =>
            whileDeciding(() =>
              SELECT_ONLY.test(sql)
                ? client.query<Row>(sql, values as unknown[])
                : Promise.reject(new Error('Only one SELECT is allowed')),
            ),
        }),
        whileDeciding,
      }),
    );
  } finally {
    active = false;
  }
};

/**
 * 操作の成功記録を照合する。呼ぶたびに読み直す。
 * @param client READ COMMITTEDのTransactionを開始した接続。
 * @param groupId 操作のGroup。
 * @param prepared 接続を取る前に求めたDigest。その時点で鍵が未発行なら`null`。
 * @param findDigests 鍵を発行せずに、Digestを求め直す処理。
 * @returns 記録なし、同じ内容の再送、違う内容の再送のどれか。
 * @throws Error 接続・鍵の障害、鍵の喪失、知らない鍵版。
 */
export const findExpenseOperationReplay = async (
  client: PoolClient,
  groupId: string,
  prepared: ExpenseOperationDigests | null,
  findDigests: () => Promise<ExpenseOperationDigests | null>,
): Promise<ExpenseRegistrationReplay> => {
  let digests = prepared;
  if (digests === null) {
    // 鍵が未発行だったGroupは、成功記録が1件もなければ再送ではない。あれば、待つ間に最初の
    // 登録が鍵を発行したので求め直す。先に行を読むので、行があるのに未発行なら鍵の喪失である。
    const recorded = await client.query(
      'SELECT 1 FROM expense_operation_locator WHERE group_id = $1 LIMIT 1',
      [groupId],
    );
    if (recorded.rows.length === 0) return { kind: 'Missing' };
    digests = await findDigests();
    if (digests === null) throw new Error('The operation digest key is lost');
  }
  const { rows } = await client.query<{
    request_fingerprint: Buffer;
    digest_key_version: string;
    expense_id: string;
  }>(
    `SELECT request_fingerprint, digest_key_version, expense_id
       FROM expense_operation_locator
      WHERE group_id = $1 AND locator_digest = $2`,
    [groupId, Buffer.from(digests.locator)],
  );
  const [row] = rows;
  if (row === undefined) return { kind: 'Missing' };
  if (row.digest_key_version !== EXPENSE_OPERATION_DIGEST_KEY_VERSION)
    throw new Error('Unknown operation digest key version');
  return row.request_fingerprint.equals(digests.fingerprint)
    ? { kind: 'Replayed', expenseId: row.expense_id }
    : { kind: 'Mismatch' };
};

/**
 * 操作の成功記録を書き込む。支出を書き込んだ後に呼ぶ。確定はしない。
 * @param client 支出を書き込んだTransactionの接続。
 * @param record 同じTransactionで書き込んだ支出。
 * @param digests 操作のDigest。
 * @returns 書き込めれば`true`。同じ操作が先に確定していれば`false`で、全体のrollbackが要る。
 * @throws Error 主キーの衝突以外の制約違反、接続の障害。
 */
export const recordExpenseOperation = async (
  client: PoolClient,
  record: Pick<ProtectedExpenseRecord, 'groupId' | 'expenseId'>,
  digests: ExpenseOperationDigests,
): Promise<boolean> => {
  // 主キーの衝突だけを同時実行の負けとする。ほかの制約違反は障害にする。
  const located = await client.query(
    `INSERT INTO expense_operation_locator (
       group_id, locator_digest, request_fingerprint, digest_key_version,
       expense_id
     ) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (group_id, locator_digest) DO NOTHING`,
    [
      record.groupId,
      Buffer.from(digests.locator),
      Buffer.from(digests.fingerprint),
      digests.digestKeyVersion,
      record.expenseId,
    ],
  );
  return located.rowCount === 1;
};
