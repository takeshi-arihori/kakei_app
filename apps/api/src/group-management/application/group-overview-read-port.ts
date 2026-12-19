import type { ActorSubject, GroupId } from '../domain/group.js';
import type { LoadedGroup } from './group-repository.js';

/** Group概要の読取結果。障害は一部だけ返さず`Unavailable`にまとめる。 */
export type GroupOverviewReadResult =
  /**
   * 索引にhitし、Lock後にも自分の索引行が残っていたGroupと、そのLockで固定した版。
   * 索引のhitは認可の根拠ではないので、対象者の再認可はApplicationが行う。
   */
  | Readonly<{ kind: 'Read' } & LoadedGroup>
  /**
   * 索引のmiss、またはLock待ちの間に自分の索引行（かGroup行）が消えていた。
   * どちらもGroupを復号していない。不在と権限外を区別しないので、理由を持たない。
   */
  | Readonly<{ kind: 'NotIndexed' }>
  /** 鍵、接続、SQL、Lock、復号、版の不一致等の障害。原因・入力・digestは持たない。 */
  | Readonly<{ kind: 'Unavailable' }>;

/**
 * Group概要のGroupを読む（ADR `group-overview-and-owner-invitation-cancel-contract` §3の
 * 判定順2〜4）。実装は1 Transactionで次を行い、commitしてから返す。
 *
 * 1. `group_actor_access_index`を、Group単位の用途鍵による現行版のdigestで照会する。
 *    missならGroupを読まず復号もしない（`NotIndexed`）
 * 2. hitならGroupの保存行を`FOR SHARE`で固定する
 * 3. 同じTransactionで索引を再照合し、消えていれば復号せず`NotIndexed`にする
 * 4. 復号し、固定した版と一致することを確かめる
 *
 * 鍵、接続、Lock、復号、版の不一致等の障害は`Unavailable`にする。
 */
export interface GroupOverviewReadPort {
  /**
   * @param input 読むGroupと閲覧者。
   * @returns 固定版のGroup、索引にない（`NotIndexed`）、または障害時の`Unavailable`。
   */
  readForViewer(
    input: Readonly<{
      /** 読むGroup。形式はPresentationが検査済み。 */
      groupId: GroupId;
      /** 閲覧者。Clientの申告ではなく、認証済みSessionのActor。 */
      actorSubject: ActorSubject;
    }>,
  ): Promise<GroupOverviewReadResult>;
}

/**
 * 索引にhitし、Lock後も索引行が残っていたのに再認可で否となったGroupを、索引の不整合として
 * 通知する。Actor、digest、Group本文は渡さない。
 */
export interface GroupOverviewIntegrityAlertPort {
  /**
   * @param input 不整合を調べる運用者が対象を特定するためのGroupIdだけ。
   * @throws Error 通知先の失敗。Use Caseは概要全体を`UNAVAILABLE`にする。
   */
  reportDeniedIndexHit(input: Readonly<{ groupId: GroupId }>): Promise<void>;
}
