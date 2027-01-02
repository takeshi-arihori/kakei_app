/** 支出の生成・訂正・取消・精算・Bundle配賦変更を拒否する、公開Errorへ直結しない内部業務コード。 */
export type ExpenseInvariantViolationCode =
  | 'IDENTIFIER_EMPTY'
  | 'GROUP_ID_INVALID'
  | 'OCCURRED_ON_INVALID'
  | 'AMOUNT_INVALID'
  | 'DESCRIPTION_INVALID'
  | 'PARTICIPANT_COUNT_INVALID'
  | 'PARTICIPANT_DUPLICATED'
  | 'JOIN_ORDER_INVALID'
  | 'JOIN_ORDER_DUPLICATED'
  | 'PERCENTAGE_INVALID'
  | 'PERCENTAGE_TOTAL_INVALID'
  | 'PAYER_NOT_PARTICIPANT'
  | 'EXPENSE_VERSION_CONFLICT'
  | 'CASE_FACT_MISMATCH'
  | 'CASE_REFERENCE_INVALID'
  | 'CASE_VERSION_CONFLICT'
  | 'EXPENSE_NOT_CORRECTABLE'
  | 'ACTOR_NOT_SOURCE_OWNER_OR_OWNER'
  | 'CORRECTION_REASON_EMPTY'
  | 'EXPENSE_CANCELLED'
  | 'CORRECTION_LIMIT_REACHED'
  | 'CORRECTION_UNCHANGED'
  | 'REVISION_REASON_INVALID'
  | 'EXPENSE_IN_SETTLEMENT'
  | 'EXPENSE_SETTLED'
  | 'EXPENSE_NOT_SETTLEABLE'
  | 'EXPENSE_NOT_IN_SETTLEMENT'
  | 'SETTLEMENT_START_LIMIT_REACHED'
  | 'BUNDLE_FACT_INVALID'
  | 'BUNDLE_FACT_MISMATCH'
  | 'RECEIPT_VERSION_CONFLICT'
  | 'ACTOR_NOT_UPLOADER'
  | 'PARTICIPANT_SET_MISMATCH'
  | 'VERSION_OVERFLOW'
  | 'UTC_INSTANT_INVALID';

/** 無効な入力から支出を生成しないための、機械判定可能なDomain拒否。 */
export class ExpenseInvariantViolation extends Error {
  /**
   * 金額や本人識別子をmessageへ含めずに拒否理由を表す。
   * @param code 支出Invariantの違反を識別する内部コード。
   * @param message 入力値を含まない固定の説明。
   */
  constructor(
    /** 呼出し側が入力値を解析せず拒否を分類するためのコード。 */
    readonly code: ExpenseInvariantViolationCode,
    message: string,
  ) {
    super(message);
    this.name = 'ExpenseInvariantViolation';
  }
}
