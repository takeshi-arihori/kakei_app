import type {
  ActorSubject,
  Group,
  GroupId,
  InvitationId,
  ParticipantSnapshot,
  UtcInstant,
} from '../../domain/group.js';
import type {
  GroupOverviewIntegrityAlertPort,
  GroupOverviewReadPort,
} from '../group-overview-read-port.js';
import {
  isValidGroupVersion,
  summarizeForViewer,
  viewerParticipantOf,
  type GroupViewerSummary,
} from './group-viewer-summary.js';

/**
 * Owner向けPending招待一覧で返す最大件数（ADR `group-overview-and-owner-invitation-cancel-contract`
 * §2）。続きの取得は提供しない。
 */
export const GROUP_OVERVIEW_PENDING_INVITATION_LIMIT = 20;

/** Owner向けPending招待の1件（ADR §2）。宛先・発行者・状態は返さない（INV-3）。 */
export type GroupOverviewPendingInvitation = Readonly<{
  /** 取消の入力と、照合番号（先頭8文字）の表示に使う。 */
  invitationId: InvitationId;
  /** Invitationの作成時刻。一覧の並びのKey。 */
  invitedAt: UtcInstant;
  /** Invitationの期限（作成の7日後）。 */
  expiresAt: UtcInstant;
}>;

/** Owner向けPending招待一覧。 */
export type GroupOverviewPendingInvitationList = Readonly<{
  /** `invitedAt`の新しい順（同時刻は`invitationId`昇順）に最大20件。 */
  items: readonly GroupOverviewPendingInvitation[];
  /** 期限前のPendingが21件以上あるか。 */
  hasMore: boolean;
}>;

/**
 * Group概要（ADR §1・§2）。7項目の意味と導出は`myGroups`の1行と同じ（`group-viewer-summary.ts`）。
 * 参加者一覧、履歴、Close進捗、表示属性は持たない。
 */
export type GroupOverview = GroupViewerSummary &
  Readonly<{
    /**
     * 読取PortがLockで固定したGroupの版。取消・コード入力の期待版に使う。Pending一覧と
     * 同じ固定版から作る（GO-INV-2）。
     */
    version: number;
    /** GroupがActiveで、閲覧者が現在Ownerのときだけ値を持つ。それ以外はnull。 */
    pendingInvitations: GroupOverviewPendingInvitationList | null;
  }>;

/** Group概要のQuery。 */
export type GetGroupOverviewQuery = Readonly<{
  /** 認証で確立した閲覧者。Clientの申告から作らない。 */
  actorSubject: ActorSubject;
  /** 読むGroup。形式はPresentationが検査済み。 */
  groupId: GroupId;
}>;

/**
 * Group概要の失敗の種類。`NOT_FOUND`は不在と権限外を区別しない（GO-FAIL-1）。
 * `UNAVAILABLE`は障害と契約違反をまとめ、内容を区別して外へ出さない（GO-FAIL-3）。
 */
export type GroupOverviewApplicationErrorCode = 'NOT_FOUND' | 'UNAVAILABLE';

/** Group概要の失敗。messageと原因にActor、digest、Group本文を含めない。 */
export class GroupOverviewApplicationError extends Error {
  /**
   * @param code 失敗の種類。
   * @param message 固定の説明。入力値を含めない。
   */
  constructor(
    readonly code: GroupOverviewApplicationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'GroupOverviewApplicationError';
  }
}

/** 索引のmiss、Lock後の索引の消滅、再認可の否で同じcode・messageを使う。 */
const notFound = () =>
  new GroupOverviewApplicationError('NOT_FOUND', 'The Group was not found');

const unavailable = (message: string) =>
  new GroupOverviewApplicationError('UNAVAILABLE', message);

/**
 * 閲覧者がActiveなGroupの現在Ownerか。Archivedの`myRole = Owner`（ownerAtArchive）や
 * Closing中のOwnerは、招待を操作できないので含めない（ADR §2、2D）。
 */
const isCurrentOwnerOfActive = (
  group: Group,
  viewer: ParticipantSnapshot,
): boolean => {
  const ownerParticipantId = group.ownerParticipantId;
  return (
    group.status === 'Active' &&
    ownerParticipantId !== null &&
    viewer.id.equals(ownerParticipantId)
  );
};

const newestFirst = (
  left: GroupOverviewPendingInvitation,
  right: GroupOverviewPendingInvitation,
): number => {
  if (right.invitedAt.isBefore(left.invitedAt)) {
    return -1;
  }
  if (left.invitedAt.isBefore(right.invitedAt)) {
    return 1;
  }
  if (left.invitationId.value === right.invitationId.value) {
    return 0;
  }
  return left.invitationId.value < right.invitationId.value ? -1 : 1;
};

