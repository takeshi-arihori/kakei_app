import type {
  ActorSubject,
  Group,
  GroupId,
  InvitationId,
  InvitationSnapshot,
  UtcInstant,
} from '../../domain/group.js';
import type {
  MyPendingInvitationListIntegrityAlertPort,
  MyPendingInvitationListReadPort,
} from '../my-pending-invitation-list-read-port.js';

/** 一覧で返す最大件数（ADR `recipient-invitation-public-contract` §2）。続きの取得は提供しない。 */
export const MY_PENDING_INVITATION_LIST_LIMIT = 20;

/** 1回の読取でLock・復号するGroupの上限（ADR §5 一覧の読取2）。 */
export const MY_PENDING_INVITATION_CANDIDATE_LIMIT = 50;

/**
 * 宛先本人へ返す自分宛てPending Invitationの最小項目（ADR §6）。Group名、Ownerの表示名、
 * 他のParticipantや他人宛ての招待は含めない。Groupの閲覧権限にはならない。
 */
export type MyPendingInvitation = Readonly<{
  /** 受諾の入力と、照合番号（先頭8文字）の表示に使う。 */
  invitationId: InvitationId;
  /** 招待されたGroup。自分宛てのPendingがある間だけ宛先へ開示する。 */
  groupId: GroupId;
  /** 読取のLockで固定したGroupの版。受諾の期待版に使う。 */
  groupVersion: number;
  /** Invitationの作成時刻。一覧の並びのKey。 */
  invitedAt: UtcInstant;
  /** Invitationの期限（作成の7日後）。 */
  expiresAt: UtcInstant;
  /** 満員（4人）かを受諾の前に知るための、現在のActive Participant数。 */
  activeParticipantCount: number;
}>;

/** 本人Pending一覧の結果。 */
export type MyPendingInvitationList = Readonly<{
  /** `invitedAt`の新しい順（同時刻は`invitationId`昇順）に最大20件。 */
  items: readonly MyPendingInvitation[];
  /** 21件目以降があるか、索引の候補が50件を超えて読み切れなかったか。 */
  hasMore: boolean;
}>;

/** 本人Pending一覧のQuery。 */
export type ListMyPendingInvitationsQuery = Readonly<{
  /** 認証で確立した宛先本人。Clientの申告から作らない。 */
  actorSubject: ActorSubject;
}>;

/** 一覧の失敗の種類。障害と契約違反をまとめ、内容を区別して外へ出さない。 */
export type MyPendingInvitationListApplicationErrorCode = 'UNAVAILABLE';

/** 本人Pending一覧の失敗。messageと原因にActor、digest、Group本文を含めない。 */
export class MyPendingInvitationListApplicationError extends Error {
  /**
   * @param code 失敗の種類。
   * @param message 固定の説明。入力値を含めない。
   */
  constructor(
    readonly code: MyPendingInvitationListApplicationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MyPendingInvitationListApplicationError';
  }
}

const unavailable = (message: string) =>
  new MyPendingInvitationListApplicationError('UNAVAILABLE', message);

/**
 * 索引のhitを再認可する（ADR §5 一覧の読取2・3）。GroupがActiveで、自分がActive
 * Participantでなく、自分宛てのPendingがあるときだけ、そのPendingを返す。期限はここでは
 * 見ない（期限切れは不整合ではなく、索引が期限で絞らないため）。
 */
const pendingFor = (
  group: Group,
  recipient: ActorSubject,
): readonly InvitationSnapshot[] | null => {
  if (group.status !== 'Active') {
    return null;
  }
  if (
    group.participants.some(
      ({ status, subject }) => status === 'Active' && subject.equals(recipient),
    )
  ) {
    return null;
  }
  const pending = group.invitations.filter(
    ({ status, targetSubject }) =>
      status === 'Pending' && targetSubject.equals(recipient),
  );
  return pending.length === 0 ? null : pending;
};

const newestFirst = (
  left: MyPendingInvitation,
  right: MyPendingInvitation,
): number => {
  if (right.invitedAt.isBefore(left.invitedAt)) {
    return -1;
  }
  if (left.invitedAt.isBefore(right.invitedAt)) {
    return 1;
  }
  if (left.invitationId.value !== right.invitationId.value) {
    return left.invitationId.value < right.invitationId.value ? -1 : 1;
  }
  // InvitationIdはGroup内でだけ一意なので、Groupをまたぐ衝突でも並びを決めておく。
  if (left.groupId.value === right.groupId.value) {
    return 0;
  }
  return left.groupId.value < right.groupId.value ? -1 : 1;
};

