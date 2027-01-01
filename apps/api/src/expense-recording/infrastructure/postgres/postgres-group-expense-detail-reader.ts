import type { Pool } from 'pg';

import type { ProtectedRecordCodec } from '../../../shared/infrastructure/protected-record/index.js';
import type { ExpenseDetailViewingMembership } from '../../application/expense-detail-viewing-membership-port.js';
import type {
  GroupExpenseDetailReadPort,
  GroupExpenseDetailReadRequest,
  GroupExpenseDetailReadResult,
} from '../../application/group-expense-detail-read-port.js';
import { openExpenseRecord } from '../expense-record-protection.js';
import {
  EXPENSE_RECORD_COLUMNS,
  expenseRecordOf,
  type ExpenseRecordRow,
} from './expense-record-row.js';
import {
  readAfterViewingConfirmed,
  type ExpenseSqlQuery,
} from './expense-viewing-transaction.js';

/** 詳細を読めなかったことの通知。Group、閲覧者、支出、元の例外は含めない。 */
export type GroupExpenseDetailUnavailableSignal = Readonly<{
  /**
   * `ExpenseRecordUnavailable`は支出を復号・検証できないこと（改ざん・差替えの疑いか、鍵の障害）、
   * `ExpenseDetailReadUnavailable`は接続・SQL・在籍確認の障害を示す。
   */
  kind: 'ExpenseRecordUnavailable' | 'ExpenseDetailReadUnavailable';
}>;

/** 詳細を読めない失敗。原因・値・識別子を含めない。 */
export class GroupExpenseDetailUnavailable extends Error {
  /** 固定のmessageだけを持つErrorを作る。 */
  constructor() {
    super('Group expense detail is unavailable');
    this.name = 'GroupExpenseDetailUnavailable';
  }
}

/**
 * 支出1件をPostgreSQLから読むAdapter（#431、ADR `manual-expense-correction-and-cancellation` §6）。
 * 一覧と同じく、閲覧の可否を確かめるまで支出の表を読まず、commitして接続を返した後に復号する。
 * 支出の行はLockしない。訂正・取消の可否は、操作のときに確かめ直す。
 */
export class PostgresGroupExpenseDetailReader implements GroupExpenseDetailReadPort<ExpenseSqlQuery> {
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
       * 詳細を読めなかったときに、1回の読取につき1回だけ呼ぶ。改ざんに気付く手段なので省略できない。
       * `NotFound`では呼ばない。通知の失敗は無視する。
       */
      onUnavailable: (signal: GroupExpenseDetailUnavailableSignal) => void;
    }>,
  ) {}

  /**
   * @param request 支出のGroupと支出。
   * @param confirmViewing 貸したquery能力による閲覧の確認。
   * @returns 復号と検証を終えた支出と閲覧者の事実、または理由を区別しない`NotFound`。
   * @throws GroupExpenseDetailUnavailable 接続・SQL・確認・commitの障害、または復号・検証できない支出。
   */
  async read(
    { groupId, expenseId }: GroupExpenseDetailReadRequest,
    confirmViewing: (
      query: ExpenseSqlQuery,
    ) => Promise<ExpenseDetailViewingMembership>,
  ): Promise<GroupExpenseDetailReadResult> {
    try {
      const found = await readAfterViewingConfirmed(
        this.options.pool,
        confirmViewing,
        async (client, viewer) => {
          const { rows } = await client.query<ExpenseRecordRow>(
            `SELECT ${EXPENSE_RECORD_COLUMNS}
               FROM expense_aggregate_record
              WHERE group_id = $1 AND expense_id = $2`,
            [groupId, expenseId],
          );
          return { viewer, record: rows.map(expenseRecordOf).at(0) };
        },
      ).catch(() => this.fail('ExpenseDetailReadUnavailable'));
      if (found?.record === undefined)
        return Object.freeze({ kind: 'NotFound' });
      const registration = await openExpenseRecord(
        this.options.codec,
        found.record,
      ).catch(() => this.fail('ExpenseRecordUnavailable'));
      return Object.freeze({
        kind: 'Read',
        registration,
        viewer: found.viewer,
      });
    } catch {
      throw new GroupExpenseDetailUnavailable();
    }
  }

  private fail(kind: GroupExpenseDetailUnavailableSignal['kind']): never {
    this.options.onUnavailable(Object.freeze({ kind }));
    throw new GroupExpenseDetailUnavailable();
  }
}
