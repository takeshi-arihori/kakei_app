import { headers } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ContentState } from '../../_components/content-state';
import { loadGroupOverview } from '../../../src/features/groups/graphql/group-overview-server';
import { GroupNotVisible } from './group-not-visible';
import { GroupOverviewSection } from './group-overview-section';

/**
 * Group概要の画面（#331 §7）。概要はServer ComponentがRequestごとに取得する。
 * @param props URLの`groupId`。形式の検査と認可はAPIが行う。
 * @returns 概要、見られないGroupの案内、または取得不能の案内。未ログインは戻り先なしで`/login`へredirectする。
 */
export default async function GroupPage(
  props: Readonly<{
    /** Next.jsが渡すRoute Parameter。 */ params: Promise<{ groupId: string }>;
  }>,
) {
  const { groupId } = await props.params;
  const result = await loadGroupOverview(
    (await headers()).get('cookie'),
    groupId,
  );
  if (result.status === 'authentication-required') redirect('/login');
  if (result.status === 'not-found' || result.status === 'invalid-input')
    return <GroupNotVisible />;
  if (result.status !== 'ok')
    return (
      <ContentState
        kind="unavailable"
        title="グループを表示できません"
        description="現在、グループの情報を取得できません。時間をおいて、もう一度お試しください。"
      >
        <Link
          className="home-link"
          href={`/groups/${encodeURIComponent(groupId)}`}
        >
          再読み込み
        </Link>
      </ContentState>
    );
  return <GroupOverviewSection initial={result.value} />;
}
