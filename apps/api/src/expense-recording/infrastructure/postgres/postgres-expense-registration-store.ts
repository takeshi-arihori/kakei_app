import type { Pool, PoolClient } from 'pg';

import type { ProtectedRecordCodec } from '../../../shared/infrastructure/protected-record/index.js';
import type {
  ExpenseRegistration,
  ExpenseRegistrationDecision,
  ExpenseRegistrationOperation,
  ExpenseRegistrationOutcome,
  ExpenseRegistrationScope,
  ExpenseRegistrationStore,
} from '../../application/expense-registration-store.js';
import {
  findExpenseOperationDigests,
  issueExpenseOperationDigests,
  type ExpenseOperationDigestKeyPort,
  type ExpenseOperationDigests,
} from '../expense-operation-digest.js';
import { sealExpenseRecord } from '../expense-record-protection.js';
import {
  decideWithLease,
  findExpenseOperationReplay,
  inExpenseWriteTransaction,
  recordExpenseOperation,
  type ExpenseBorrowedQuery,
} from './expense-write-transaction.js';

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
      const findDigests = () =>
        findExpenseOperationDigests(
          this.options.operationDigestKeys,
          operation,
        );
      // 鍵の処理を待つ間に接続を占有しないよう、接続を取る前に求める。
      const digests = await findDigests();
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
                      digests,
                      findDigests,
                    ),
                  ),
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
      });
    } catch {
      try {
        this.options.onUnavailable();
      } catch {
        // 通知の失敗で、値を含まない失敗を置き換えない。
      }
      throw new ExpenseRegistrationUnavailable();
    }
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
         authentication_tag, created_at, settlement_selectable
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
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
        record.settlementSelectable,
      ],
    );
    return recordExpenseOperation(client, record, digests);
  }
}
