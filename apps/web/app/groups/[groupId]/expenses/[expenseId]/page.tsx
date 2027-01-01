import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { GroupExpenseDetailView } from '../../../../../src/features/expenses/components/group-expense-detail';
import {
  expenseCorrectionPath,
  expenseDetailPath,
  expenseListPath,
} from '../../../../../src/features/expenses/expense-list-path';
import { loadGroupExpense } from '../../../../../src/features/expenses/graphql/group-expenses-server';
import { includesLeftParticipant } from '../../../../../src/features/expenses/participant-label';
import { ContentState } from '../../../../_components/content-state';
import { ReloadOnRestore } from '../reload-on-restore';
import { ExpenseCancellationSection } from './expense-cancellation-section';
import { ExpenseNotVisible } from './expense-not-visible';

/**
 * 支出1件の詳細と変更の履歴の画面（ADR `manual-expense-correction-and-cancellation` §8）。Requestごとに取得し、Cacheしない。
 * @param props URLの`groupId`・`expenseId`と、来た一覧のページの位置`after`。形式の検査と認可はAPIが行う。
 * @returns 詳細、見られない支出の案内、または取得不能の案内。未ログインは戻り先なしで`/login`へredirectする。
 */
export default async function ExpenseDetailPage(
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
  const back = (
    <a className="home-link" href={expenseListPath(groupId, after)}>
      支出の一覧へ戻る
    </a>
  );
  if (result.status === 'not-found')
    return <ExpenseNotVisible groupId={groupId} after={after} />;
  if (result.status !== 'ok')
    return (
      <ContentState
        kind="unavailable"
        title="支出を表示できません"
        description="現在、支出の情報を取得できません。時間をおいて、もう一度お試しください。"
      >
        <div className="page-links">
          <a
            className="home-link"
            href={expenseDetailPath(groupId, expenseId, after)}
          >
            再読み込み
          </a>
          {back}
        </div>
      </ContentState>
    );
  const { detail, group } = result.value;
  const { description, amount, occurredOn } = detail.expense;
  return (
    <>
      <ReloadOnRestore />
      <h1 className="auth-title">支出の詳細</h1>
      {back}
      <GroupExpenseDetailView
        detail={detail}
        group={group}
        actions={
          <>
            {detail.viewerCanCorrect && (
              <a
                className="expense-correction-link"
                href={expenseCorrectionPath(groupId, expenseId, after)}
              >
                支出を訂正する
              </a>
            )}
            <ExpenseCancellationSection
              groupId={groupId}
              expenseId={expenseId}
              version={detail.version}
              expense={{ description, amount, occurredOn }}
              canCancel={detail.viewerCanCancel}
              includesLeftParticipant={includesLeftParticipant(
                detail.expense,
                group.activeParticipants,
              )}
            />
          </>
        }
      />
    </>
  );
}
