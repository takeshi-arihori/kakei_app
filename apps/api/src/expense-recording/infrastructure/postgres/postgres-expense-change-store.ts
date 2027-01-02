import type { Pool, PoolClient } from 'pg';

import type { ProtectedRecordCodec } from '../../../shared/infrastructure/protected-record/index.js';
import type {
  ExpenseChangeDecision,
  ExpenseChangeOperation,
  ExpenseChangeScope,
  ExpenseChangeStore,
  LockedExpense,
} from '../../application/expense-change-store.js';
import type {
  ExpenseRegistration,
  ExpenseRegistrationOutcome,
} from '../../application/expense-registration-store.js';
import {
  findExpenseChangeDigests,
  type ExpenseOperationDigestKeyPort,
  type ExpenseOperationDigests,
} from '../expense-operation-digest.js';
import {
  openExpenseRecord,
  sealRevisedExpenseRecord,
} from '../expense-record-protection.js';
import {
  EXPENSE_RECORD_COLUMNS,
  expenseRecordOf,
  type ExpenseRecordRow,
} from './expense-record-row.js';
import {
  decideWithLease,
  findExpenseOperationReplay,
  inExpenseWriteTransaction,
  recordExpenseOperation,
  type ExpenseBorrowedQuery,
} from './expense-write-transaction.js';

/** 訂正・取消の保存の障害、または結果不明。原因・値・識別子を含めない。 */
export class ExpenseChangeUnavailable extends Error {
  /** 固定のmessageだけを持つErrorを作る。 */
  constructor() {
    super('Expense change unavailable');
    this.name = 'ExpenseChangeUnavailable';
  }
}

/** 訂正・取消の保存に使う依存。 */
export type PostgresExpenseChangeStoreOptions = Readonly<{
  /** 業務Pool。Lock timeout等の上限は、Poolを作るCompositionが設定する。 */
  pool: Pick<Pool, 'connect'>;
  /** 支出を復号し、暗号化し直す既存のEnvelope。 */
  codec: Pick<ProtectedRecordCodec, 'open' | 'seal'>;
  /** Group単位の再送照合用の鍵。支出があれば発行済みなので、`findOrIssue`は呼ばない。 */
  operationDigestKeys: ExpenseOperationDigestKeyPort;
  /**
   * 障害と結果不明だけを知らせる通知。業務の拒否と同時実行の負けでは呼ばない。
   * 元の例外を外へ出さないので、省略できない。通知の失敗は無視する。
   */
  onUnavailable: () => void;
}>;

/**
 * 支出の訂正・取消のTransactionを所有するAdapter（#430、ADR
 * `manual-expense-correction-and-cancellation` §5・§7）。固定した行の更新と成功記録を同じcommitで
 * 保存する。同じ支出への操作は行のLockで1つずつにし、同じ操作IDを別の支出へ同時に使った場合は、
 * locatorの主キーで1件に確定させる。
 */
export class PostgresExpenseChangeStore implements ExpenseChangeStore<ExpenseBorrowedQuery> {
  /**
   * @param options 業務Pool、暗号、再送照合用の鍵、障害の通知先。
   */
  constructor(private readonly options: PostgresExpenseChangeStoreOptions) {}

  /**
   * @param operation 再送照合と保存の両方を束縛する操作。
   * @param decide Transactionの中で1回だけ呼ぶ判断。例外を投げたら全体をrollbackする。
   * @returns 決定どおりに終えた結果、またはlocatorの一意制約で負けたこと。
   * @throws ExpenseChangeUnavailable 接続・鍵・暗号・保存の障害、`decide`の例外、commitの結果不明、
   *   固定した行が直前の版でない場合。元の例外を引き継がず、自動で再実行しない。
   */
  async transact<Result>(
    operation: ExpenseChangeOperation,
    decide: (
      scope: ExpenseChangeScope<ExpenseBorrowedQuery>,
    ) => Promise<ExpenseChangeDecision<Result>>,
  ): Promise<ExpenseRegistrationOutcome<Result>> {
    try {
      const findDigests = () =>
        findExpenseChangeDigests(this.options.operationDigestKeys, operation);
      // 鍵の処理を待つ間に接続を占有しないよう、接続を取る前に求める。
      const prepared = await findDigests();
      return await inExpenseWriteTransaction<
        ExpenseRegistrationOutcome<Result>
      >(this.options.pool, async (client) => {
        const decision = await decideWithLease(
          client,
          ({ query, whileDeciding }) =>
            decide(
              Object.freeze({
                query,
                findReplay: () =>
                  whileDeciding(() =>
                    findExpenseOperationReplay(
                      client,
                      operation.groupId,
                      prepared,
                      findDigests,
                    ),
                  ),
                lockExpense: () =>
                  whileDeciding(async () => {
                    const row = await lockRow(client, operation);
                    if (row === null) return null;
                    // 支出があれば鍵は発行済みのはずなので、版などの判定より先に喪失を見つける。
                    await requireDigests(prepared, findDigests);
                    return this.lockedExpense(row, whileDeciding);
                  }),
              }),
            ),
        );
        if (decision.kind === 'Rollback') {
          return {
            commit: false,
            outcome: { kind: 'Completed', result: decision.result },
          };
        }
        const saved = await this.save(
          client,
          operation,
          decision.registration,
          await requireDigests(prepared, findDigests),
        );
        return saved
          ? {
              commit: true,
              outcome: { kind: 'Completed', result: decision.result },
            }
          : { commit: false, outcome: { kind: 'DuplicateOperation' } };
      });
    } catch {
      try {
        this.options.onUnavailable();
      } catch {
        // 通知の失敗で、値を含まない失敗を置き換えない。
      }
      throw new ExpenseChangeUnavailable();
    }
  }

