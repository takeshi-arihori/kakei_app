import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

import type { ProtectedRecordCodec } from '../../../shared/infrastructure/protected-record/index.js';
import type {
  ExpenseRegistration,
  ExpenseRegistrationDecision,
  ExpenseRegistrationOperation,
  ExpenseRegistrationOutcome,
  ExpenseRegistrationReplay,
  ExpenseRegistrationScope,
  ExpenseRegistrationStore,
} from '../../application/expense-registration-store.js';
import {
  EXPENSE_OPERATION_DIGEST_KEY_VERSION,
  findExpenseOperationDigests,
  issueExpenseOperationDigests,
  type ExpenseOperationDigestKeyPort,
  type ExpenseOperationDigests,
} from '../expense-operation-digest.js';
import { sealExpenseRecord } from '../expense-record-protection.js';

/**
 * 在籍確認へ貸すquery能力。登録のTransactionの中で`SELECT`1文だけを実行できる。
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

/** 登録の保存の障害、または結果不明。原因・値・識別子を含めない。 */
export class ExpenseRegistrationUnavailable extends Error {
  /** 固定のmessageだけを持つErrorを作る。 */
  constructor() {
    super('Expense registration unavailable');
    this.name = 'ExpenseRegistrationUnavailable';
  }
}

/** 登録の保存に使う依存。 */
export type PostgresExpenseRegistrationStoreOptions = Readonly<{
  /** 業務Pool。Lock timeout等の上限は、Poolを作るCompositionが設定する。 */
  pool: Pick<Pool, 'connect'>;
  /** 支出を暗号化する既存のEnvelope。 */
  codec: Pick<ProtectedRecordCodec, 'seal'>;
  /** Group単位の再送照合用の鍵。 */
  operationDigestKeys: ExpenseOperationDigestKeyPort;
  /**
   * 障害と結果不明だけを知らせる通知。業務の拒否と同時実行の負けでは呼ばない。
   * 元の例外を外へ出さないので、省略できない。通知の失敗は無視する。
   */
  onUnavailable: () => void;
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
 * 支出の登録のTransactionを所有するAdapter（#385、ADR
 * `expense-registration-consistency-and-protection` §1〜§5）。支出とlocatorを同じcommitで保存し、
 * 同じ操作の同時実行はlocatorの主キーで1件に確定させる。
 *
 * 再送照合用の鍵とDEKは、判断が保存に決まった後、つまり在籍を確認した後にだけ発行を求める。
 */
export class PostgresExpenseRegistrationStore implements ExpenseRegistrationStore<ExpenseBorrowedQuery> {
  /**
   * @param options 業務Pool、暗号、再送照合用の鍵、障害の通知先。
   */
  constructor(
    private readonly options: PostgresExpenseRegistrationStoreOptions,
  ) {}

  /**
   * @param operation 再送照合と保存の両方を束縛する操作。
   * @param decide Transactionの中で1回だけ呼ぶ判断。例外を投げたら全体をrollbackする。
   * @returns 決定どおりに終えた結果、またはlocatorの一意制約で負けたこと。
   * @throws ExpenseRegistrationUnavailable 接続・鍵・暗号・保存の障害、`decide`の例外、
   *   commitの結果不明。元の例外を引き継がず、自動で再実行しない。
   */
  async transact<Result>(
    operation: ExpenseRegistrationOperation,
    decide: (
      scope: ExpenseRegistrationScope<ExpenseBorrowedQuery>,
    ) => Promise<ExpenseRegistrationDecision<Result>>,
  ): Promise<ExpenseRegistrationOutcome<Result>> {
    try {
      // 鍵の処理を待つ間に接続を占有しないよう、接続を取る前に求める。
      const digests = await findExpenseOperationDigests(
        this.options.operationDigestKeys,
        operation,
      );
      return await this.inTransaction<ExpenseRegistrationOutcome<Result>>(
        async (client) => {
          const decision = await this.decideWithin(
            client,
            operation,
            digests,
            decide,
          );
          if (decision.kind === 'Rollback') {
            return {
              commit: false,
              outcome: { kind: 'Completed', result: decision.result },
            };
          }
          const saved = await this.save(
            client,
            decision.registration,
            digests ??
              (await issueExpenseOperationDigests(
                this.options.operationDigestKeys,
                operation,
              )),
          );
          return saved
            ? {
                commit: true,
                outcome: { kind: 'Completed', result: decision.result },
              }
            : { commit: false, outcome: { kind: 'DuplicateOperation' } };
        },
      );
    } catch {
      try {
        this.options.onUnavailable();
      } catch {
        // 通知の失敗で、値を含まない失敗を置き換えない。
      }
      throw new ExpenseRegistrationUnavailable();
    }
  }

  /** 接続とTransactionを所有する。`work`が決めたとおりにcommitまたはrollbackする。 */
  private async inTransaction<Outcome>(
    work: (
      client: PoolClient,
    ) => Promise<Readonly<{ commit: boolean; outcome: Outcome }>>,
  ): Promise<Outcome> {
    const client = await this.options.pool.connect();
    // 貸出し中の接続が切れるとerror Eventが届く。監視がなければProcessが落ちる。
    // 失敗は次のqueryの例外で分かるので、ここでは何もしない。
    const ignoreConnectionError = () => undefined;
    client.on('error', ignoreConnectionError);
    let reusable = false;
    try {
      let ended: Readonly<{ commit: boolean; outcome: Outcome }>;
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
  }

  /** 判断の間だけ使える能力を渡し、判断が終わったら失効させる。 */
  private async decideWithin<Result>(
    client: PoolClient,
    operation: ExpenseRegistrationOperation,
    digests: ExpenseOperationDigests | null,
    decide: (
      scope: ExpenseRegistrationScope<ExpenseBorrowedQuery>,
    ) => Promise<ExpenseRegistrationDecision<Result>>,
  ): Promise<ExpenseRegistrationDecision<Result>> {
    let active = true;
    const whileActive = <T>(work: () => Promise<T>): Promise<T> =>
      active ? work() : Promise.reject(new ExpenseRegistrationUnavailable());
    try {
      return await decide(
        Object.freeze({
          query: Object.freeze({
            query: <Row extends QueryResultRow>(
              sql: string,
              values?: readonly unknown[],
            ) =>
              whileActive(() =>
                SELECT_ONLY.test(sql)
                  ? client.query<Row>(sql, values as unknown[])
                  : Promise.reject(new ExpenseRegistrationUnavailable()),
              ),
          }),
          findReplay: () =>
            whileActive(() => this.findReplay(client, operation, digests)),
        }),
      );
    } finally {
      active = false;
    }
  }

  /**
   * @param prepared 接続を取る前に求めたDigest。その時点で鍵が未発行なら`null`。
   */
  private async findReplay(
    client: PoolClient,
    operation: ExpenseRegistrationOperation,
    prepared: ExpenseOperationDigests | null,
  ): Promise<ExpenseRegistrationReplay> {
    let digests = prepared;
    if (digests === null) {
      // 鍵が未発行だったGroupは、成功記録が1件もなければ再送ではない。あれば、待つ間に最初の
      // 登録が鍵を発行したので求め直す。先に行を読むので、行があるのに未発行なら鍵の喪失である。
      const recorded = await client.query(
        'SELECT 1 FROM expense_operation_locator WHERE group_id = $1 LIMIT 1',
        [operation.groupId],
      );
      if (recorded.rows.length === 0) return { kind: 'Missing' };
      digests = await findExpenseOperationDigests(
        this.options.operationDigestKeys,
        operation,
      );
      if (digests === null) throw new ExpenseRegistrationUnavailable();
    }
    const { rows } = await client.query<{
      request_fingerprint: Buffer;
      digest_key_version: string;
      expense_id: string;
    }>(
      `SELECT request_fingerprint, digest_key_version, expense_id
         FROM expense_operation_locator
        WHERE group_id = $1 AND locator_digest = $2`,
      [operation.groupId, Buffer.from(digests.locator)],
    );
    const [row] = rows;
    if (row === undefined) return { kind: 'Missing' };
    if (row.digest_key_version !== EXPENSE_OPERATION_DIGEST_KEY_VERSION)
      throw new ExpenseRegistrationUnavailable();
    return row.request_fingerprint.equals(digests.fingerprint)
      ? { kind: 'Replayed', expenseId: row.expense_id }
      : { kind: 'Mismatch' };
  }

  /**
   * 支出とlocatorを書き込む。確定はしない。
   * @returns 書き込めれば`true`。同じ操作が先に確定していれば`false`で、全体のrollbackが要る。
   */
  private async save(
    client: PoolClient,
    registration: ExpenseRegistration,
    digests: ExpenseOperationDigests,
  ): Promise<boolean> {
    const record = await sealExpenseRecord(this.options.codec, registration);
    await client.query(
      `INSERT INTO expense_aggregate_record (
         expense_id, group_id, aggregate_version, envelope_version,
         algorithm_id, schema_version, key_version, ciphertext, nonce,
         authentication_tag, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        record.expenseId,
        record.groupId,
        record.aggregateVersion,
        record.envelopeVersion,
        record.algorithmId,
        record.schemaVersion,
        record.keyVersion,
        Buffer.from(record.ciphertext),
        Buffer.from(record.nonce),
        Buffer.from(record.authenticationTag),
        record.createdAt,
      ],
    );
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
  }
}