const isValidVersion = (version: unknown): version is number =>
  typeof version === 'number' && Number.isSafeInteger(version) && version >= 1;

/**
 * 本人Pending一覧のQuery Use Case（#352、ADR `recipient-invitation-public-contract` §5・§6）。
 * 読取Portが宛先索引から固定版で返した候補を、Clockの現在時刻で再認可して最小項目へ写す。
 * 期限切れは黙って除き、索引行が残るのに自分宛てのPendingがない等の不整合は`groupId`だけを
 * 通知して除く。障害と契約違反は一部だけ返さず一覧全体を`UNAVAILABLE`にする。
 * ADR 5-auditによりSecurity auditは書かない。
 */
export class MyPendingInvitationQueryService {
  /**
   * @param readPort 宛先索引から候補を読むPort。索引のhitは認可の根拠にしない。
   * @param alertPort 再認可で否となった索引のhitの通知先。
   * @param clock 期限の判定に使う現在時刻。候補を読んだ後に1回だけ読む。
   */
  constructor(
    private readonly readPort: MyPendingInvitationListReadPort,
    private readonly alertPort: MyPendingInvitationListIntegrityAlertPort,
    private readonly clock: Readonly<{
      /** UTCの現在時刻。失敗すると一覧全体を`UNAVAILABLE`にする。 */
      now: () => UtcInstant;
    }>,
  ) {}

  /**
   * @param query 宛先本人。
   * @returns 自分宛ての有効なPending Invitationと続きの有無。対象がなければ空の一覧。
   * @throws MyPendingInvitationListApplicationError 読取・Clock・通知の障害、Portの契約違反
   *   （`UNAVAILABLE`）。元の例外は原因として保持しない。
   */
  async listMyPendingInvitations(
    query: ListMyPendingInvitationsQuery,
  ): Promise<MyPendingInvitationList> {
    try {
      return await this.list(query.actorSubject);
    } catch (error) {
      if (error instanceof MyPendingInvitationListApplicationError) {
        throw error;
      }
      throw unavailable('The pending invitation list could not be read');
    }
  }

  private async list(
    recipient: ActorSubject,
  ): Promise<MyPendingInvitationList> {
    const result = await this.readPort.readCandidates({
      recipientSubject: recipient,
      limit: MY_PENDING_INVITATION_CANDIDATE_LIMIT,
    });
    if (result.kind !== 'Read') {
      throw unavailable('The pending invitation read port is unavailable');
    }
    const { groups, moreCandidates } = result;
    if (
      typeof moreCandidates !== 'boolean' ||
      groups.length > MY_PENDING_INVITATION_CANDIDATE_LIMIT ||
      new Set(groups.map(({ group }) => group.id.value)).size !==
        groups.length ||
      !groups.every(({ version }) => isValidVersion(version))
    ) {
      throw unavailable('The read port returned inconsistent candidates');
    }

    // Lockの待機より後の時刻で期限を判定する。
    const now = this.clock.now();
    const items: MyPendingInvitation[] = [];
    const denied: GroupId[] = [];
    for (const { group, version } of groups) {
      const pending = pendingFor(group, recipient);
      if (pending === null) {
        denied.push(group.id);
        continue;
      }
      for (const invitation of pending) {
        if (!now.isBefore(invitation.expiryAt)) {
          continue;
        }
        items.push(
          Object.freeze({
            invitationId: invitation.id,
            groupId: group.id,
            groupVersion: version,
            invitedAt: invitation.createdAt,
            expiresAt: invitation.expiryAt,
            activeParticipantCount: group.activeParticipantCount,
          }),
        );
      }
    }

    for (const groupId of denied) {
      await this.alertPort.reportDeniedIndexHit(Object.freeze({ groupId }));
    }

    items.sort(newestFirst);
    return Object.freeze({
      items: Object.freeze(items.slice(0, MY_PENDING_INVITATION_LIST_LIMIT)),
      hasMore:
        items.length > MY_PENDING_INVITATION_LIST_LIMIT || moreCandidates,
    });
  }
}
