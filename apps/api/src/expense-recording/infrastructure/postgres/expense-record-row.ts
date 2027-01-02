import type { QueryResultRow } from 'pg';

import type { ProtectedExpenseRecord } from '../expense-record-protection.js';

/** 支出1件を復号するために読む、`expense_aggregate_record`の列。 */
export const EXPENSE_RECORD_COLUMNS = `expense_id, group_id, aggregate_version, envelope_version,
            algorithm_id, schema_version, key_version, ciphertext, nonce,
            authentication_tag, created_at, settlement_selectable`;

/** `EXPENSE_RECORD_COLUMNS`で読んだ1行。 */
export type ExpenseRecordRow = QueryResultRow & {
  /** 支出ID。 */
  expense_id: string;
  /** 支出が属するGroup。 */
  group_id: string;
  /** 支出の集約の版。bigintなので文字列で届く。 */
  aggregate_version: string;
  /** Canonical AADの形式の版。 */
  envelope_version: number;
  /** 認証付き暗号の名前。 */
  algorithm_id: string;
  /** 暗号化した本文の形式の版。bigintなので文字列で届く。 */
  schema_version: string;
  /** 暗号化に使ったDEKの版。 */
  key_version: string;
  /** 暗号文。 */
  ciphertext: Buffer;
  /** 暗号化のNonce。 */
  nonce: Buffer;
  /** 認証Tag。 */
  authentication_tag: Buffer;
  /** 登録時刻と同じ時刻。 */
  created_at: Date;
  /** 精算の対象に選べるか。 */
  settlement_selectable: boolean;
};

/**
 * 読んだ行を、復号できる形へ移す。検証は復号の側が行う。
 * @param row `EXPENSE_RECORD_COLUMNS`で読んだ行。
 * @returns 復号前の支出の行。
 */
export const expenseRecordOf = (
  row: ExpenseRecordRow,
): ProtectedExpenseRecord => ({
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
  settlementSelectable: row.settlement_selectable,
});
