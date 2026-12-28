import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  expenseListPath,
  expenseRegistrationPath,
} from '../../../../../src/features/expenses/expense-list-path';
import { loadExpenseGroup } from '../../../../../src/features/expenses/graphql/group-expenses-server';
import { tokyoDateOf } from '../../../../../src/features/expenses/schemas/expense-input';
import { ContentState } from '../../../../_components/content-state';
import { GroupNotVisible } from '../../group-not-visible';
import {
  ExpenseRegistrationSection,
  GroupNotActive,
} from './expense-registration-section';

/**
 * 支出の登録画面（ADR `manual-expense-public-contract` §6・§7）。参加者はServer ComponentがRequestごとに取得する。
 * @param props URLの`groupId`。形式の検査と認可はAPIが行う。
 * @returns 登録のForm、登録できない・見られない・取得不能の案内。未ログインは戻り先なしで`/login`へredirectする。
 */
export default async function NewExpensePage(
  props: Readonly<{
    /** Next.jsが渡すRoute Parameter。 */ params: Promise<{ groupId: string }>;
  }>,
) {
  const { groupId } = await props.params;
  const result = await loadExpenseGroup(
    (await headers()).get('cookie'),
    groupId,
  );
  if (result.status === 'authentication-required') redirect('/login');
  if (result.status === 'not-found') return <GroupNotVisible />;
  if (result.status !== 'ok')
    return (
      <ContentState
        kind="unavailable"
        title="登録画面を表示できません"
        description="現在、グループの情報を取得できません。時間をおいて、もう一度お試しください。"
      >
        <div className="page-links">
          <a className="home-link" href={expenseRegistrationPath(groupId)}>
            再読み込み
          </a>
          <a className="home-link" href={expenseListPath(groupId)}>
            支出の一覧へ戻る
          </a>
        </div>
      </ContentState>
    );
  if (result.value.lifecycle !== 'ACTIVE')
    return <GroupNotActive groupId={groupId} />;
  return (
    <ExpenseRegistrationSection
      groupId={groupId}
      participants={result.value.activeParticipants}
      today={tokyoDateOf(new Date())}
    />
  );
}
