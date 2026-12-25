import type {
  GroupLifecycle,
  GroupRole,
} from '../../../shared/graphql/generated';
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
// 内部TimestampはUTC、表示はAsia/Tokyoへ明示変換する（coding-standards）。
const dateTime = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * Group画面の時刻をAsia/Tokyoで表示する。
 * @param props 表示する時刻。
 * @returns 元のUTCを`dateTime`に持つ`<time>`。
 */
export function Time(
  props: Readonly<{ /** 検査済みのRFC 3339 UTC。 */ value: string }>,
) {
  return (
    <time dateTime={props.value}>{dateTime.format(new Date(props.value))}</time>
  );
}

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
