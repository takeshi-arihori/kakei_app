import { headers } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { GroupExpenseListView } from '../../../../src/features/expenses/components/group-expense-list';
import {
  expenseListPath,
  expenseRegistrationPath,
} from '../../../../src/features/expenses/expense-list-path';
import { loadGroupExpenses } from '../../../../src/features/expenses/graphql/group-expenses-server';
import { ContentState } from '../../../_components/content-state';
import { GroupNotVisible } from '../group-not-visible';
import { ReloadOnRestore } from './reload-on-restore';

/**
 * 支出の1ページをRequestごとに取得して表示するServer Component。
 * @param props URLの値。形式の検査と認可はAPIが行う。
 * @returns 一覧、見られないGroupの案内、または取得不能の案内。未ログインは戻り先なしで`/login`へredirectする。
 */
export async function GroupExpensesSection(
  props: Readonly<{
    /** URLのGroup。 */ groupId: string;
    /** URLの続きの位置。先頭ではundefined。 */ after: string | undefined;
  }>,
) {
  const { groupId, after } = props;
  const result = await loadGroupExpenses(
    (await headers()).get('cookie'),
    groupId,
    after,
  );
  if (result.status === 'authentication-required') redirect('/login');
  if (result.status === 'not-found') return <GroupNotVisible />;
  const first = (
    <Link className="home-link" href={expenseListPath(groupId)}>
      先頭へ戻る
    </Link>
  );
  if (result.status === 'invalid-position')
    return (
      <ContentState
        kind="unavailable"
        title="続きを表示できません"
        description="続きの位置が正しくありません。先頭から見直してください。"
      >
        {first}
      </ContentState>
    );
  if (result.status !== 'ok')
    return (
      <ContentState
        kind="unavailable"
        title="支出を表示できません"
        description="現在、支出の情報を取得できません。時間をおいて、もう一度お試しください。"
      >
        <div className="page-links">
          <Link className="home-link" href={expenseListPath(groupId, after)}>
            再読み込み
          </Link>
          {after !== undefined && first}
        </div>
      </ContentState>
    );
  return (
    <>
      <ReloadOnRestore />
      <h1 className="auth-title">グループの支出</h1>
      <div className="page-links">
        {result.value.group.lifecycle === 'ACTIVE' && (
          <a className="home-link" href={expenseRegistrationPath(groupId)}>
            支出を登録する
          </a>
        )}
        <Link
          className="home-link"
          href={`/groups/${encodeURIComponent(groupId)}`}
        >
          グループの概要へ戻る
        </Link>
      </div>
      <GroupExpenseListView groupId={groupId} after={after} {...result.value} />
    </>
  );
}
