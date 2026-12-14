import type {
  ActorSubject,
  Group,
  GroupId,
  ParticipantSnapshot,
  UtcInstant,
} from '../../domain/group.js';
import type {
  MyGroupListIntegrityAlertPort,
  MyGroupListReadPort,
} from '../my-group-list-read-port.js';

/** 一覧で返す最大件数（#305 論点2）。続きの取得は提供しない。 */
export const MY_GROUP_LIST_LIMIT = 50;

export type MyGroupLifecycle = 'Active' | 'Closing' | 'Canceling' | 'Archived';
export type MyGroupRole = 'Owner' | 'Participant';

/** 自分のGroup一覧の1件。表示属性（名前等）を持たず、再認可したGroupだけから作る。 */
export type MyGroupSummary = Readonly<{
  /** 一覧に出すGroup。索引のhitではなく、再認可を通ったGroupだけ。 */
  groupId: GroupId;
  /** Groupの状態から導いた段階。 */
  lifecycle: MyGroupLifecycle;
  /** 自分のParticipantの役割。Archivedは一覧に出るのがownerAtArchiveだけなので常にOwner。 */
  myRole: MyGroupRole;
  /** Active Participantの人数（上限4）。 */
  activeParticipantCount: number;
  /** joinOrder 1の参加者の参加時刻。`Group.create`が作成時刻を入れる。 */
  createdAt: UtcInstant;
  /** 一覧の対象になった自分のParticipantの参加時刻。 */
  joinedAt: UtcInstant;
  /** Archivedで削除できるようになる時刻。Archived以外はnull。 */
  deleteEligibleAt: UtcInstant | null;
  /**
   * 読取PortがLock後に照合したGroupの版。Ownerがコード入力の期待版に使う（#246 §4）。
   * 一覧の時点の値で、後続の変更で古くなりうる。
   */
  version: number;
}>;

export type MyGroupList = Readonly<{
  items: readonly MyGroupSummary[];
  hasMore: boolean;
}>;

export type ListMyGroupsQuery = Readonly<{ actorSubject: ActorSubject }>;

export type MyGroupListApplicationErrorCode = 'UNAVAILABLE';

export class MyGroupListApplicationError extends Error {
  constructor(
    readonly code: MyGroupListApplicationErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'MyGroupListApplicationError';
  }
}

const unavailable = (message: string, cause?: unknown) =>
  new MyGroupListApplicationError(
    'UNAVAILABLE',
    message,
    cause === undefined ? undefined : { cause },
  );

/**
 * 現在Groupを参照できるActorの対象Participantを返す（#305 論点3）。
 * Archived以外は自分のActive Participant、ArchivedはownerAtArchiveだけ。
 * Leftの旧Participantは対象にしない。
 */
const viewerParticipant = (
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

const lifecycleOf = (group: Group): MyGroupLifecycle => {
  if (group.status === 'Closing') {
    return group.closing?.phase === 'Canceling' ? 'Canceling' : 'Closing';
  }
  return group.status;
};

const roleOf = (group: Group, viewer: ParticipantSnapshot): MyGroupRole => {
  if (group.status === 'Archived') {
    return 'Owner';
  }
  const ownerParticipantId = group.ownerParticipantId;
  return ownerParticipantId !== null && viewer.id.equals(ownerParticipantId)
    ? 'Owner'
    : 'Participant';
};

const createdAtOf = (group: Group): UtcInstant => {
  const creator = group.participants.find(({ joinOrder }) => joinOrder === 1);
  if (creator === undefined) {
    throw unavailable('The Group has no Participant with join order 1');
  }
  return creator.joinedAt;
};

const summarize = (
  group: Group,
  version: number,
  viewer: ParticipantSnapshot,
): MyGroupSummary =>
  Object.freeze({
    groupId: group.id,
    lifecycle: lifecycleOf(group),
    myRole: roleOf(group, viewer),
    activeParticipantCount: group.activeParticipantCount,
    createdAt: createdAtOf(group),
    joinedAt: viewer.joinedAt,
    deleteEligibleAt:
      group.status === 'Archived' ? group.deleteEligibleAt : null,
    version,
  });

const isValidVersion = (version: unknown): version is number =>
  typeof version === 'number' && Number.isSafeInteger(version) && version >= 1;

const newestFirst = (left: MyGroupSummary, right: MyGroupSummary): number => {
  if (right.createdAt.isBefore(left.createdAt)) {
    return -1;
  }
  if (left.createdAt.isBefore(right.createdAt)) {
    return 1;
  }
  if (left.groupId.value === right.groupId.value) {
    return 0;
  }
  return left.groupId.value < right.groupId.value ? -1 : 1;
};

/**
 * 自分のGroup一覧のQuery Use Case（#308）。読取Portが固定版で返した候補を
 * 現在状態で再認可し、否となった候補は除外して通知する。`hasMore`は索引のhit数で
 * 決め、競合で除かれた候補も数える（#306 2A）。障害と契約違反は
 * 一部だけ返さず一覧全体を`UNAVAILABLE`にする。
 */
export class MyGroupQueryService {
  constructor(
    private readonly readPort: MyGroupListReadPort,
    private readonly alertPort: MyGroupListIntegrityAlertPort,
  ) {}

  async listMyGroups(query: ListMyGroupsQuery): Promise<MyGroupList> {
    try {
      return await this.list(query.actorSubject);
    } catch (error) {
      if (error instanceof MyGroupListApplicationError) {
        throw error;
      }
      throw unavailable('The Group list could not be read', error);
    }
  }

  private async list(actorSubject: ActorSubject): Promise<MyGroupList> {
    const candidateLimit = MY_GROUP_LIST_LIMIT + 1;
    const result = await this.readPort.readCandidates({
      actorSubject,
      limit: candidateLimit,
    });
    if (result.kind !== 'Read') {
      throw unavailable('The Group list read port is unavailable');
    }
    const candidates = result.groups;
    const { indexHitCount } = result;
    if (
      !Number.isSafeInteger(indexHitCount) ||
      indexHitCount > candidateLimit ||
      candidates.length > indexHitCount
    ) {
      throw unavailable(
        'The read port returned an inconsistent candidate count',
      );
    }
    const groupIds = new Set(candidates.map(({ group }) => group.id.value));
    if (groupIds.size !== candidates.length) {
      throw unavailable('The read port returned a Group more than once');
    }
    if (!candidates.every(({ version }) => isValidVersion(version))) {
      throw unavailable('The read port returned an invalid Group version');
    }

    const summaries: MyGroupSummary[] = [];
    const denied: GroupId[] = [];
    for (const { group, version } of candidates) {
      const viewer = viewerParticipant(group, actorSubject);
      if (viewer === null) {
        denied.push(group.id);
      } else {
        summaries.push(summarize(group, version, viewer));
      }
    }

    for (const groupId of denied) {
      await this.alertPort.reportDeniedIndexHit(Object.freeze({ groupId }));
    }

    return Object.freeze({
      items: Object.freeze(
        summaries.sort(newestFirst).slice(0, MY_GROUP_LIST_LIMIT),
      ),
      hasMore: indexHitCount > MY_GROUP_LIST_LIMIT,
    });
  }
}
