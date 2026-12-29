import { ExpenseInvariantViolation } from '../expense-invariant-violation.js';
import { isExpenseText } from './expense-text.js';

/** 手入力支出の「内容」。家計の情報なのでLogやError messageへ出さない。 */
export class ExpenseDescription {
  private constructor(
    /** 入力のままの文字列。正規化・切詰めをしない。 */
    readonly value: string,
  ) {
    Object.freeze(this);
  }

  /**
   * 値を直さずに検査し、条件に合わなければ拒否する。前後の空白の除去は送信側が担う。
   * @param value code pointで1〜50文字。前後の空白、制御文字、行・段落区切り、対になっていないサロゲートを含まないこと。
   * @returns 入力のままの文字列を持つ、変更できない内容。
   * @throws ExpenseInvariantViolation 条件に合わない場合。codeは`DESCRIPTION_INVALID`で、理由を区別しない。
   */
  static from(value: string): ExpenseDescription {
    if (!isExpenseText(value)) {
      throw new ExpenseInvariantViolation(
        'DESCRIPTION_INVALID',
        'Expense description must be 1 to 50 characters without surrounding spaces or control characters',
      );
    }
    return new ExpenseDescription(value);
  }
}
