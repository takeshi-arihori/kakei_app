import type { ActorSubject, GroupId } from '../domain/group.js';
import type { LoadedGroup } from './group-repository.js';

export type MyGroupCandidateReadResult =
  | Readonly<{
      kind: 'Read';
      /** 復号したGroupと、Lock後に照合した固定版（`myGroups.version`、#246 §4）。 */
      groups: readonly LoadedGroup[];
      /**
       * Lock前に索引からhitした件数（`limit`以下）。Lock後の再確認で競合として
       * 除いたGroupも数える。`hasMore`はこの件数で決める（#306 2A）。
       */
      indexHitCount: number;
    }>
  | Readonly<{ kind: 'Unavailable' }>;

/**
 * 自分のGroup一覧の候補を読む。Group一覧ADR（#305）の論点4に従い、実装は1 Transactionで
 * Actor単位の索引から作成の新しい順に最大`limit`件を引き、GroupId昇順に固定版で読み、
 * 復号したGroupを版の不一致がないと確かめてから、その版と一緒に返す。Lock後に自分の索引行が
 * 消えていたGroupは、退出等との競合として復号せずに除く（#306 2A）。
 *
 * 索引のhitは認可の根拠ではない。返したGroupの再認可はApplicationが行う。
 * Lock、接続、復号、版不一致等の障害は一部だけ返さず`Unavailable`にする。
 * 索引のmissでは復号しない（存在非開示）。
 */
export interface MyGroupListReadPort {
  readCandidates(
    input: Readonly<{ actorSubject: ActorSubject; limit: number }>,
  ): Promise<MyGroupCandidateReadResult>;
}

/**
 * 索引にhitしたが再認可で否となったGroupを、索引の不整合として通知する。
 * ActorやGroupの内容は渡さない。
 */
export interface MyGroupListIntegrityAlertPort {
  reportDeniedIndexHit(input: Readonly<{ groupId: GroupId }>): Promise<void>;
}