  /** 保存形式は手入力の登録、精算前の訂正・取消、精算の出来事だけを表すので、ほかの支出は復号に失敗する。 */
  private lockedExpense(
    row: ExpenseRecordRow,
    whileDeciding: <T>(work: () => Promise<T>) => Promise<T>,
  ): LockedExpense {
    return Object.freeze({
      restore: () =>
        whileDeciding(() =>
          openExpenseRecord(this.options.codec, expenseRecordOf(row)),
        ),
    });
  }

  /**
   * 固定した行を次の版へ置き換え、成功記録を書き込む。確定はしない。
   * @returns 書き込めれば`true`。同じ操作が先に確定していれば`false`で、全体のrollbackが要る。
   */
  private async save(
    client: PoolClient,
    { groupId, expenseId }: ExpenseChangeOperation,
    registration: ExpenseRegistration,
    digests: ExpenseOperationDigests,
  ): Promise<boolean> {
    const record = await sealRevisedExpenseRecord(
      this.options.codec,
      registration,
    );
    if (record.groupId !== groupId || record.expenseId !== expenseId)
      throw new Error('The changed expense is not the requested one');
    // 登録時刻が変わった支出は復号できなくなるので、`created_at`は変えずに一致を条件にする。
    const updated = await client.query(
      `UPDATE expense_aggregate_record
          SET aggregate_version = $4, envelope_version = $5,
              algorithm_id = $6, schema_version = $7, key_version = $8,
              ciphertext = $9, nonce = $10, authentication_tag = $11,
              settlement_selectable = $12
        WHERE group_id = $1 AND expense_id = $2
          AND aggregate_version = $4::bigint - 1 AND created_at = $3`,
      [
        groupId,
        expenseId,
        record.createdAt,
        record.aggregateVersion,
        record.envelopeVersion,
        record.algorithmId,
        record.schemaVersion,
        record.keyVersion,
        Buffer.from(record.ciphertext),
        Buffer.from(record.nonce),
        Buffer.from(record.authenticationTag),
        record.settlementSelectable,
      ],
    );
    // 行を固定しているので、直前の版でなければ競合ではなく障害である。
    if (updated.rowCount !== 1)
      throw new Error('The locked expense is not at the previous version');
    return recordExpenseOperation(client, record, digests);
  }
}

/** 接続を取る前に鍵が未発行でも、支出があれば、待つ間に最初の登録が発行している。 */
const requireDigests = async (
  prepared: ExpenseOperationDigests | null,
  findDigests: () => Promise<ExpenseOperationDigests | null>,
): Promise<ExpenseOperationDigests> => {
  const digests = prepared ?? (await findDigests());
  if (digests === null) throw new Error('The operation digest key is lost');
  return digests;
};

const lockRow = async (
  client: PoolClient,
  { groupId, expenseId }: ExpenseChangeOperation,
): Promise<ExpenseRecordRow | null> => {
  const { rows } = await client.query<ExpenseRecordRow>(
    `SELECT ${EXPENSE_RECORD_COLUMNS}
       FROM expense_aggregate_record
      WHERE group_id = $1 AND expense_id = $2
        FOR UPDATE`,
    [groupId, expenseId],
  );
  return rows[0] ?? null;
};
