import { expenseListPath } from '../../../../../src/features/expenses/expense-list-path';
import { ContentState } from '../../../../_components/content-state';

/**
 * 見られない支出の案内。見られないGroup、そのGroupにない支出、ID形式不正を区別しない（ADR `manual-expense-correction-and-cancellation` §6）。
 * @param props 一覧へ戻るための値。表示はしない。
 * @returns 理由とIDを含まない説明と、来た一覧への導線。
 */
export function ExpenseNotVisible(
  props: Readonly<{
    /** URLのGroup。 */ groupId: string;
    /** 来た一覧のページの位置。 */ after: string | undefined;
  }>,
) {
  return (
    <ContentState
      kind="unavailable"
      title="この支出を表示できません"
      description="支出の一覧から、選び直してください。"
    >
      <a
        className="home-link"
        href={expenseListPath(props.groupId, props.after)}
      >
        支出の一覧へ戻る
      </a>
    </ContentState>
  );
}
