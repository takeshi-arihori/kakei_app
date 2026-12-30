import type { Pool, PoolClient } from 'pg';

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
import {
  EXPENSE_RECORD_COLUMNS,
  expenseRecordOf,
  type ExpenseRecordRow,
} from './expense-record-row.js';
import {
  readAfterViewingConfirmed,
  type ExpenseSqlQuery,
} from './expense-viewing-transaction.js';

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

/** 復号する前のページ。 */
type ProtectedPage =
  | Readonly<{
      kind: 'Read';
      records: readonly ProtectedExpenseRecord[];
      hasMore: boolean;
    }>
  | Extract<GroupExpenseListReadResult, { kind: 'AfterNotFound' }>;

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
 * Transactionの扱いは`readAfterViewingConfirmed`が持つ。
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
    let page: ProtectedPage | null;
    try {
      page = await readAfterViewingConfirmed(
        this.options.pool,
        confirmViewing,
        (client) => readPage(client, request),
      );
    } catch {
      this.notify('ExpenseListReadUnavailable');
      throw new GroupExpenseListUnavailable();
    }
    if (page === null) return Object.freeze({ kind: 'NotViewable' });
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
  const { rows } = await client.query<ExpenseRecordRow>(
    `SELECT ${EXPENSE_RECORD_COLUMNS}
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
    records: rows.slice(0, limit).map(expenseRecordOf),
    hasMore: rows.length > limit,
  };
};
