/**
 * 精算の操作の失敗の種類（ADR `settlement-request-and-approval` §17）。
 *
 * - `INVALID_INPUT`: 入力条件の違反、合計の上限超過
 * - `NOT_FOUND`: Groupの不在、非在籍、退出済み、Active以外、そのGroupにない支出・精算、資格がない
 *   （区別しない）
 * - `CONFLICT`: 版の不一致、いまの状態ではできない操作、精算に選べない支出
 * - `OPERATION_MISMATCH`: 同じ操作IDを、違う操作・対象・内容で使用済み
 * - `UNAVAILABLE`: 障害、またはcommitの結果不明。同じ操作IDで再試行できる
 */
export type SettlementOperationErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'OPERATION_MISMATCH'
  | 'UNAVAILABLE';

const messages: Readonly<Record<SettlementOperationErrorCode, string>> = {
  INVALID_INPUT: 'The settlement operation input is invalid',
  NOT_FOUND: 'The settlement target was not found',
  CONFLICT: 'The settlement operation conflicts with the current state',
  OPERATION_MISMATCH:
    'The operation ID was already used for a different operation',
  UNAVAILABLE: 'The settlement operation is unavailable',
};

/** 精算の操作の失敗。messageは固定で、入力値・識別子・元の例外を含めない。 */
export class SettlementOperationError extends Error {
  /**
   * @param code 失敗の種類。messageもこの値だけで決まる。
   */
  constructor(readonly code: SettlementOperationErrorCode) {
    super(messages[code]);
    this.name = 'SettlementOperationError';
  }
}
