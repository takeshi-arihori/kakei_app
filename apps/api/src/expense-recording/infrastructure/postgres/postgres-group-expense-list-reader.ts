import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

import type { ProtectedRecordCodec } from '../../../shared/infrastructure/protected-record/index.js';
import type { ExpenseRegistration } from '../../application/expense-registration-store.js';
import type { ExpenseViewingMembership } from '../../application/expense-viewing-membership-port.js';
import type {
  GroupExpenseListReadPort,
  GroupExpenseListReadRequest,
  GroupExpenseListReadResult,
} from '../../application/group-expense-list-read-port.js';
import {
  openExpenseRecord,
  type ProtectedExpenseRecord,
} from '../expense-record-protection.js';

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

/** 一覧を読めなかったことの通知。Group、閲覧者、支出、元の例外は含めない。 */
export type GroupExpenseListUnavailableSignal = Readonly<{
  /**
   * `ExpenseRecordUnavailable`は復号・検証できない支出があること（改ざん・差替えの疑いか、鍵の
   * 障害）、`ExpenseListReadUnavailable`は接続・SQL・在籍確認の障害を示す。
   */
  kind: 'ExpenseRecordUnavailable' | 'ExpenseListReadUnavailable';
}>;

/** 一覧を読めない失敗。原因・値・識別子を含めない。 */
export class GroupExpenseListUnavailable extends Error {
  /** 固定のmessageだけを持つErrorを作る。 */
  constructor() {
    super('Group expense list is unavailable');
    this.name = 'GroupExpenseListUnavailable';
  }
}

type ExpenseRow = QueryResultRow & {
  expense_id: string;
  group_id: string;
  aggregate_version: string;
  envelope_version: number;
  algorithm_id: string;
  schema_version: string;
  key_version: string;
  ciphertext: Buffer;
  nonce: Buffer;
  authentication_tag: Buffer;
  created_at: Date;
};

/** 復号する前のページ。 */
type ProtectedPage =
  | Readonly<{
      kind: 'Read';
      records: readonly ProtectedExpenseRecord[];
      hasMore: boolean;
    }>
  | Exclude<GroupExpenseListReadResult, { kind: 'Read' }>;

const recordOf = (row: ExpenseRow): ProtectedExpenseRecord => ({
  expenseId: row.expense_id,
  groupId: row.group_id,
  aggregateVersion: BigInt(row.aggregate_version),
  envelopeVersion: BigInt(row.envelope_version),
  algorithmId: row.algorithm_id,
  schemaVersion: BigInt(row.schema_version),
  keyVersion: row.key_version,
  ciphertext: row.ciphertext,
  nonce: row.nonce,
  authenticationTag: row.authentication_tag,
  createdAt: row.created_at,
});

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
            throw new GroupExpenseListUnavailable();
          }
          return client.query<Row>(sql, values && [...values]);
        },
      }),
    );
  } finally {
    lent = false;
  }
};

/**
 * 支出一覧の1ページをPostgreSQLから読むAdapter（#386）。ADR
 * `expense-registration-consistency-and-protection` §1・§4と`manual-expense-public-contract` §4に
 * 従い、次の順に処理する。
 *
 * 1. READ COMMITTEDのTransactionを開き、閲覧の可否を確かめる。否なら支出の表を読まない
 * 2. `after`がこのGroupの支出であることを確かめる
 * 3. 並びの順に、続きの有無を知るため1件多く読む
 * 4. commitして接続を返してから、返す分だけを復号する。鍵の処理を待つ間に、接続とGroupの行の
 *    Lockを占有しない
 *
 * 在籍確認が`FOR SHARE`を使うので、Transactionを`READ ONLY`にはできない。Lock timeout等の設定は
 * Poolを作るCompositionが持つ。
 */
export class PostgresGroupExpenseListReader implements GroupExpenseListReadPort<ExpenseSqlQuery> {
  /**
   * @param options 業務Pool、復号の能力、障害の通知先。
   */
  constructor(
    private readonly options: Readonly<{
      /** 業務Pool。認証Poolを渡さない。 */
      pool: Pick<Pool, 'connect'>;
      /** Expense Recordingの鍵で復号する、既存のEnvelope。 */
      codec: Pick<ProtectedRecordCodec, 'open'>;
      /**
       * 一覧を読めなかったときに、1回の読取につき1回だけ呼ぶ。改ざんに気付く手段なので省略できない。
       * 閲覧の否と`after`の不一致では呼ばない。通知の失敗は無視する。
       */
      onUnavailable: (signal: GroupExpenseListUnavailableSignal) => void;
    }>,
  ) {}