/** 期限前（`now < expiryAt`）のPendingだけを、並べて上限で切る。Owner譲渡前の招待も含む。 */
const pendingInvitationsOf = (
  group: Group,
  now: UtcInstant,
): GroupOverviewPendingInvitationList => {
  const items = group.invitations
    .filter(
      ({ status, expiryAt }) => status === 'Pending' && now.isBefore(expiryAt),
    )
    .map(({ id, createdAt, expiryAt }): GroupOverviewPendingInvitation =>
      Object.freeze({
        invitationId: id,
        invitedAt: createdAt,
        expiresAt: expiryAt,
      }),
    )
    .sort(newestFirst);
  return Object.freeze({
    items: Object.freeze(
      items.slice(0, GROUP_OVERVIEW_PENDING_INVITATION_LIMIT),
    ),
    hasMore: items.length > GROUP_OVERVIEW_PENDING_INVITATION_LIMIT,
  });
};

/**
 * Group概要のQuery Use Case（#358、ADR `group-overview-and-owner-invitation-cancel-contract`
 * §1〜§3、契約ID GO）。読取Portが`group_actor_access_index`で事前認可し固定版で返した
 * Groupを、`myGroups`と同じ対象者の述語で再認可して要約へ写し、Activeかつ現在Ownerの
 * ときだけ期限前のPending招待を付ける。
 *
 * 索引のmissとLock後の索引の消滅は黙って`NOT_FOUND`、索引行が残るのに再認可が否なら
 * `groupId`だけを通知して同じ`NOT_FOUND`にする。障害と契約違反は一部だけ返さず全体を
 * `UNAVAILABLE`にする。業務状態は変えず、ADR 6AによりSecurity auditも書かない。
 */
export class GroupOverviewQueryService {
  /**
   * @param readPort 索引で事前認可し、固定版のGroupを返すPort。索引のhitは認可の根拠にしない。
   * @param alertPort 索引行が残るのに再認可で否となったGroupの通知先。
   * @param clock Pending招待の期限の判定に使う現在時刻。再認可の後に1回だけ読む。
   */
  constructor(
    private readonly readPort: GroupOverviewReadPort,
    private readonly alertPort: GroupOverviewIntegrityAlertPort,
    private readonly clock: Readonly<{
      /** UTCの現在時刻。失敗すると概要全体を`UNAVAILABLE`にする。 */
      now: () => UtcInstant;
    }>,
  ) {}

  /**
   * @param query 閲覧者と読むGroup。
   * @returns 固定版の要約、`version`、Owner向けPending招待一覧（対象外ならnull）。
   * @throws GroupOverviewApplicationError 対象者でない（`NOT_FOUND`）、または読取・Clock・
   *   通知の障害、Portの契約違反（`UNAVAILABLE`）。元の例外は原因として保持しない。
   */
  async getGroupOverview(query: GetGroupOverviewQuery): Promise<GroupOverview> {
    try {
      return await this.get(query);
    } catch (error) {
      if (error instanceof GroupOverviewApplicationError) {
        throw error;
      }
      throw unavailable('The Group overview could not be read');
    }
  }

  private async get({
    actorSubject,
    groupId,
  }: GetGroupOverviewQuery): Promise<GroupOverview> {
    const result = await this.readPort.readForViewer({ groupId, actorSubject });
    if (result.kind === 'NotIndexed') {
      throw notFound();
    }
    if (result.kind !== 'Read') {
      throw unavailable('The Group overview read port is unavailable');
    }
    const { group, version } = result;
    if (!group.id.equals(groupId) || !isValidGroupVersion(version)) {
      throw unavailable('The read port returned an inconsistent Group');
    }

    const viewer = viewerParticipantOf(group, actorSubject);
    if (viewer === null) {
      await this.alertPort.reportDeniedIndexHit(Object.freeze({ groupId }));
      throw notFound();
    }

    // Lockの待機と再認可より後の時刻で期限を判定する。
    const now = this.clock.now();
    const summary = summarizeForViewer(group, viewer);
    if (summary === null) {
      throw unavailable('The Group has no Participant with join order 1');
    }
    return Object.freeze({
      ...summary,
      version,
      pendingInvitations: isCurrentOwnerOfActive(group, viewer)
        ? pendingInvitationsOf(group, now)
        : null,
    });
  }
}
