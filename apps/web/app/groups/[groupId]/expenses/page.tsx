import { Suspense } from 'react';
import Loading from '../../../loading';
import { GroupExpensesSection } from './group-expenses-section';

/**
 * Groupの支出一覧の画面（ADR `manual-expense-public-contract` §7）。続きの位置はURLの`after`を正本とする。
 * @param props URLの`groupId`と`after`。
 * @returns 位置ごとに読込み中を出す一覧。同じ画面のページ送りでは`loading.tsx`が出ないので、ここで出す。
 */
export default async function GroupExpensesPage(
  props: Readonly<{
    /** Next.jsが渡すRoute Parameter。 */ params: Promise<{ groupId: string }>;
    /** Next.jsが渡すURL Query。`after`が重複すれば最初の値を使う。 */
    searchParams: Promise<Record<string, string | string[] | undefined>>;
  }>,
) {
  const { groupId } = await props.params;
  const position = (await props.searchParams).after;
  const after = Array.isArray(position) ? position[0] : position;
  return (
    <Suspense key={after ?? ''} fallback={<Loading />}>
      <GroupExpensesSection groupId={groupId} after={after} />
    </Suspense>
  );
}
