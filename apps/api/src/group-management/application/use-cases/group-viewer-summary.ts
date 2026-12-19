import type {
  ActorSubject,
  Group,
  GroupId,
  ParticipantSnapshot,
  UtcInstant,
} from '../../domain/group.js';

/** Groupの状態から導いた段階（#305 §2）。 */
export type GroupViewerLifecycle =
  'Active' | 'Closing' | 'Canceling' | 'Archived';

/** 閲覧者のParticipantの役割（#305 §2）。 */
export type GroupViewerRole = 'Owner' | 'Participant';

/**
 * 閲覧者から見たGroupの要約の7項目（#305 §2）。`myGroups`の1行とGroup概要が共有する。
 * 表示属性（名前等）、ParticipantId、招待は持たず、再認可を通ったGroupだけから作る。
 */
export type GroupViewerSummary = Readonly<{
  /** 再認可を通ったGroup。索引のhitだけでは作らない。 */
  groupId: GroupId;
  /** Groupの状態から導いた段階。 */
  lifecycle: GroupViewerLifecycle;
  /** 閲覧者のParticipantの役割。Archivedは閲覧者がownerAtArchiveだけなので常にOwner。 */
  myRole: GroupViewerRole;
  /** Active Participantの人数（上限4）。 */
  activeParticipantCount: number;
  /** joinOrder 1の参加者の参加時刻。`Group.create`が作成時刻を入れる。 */
  createdAt: UtcInstant;
  /** 閲覧者のParticipantの参加時刻。 */
  joinedAt: UtcInstant;
  /** Archivedで削除できるようになる時刻。Archived以外はnull。 */
  deleteEligibleAt: UtcInstant | null;
}>;

/**
 * 現在Groupを参照できる閲覧者のParticipantを返す（#305 §3）。Archived以外は自分の
 * Active Participant、ArchivedはownerAtArchiveだけ。Leftの旧Participantは対象にしない。
 *
 * @param group 読取Portが固定版で返したGroup。索引のhitだけを根拠にしない再認可の対象。
 * @param actorSubject 認証で確立した閲覧者。
 * @returns 対象者でなければnull。
 */
export const viewerParticipantOf = (
  group: Group,
  actorSubject: ActorSubject,
): ParticipantSnapshot | null => {
  if (group.status === 'Archived') {
    const ownerAtArchive = group.ownerAtArchiveParticipantId;
    return (
      group.participants.find(
        ({ id, subject }) =>
          ownerAtArchive !== null &&
          id.equals(ownerAtArchive) &&
          subject.equals(actorSubject),
      ) ?? null
    );
  }
  return (
    group.participants.find(
      ({ status, subject }) =>
        status === 'Active' && subject.equals(actorSubject),
    ) ?? null
  );
};

const lifecycleOf = (group: Group): GroupViewerLifecycle => {
  if (group.status === 'Closing') {
    return group.closing?.phase === 'Canceling' ? 'Canceling' : 'Closing';
  }
  return group.status;
};

/**
 * 閲覧者が現在Ownerか。Archivedは閲覧者がownerAtArchiveだけなのでOwnerとして扱う。
 * 招待の操作に使う「現在Owner」ではない（それはActiveのときの`ownerParticipantId`）。
 */
const roleOf = (group: Group, viewer: ParticipantSnapshot): GroupViewerRole => {
  if (group.status === 'Archived') {
    return 'Owner';
  }
  const ownerParticipantId = group.ownerParticipantId;
  return ownerParticipantId !== null && viewer.id.equals(ownerParticipantId)
    ? 'Owner'
    : 'Participant';
};

/**
 * 閲覧者から見た7項目を作る。
 *
 * @param group 再認可を通ったGroup。
 * @param viewer `viewerParticipantOf`が返した閲覧者のParticipant。
 * @returns joinOrder 1の参加者がいなければ（作成時刻を導けなければ）null。呼出し側は
 *   一部を欠いた要約を返さず、障害として扱う。
 */
export const summarizeForViewer = (
  group: Group,
  viewer: ParticipantSnapshot,
): GroupViewerSummary | null => {
  const creator = group.participants.find(({ joinOrder }) => joinOrder === 1);
  if (creator === undefined) {
    return null;
  }
  return {
    groupId: group.id,
    lifecycle: lifecycleOf(group),
    myRole: roleOf(group, viewer),
    activeParticipantCount: group.activeParticipantCount,
    createdAt: creator.joinedAt,
    joinedAt: viewer.joinedAt,
    deleteEligibleAt:
      group.status === 'Archived' ? group.deleteEligibleAt : null,
  };
};

/**
 * 読取Portが返したGroupの版が、保存できる版（1以上のsafe integer）か。
 * @param version 読取Portが返した値。Portの契約違反を検出するため`unknown`で受ける。
 * @returns 1以上のsafe integerのときだけtrue。falseならPortの契約違反なので、呼出し側は
 *   全体を`UNAVAILABLE`にする。
 */
export const isValidGroupVersion = (version: unknown): version is number =>
  typeof version === 'number' && Number.isSafeInteger(version) && version >= 1;
