import Link from 'next/link';
import type {
  MyGroupList,
  MyGroupSummary,
} from '../graphql/group-graphql-response';
import { Time } from '../../../shared/ui/primitives/time';
import { GroupSummaryItems } from './group-summary-items';

function GroupItem(props: Readonly<{ group: MyGroupSummary }>) {
  const { group } = props;
  return (
    <li className="group-item">
      <h3>
        <Link href={`/groups/${group.groupId}`}>
          <Time value={group.createdAt} />
          に作成
        </Link>
      </h3>
      <dl>
        <GroupSummaryItems group={group} />
      </dl>
    </li>
  );
}

/**
 * 自分のグループ一覧を、APIが返した順（作成の新しい順）のまま表示する。
 * 各行の見出しをGroup概要（`/groups/[groupId]`）へのLinkにする（#331 §7）。
 * @param props 検査済みの一覧。認可・並べ替え・件数判断はAPIの責務。
 * @returns 一覧、空状態、または50件を超える場合の案内。
 */
export function MyGroupListView(
  props: Readonly<{
    /** `myGroups`の検査済みの値。 */ list: MyGroupList;
  }>,
) {
  const { items, hasMore } = props.list;
  return (
    <section className="group-list" aria-labelledby="my-groups-heading">
      <h2 id="my-groups-heading">参加しているグループ</h2>
      {items.length === 0 ? (
        <p>
          まだ参加しているグループはありません。「グループを作成」から始められます。
        </p>
      ) : (
        <ol>
          {items.map((group) => (
            <GroupItem key={group.groupId} group={group} />
          ))}
        </ol>
      )}
      {hasMore && (
        <p>
          新しい順に50件まで表示しています。それより前のグループは、まだこの画面では表示できません。
        </p>
      )}
    </section>
  );
}