  /**
   * @param request 読むGroup、位置、件数。
   * @param confirmViewing 貸したquery能力による閲覧の確認。
   * @returns 復号と検証を終えたページ、閲覧の否、または`after`の不一致。
   * @throws GroupExpenseListUnavailable 接続・SQL・確認・commitの障害、または1件でも復号・検証
   *   できない支出。
   */
  async read(
    request: GroupExpenseListReadRequest,
    confirmViewing: (
      query: ExpenseSqlQuery,
    ) => Promise<ExpenseViewingMembership>,
  ): Promise<GroupExpenseListReadResult> {
    let page: ProtectedPage;
    try {
      page = await this.inTransaction(async (client) => {
        const { kind } = await lendWhile(client, confirmViewing);
        return kind === 'Confirmed'
          ? readPage(client, request)
          : { kind: 'NotViewable' };
      });
    } catch {
      this.notify('ExpenseListReadUnavailable');
      throw new GroupExpenseListUnavailable();
    }
    if (page.kind !== 'Read') return Object.freeze(page);
    return Object.freeze({
      kind: 'Read',
      registrations: Object.freeze(await this.open(page.records)),
      hasMore: page.hasMore,
    });
  }

  /** 1件ずつ開く。最初の失敗で止めるので、通知は1回だけになる。 */
  private async open(
    records: readonly ProtectedExpenseRecord[],
  ): Promise<ExpenseRegistration[]> {
    const registrations: ExpenseRegistration[] = [];
    for (const record of records) {
      try {
        registrations.push(
          await openExpenseRecord(this.options.codec, record, () =>
            this.notify('ExpenseRecordUnavailable'),
          ),
        );
      } catch {
        throw new GroupExpenseListUnavailable();
      }
    }
    return registrations;
  }

  /** rollbackできなかった接続は、Transactionが残りうるのでPoolへ戻さず破棄する。 */
  private async inTransaction<T>(
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.options.pool.connect();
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
  }

  private notify(kind: GroupExpenseListUnavailableSignal['kind']): void {
    try {
      this.options.onUnavailable(Object.freeze({ kind }));
    } catch {
      // 通知の失敗で、値を含まない失敗を置き換えない。
    }
  }
}

/** 読み始める位置。同時刻では、支出IDがこれより大きいものから読む。 */
type Position = Readonly<{ createdAt: string; expenseId: string }>;

/** どの支出よりも前の位置。 */
const START: Position = Object.freeze({
  createdAt: 'infinity',
  expenseId: '00000000-0000-0000-0000-000000000000',
});

/** 時刻はtextのまま扱う。`Date`へ移すとミリ秒未満が落ち、DBの並びとずれうる。 */
const positionAfter = async (
  client: PoolClient,
  groupId: string,
  expenseId: string,
): Promise<Position | null> => {
  const { rows } = await client.query<{ created_at: string }>(
    `SELECT created_at::text AS created_at
       FROM expense_aggregate_record
      WHERE group_id = $1 AND expense_id = $2`,
    [groupId, expenseId],
  );
  const [row] = rows;
  return row === undefined ? null : { createdAt: row.created_at, expenseId };
};

const readPage = async (
  client: PoolClient,
  { groupId, after, limit }: GroupExpenseListReadRequest,
): Promise<ProtectedPage> => {
  const position =
    after === null ? START : await positionAfter(client, groupId, after);
  if (position === null) return { kind: 'AfterNotFound' };
  const { rows } = await client.query<ExpenseRow>(
    `SELECT expense_id, group_id, aggregate_version, envelope_version,
            algorithm_id, schema_version, key_version, ciphertext, nonce,
            authentication_tag, created_at
       FROM expense_aggregate_record
      WHERE group_id = $1
        AND created_at <= $2::timestamptz
        AND (created_at < $2::timestamptz OR expense_id > $3)
      ORDER BY created_at DESC, expense_id ASC
      LIMIT $4`,
    [groupId, position.createdAt, position.expenseId, limit + 1],
  );
  return {
    kind: 'Read',
    records: rows.slice(0, limit).map(recordOf),
    hasMore: rows.length > limit,
  };
};
