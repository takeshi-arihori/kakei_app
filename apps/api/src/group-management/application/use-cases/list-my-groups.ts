import type { ActorSubject, GroupId } from '../../domain/group.js';
import type {
  MyGroupListIntegrityAlertPort,
  MyGroupListReadPort,
} from '../my-group-list-read-port.js';
import {
  isValidGroupVersion,
  summarizeForViewer,
  viewerParticipantOf,
  type GroupViewerLifecycle,
  type GroupViewerRole,
  type GroupViewerSummary,
} from './group-viewer-summary.js';

/** 一覧で返す最大件数（#305 論点2）。続きの取得は提供しない。 */
export const MY_GROUP_LIST_LIMIT = 50;

/** 一覧の1件の段階。Group概要と共有する`GroupViewerLifecycle`の別名。 */
export type MyGroupLifecycle = GroupViewerLifecycle;
/** 一覧の1件の役割。Group概要と共有する`GroupViewerRole`の別名。 */
export type MyGroupRole = GroupViewerRole;

/**
 * 自分のGroup一覧の1件。7項目の意味と導出はGroup概要と共有する（`group-viewer-summary.ts`）。
 * Archivedは一覧に出るのがownerAtArchiveだけなので、`myRole`は常にOwner。
 */
export type MyGroupSummary = GroupViewerSummary &
  Readonly<{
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
    if (!candidates.every(({ version }) => isValidGroupVersion(version))) {
      throw unavailable('The read port returned an invalid Group version');
    }

    const summaries: MyGroupSummary[] = [];
    const denied: GroupId[] = [];
    for (const { group, version } of candidates) {
      const viewer = viewerParticipantOf(group, actorSubject);
      if (viewer === null) {
        denied.push(group.id);
        continue;
      }
      const summary = summarizeForViewer(group, viewer);
      if (summary === null) {
        throw unavailable('The Group has no Participant with join order 1');
      }
      summaries.push(Object.freeze({ ...summary, version }));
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
