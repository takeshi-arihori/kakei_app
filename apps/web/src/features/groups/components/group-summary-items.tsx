import type {
  GroupLifecycle,
  GroupRole,
} from '../../../shared/graphql/generated';
import { Time } from '../../../shared/ui/primitives/time';
import type { MyGroupSummary } from '../graphql/group-graphql-response';

const lifecycleLabels: Readonly<Record<GroupLifecycle, string>> = {
  ACTIVE: '利用中',
  CLOSING: '終了手続き中',
  CANCELING: '終了手続きの取消中',
  ARCHIVED: 'アーカイブ済み',
};
const roleLabels: Readonly<Record<GroupRole, string>> = {
  OWNER: 'オーナー',
  PARTICIPANT: '参加者',
};

/**
 * 一覧の行とGroup概要に共通の、状態・役割・人数・参加日時・削除できる日時を`<dl>`の項目で示す。
 * @param props 検査済みの要約。
 * @returns `<dl>`の直下に置く項目。
 */
export function GroupSummaryItems(
  props: Readonly<{
    /** 一覧の1行、または概要。 */ group: MyGroupSummary;
  }>,
) {
  const { group } = props;
  return (
    <>
      <div>
        <dt>状態</dt>
        <dd>{lifecycleLabels[group.lifecycle]}</dd>
      </div>
      <div>
        <dt>あなたの役割</dt>
        <dd>{roleLabels[group.myRole]}</dd>
      </div>
      <div>
        <dt>参加人数</dt>
        <dd>{group.activeParticipantCount}人</dd>
      </div>
      <div>
        <dt>参加した日時</dt>
        <dd>
          <Time value={group.joinedAt} />
        </dd>
      </div>
      {group.deleteEligibleAt !== null && (
        <div>
          <dt>削除できる日時</dt>
          <dd>
            <Time value={group.deleteEligibleAt} />
          </dd>
        </div>
      )}
    </>
  );
}
