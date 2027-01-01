import type { ExpenseCorrectionViewState } from '../../../../../../src/features/expenses/expense-correction-state';
import { ContentState } from '../../../../../_components/content-state';

const outcomes: Partial<Record<ExpenseCorrectionViewState['problem'], string>> =
  {
    conflict: '訂正しませんでした。入力した内容は保存していません。',
    'not-found': '訂正しませんでした。入力した内容は保存していません。',
    'maybe-corrected':
      '訂正できたか確認できないまま終えました。すでに訂正されている可能性があります。',
  };

/**
 * 訂正できない支出の案内。権限、取消済み、上限を区別せず、登録者や権限の理由を推測させない。
 * @param props 詳細のURLと、送った後に分かった場合はその操作の結果。
 * @returns 理由を含まない説明と、支出の詳細への導線。
 */
export function ExpenseNotCorrectable(
  props: Readonly<{
    /** 来た一覧の位置を持つ、支出の詳細。 */ detailPath: string;
    /** 送った訂正の結果。開いた時点で訂正できなければ渡さない。 */
    problem?: ExpenseCorrectionViewState['problem'];
  }>,
) {
  const outcome = props.problem && outcomes[props.problem];
  return (
    <ContentState
      kind="unavailable"
      title="この支出は訂正できません"
      description={`${outcome ?? ''}支出の詳細で、いまの内容と変更の履歴を確かめてください。`}
    >
      <a className="home-link" href={props.detailPath}>
        支出の詳細を見る
      </a>
    </ContentState>
  );
}
