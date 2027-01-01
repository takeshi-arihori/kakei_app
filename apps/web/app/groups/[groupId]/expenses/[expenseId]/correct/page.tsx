import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  expenseCorrectionPath,
  expenseDetailPath,
} from '../../../../../../src/features/expenses/expense-list-path';
import { loadGroupExpense } from '../../../../../../src/features/expenses/graphql/group-expenses-server';
import { tokyoDateOf } from '../../../../../../src/features/expenses/schemas/expense-input';
import { ContentState } from '../../../../../_components/content-state';
import { ReloadOnRestore } from '../../reload-on-restore';
import { ExpenseNotVisible } from '../expense-not-visible';
import { ExpenseCorrectionSection } from './expense-correction-section';
import { ExpenseNotCorrectable } from './expense-not-correctable';

/**
 * 支出の訂正画面（ADR `manual-expense-correction-and-cancellation` §8）。Requestごとに取得し、Cacheしない。
 * @param props URLの`groupId`・`expenseId`と、来た一覧のページの位置`after`。形式の検査と認可はAPIが行う。
 * @returns 訂正のForm、訂正できない・見られない・取得不能の案内。未ログインは戻り先なしで`/login`へredirectする。
 */
export default async function CorrectExpensePage(
  props: Readonly<{
    /** Next.jsが渡すRoute Parameter。 */
    params: Promise<{ groupId: string; expenseId: string }>;
    /** Next.jsが渡すURL Query。`after`が重複すれば最初の値を使う。 */
    searchParams: Promise<Record<string, string | string[] | undefined>>;
  }>,
) {
  const { groupId, expenseId } = await props.params;
  const position = (await props.searchParams).after;
  const after = Array.isArray(position) ? position[0] : position;
  const result = await loadGroupExpense(
    (await headers()).get('cookie'),
    groupId,
    expenseId,
  );
  if (result.status === 'authentication-required') redirect('/login');
  if (result.status === 'not-found')
    return <ExpenseNotVisible groupId={groupId} after={after} />;
  const detailPath = expenseDetailPath(groupId, expenseId, after);
  if (result.status !== 'ok')
    return (
      <ContentState
        kind="unavailable"
        title="訂正の画面を表示できません"
        description="現在、支出の情報を取得できません。時間をおいて、もう一度お試しください。"
      >
        <div className="page-links">
          <a
            className="home-link"
            href={expenseCorrectionPath(groupId, expenseId, after)}
          >
            再読み込み
          </a>
          <a className="home-link" href={detailPath}>
            支出の詳細へ戻る
          </a>
        </div>
      </ContentState>
    );
  return (
    <>
      <ReloadOnRestore />
      {result.value.detail.viewerCanCorrect ? (
        <ExpenseCorrectionSection
          groupId={groupId}
          expenseId={expenseId}
          after={after}
          data={result.value}
          today={tokyoDateOf(new Date())}
        />
      ) : (
        <ExpenseNotCorrectable detailPath={detailPath} />
      )}
    </>
  );
}
