import type { ActorSubject, GroupId } from '../domain/group.js';
import type { LoadedGroup } from './group-repository.js';

/** 本人Pending一覧の候補の読取結果。障害は一部だけ返さず`Unavailable`にまとめる。 */
export type MyPendingInvitationCandidateReadResult =
  | Readonly<{
      kind: 'Read';
      /**
       * 宛先索引でhitし、Lock後にも自分の索引行が残っていたGroupと、そのLockで固定した版。
       * GroupIdの昇順で、件数は要求した`limit`以下。索引のhitは認可の根拠ではないので、
       * 宛先・状態・期限の再認可はApplicationが行う。
       */
      groups: readonly LoadedGroup[];
      /**
       * 索引のhitが`limit`件を超えたか。超えた分はLockも復号もしない。Lock後の再確認で
       * 競合として除いたGroupも、超えたかの判定には数える（ADR §5 一覧の読取4）。
       */
      moreCandidates: boolean;
    }>
  | Readonly<{ kind: 'Unavailable' }>;

/**
 * 本人宛てPending一覧の候補を宛先索引から読む（ADR `recipient-invitation-public-contract`
 * §5 一覧の読取1〜3）。実装は1 Transactionで次を行う。
 *
 * 1. 現行とRetiredの全候補digestで宛先索引を引く。全候補missならGroupを読まず復号もしない
 * 2. hitしたGroup（最大`limit`件）をGroupId昇順に`FOR SHARE`で固定する
 * 3. Lock後に自分の索引行がまだあるかを確かめ、無ければ並行の受諾・取消等との競合として
 *    復号せずに除く
 * 4. 残ったGroupだけを復号し、固定した版と一致することを確かめる
 *
 * 鍵、接続、Lock、復号、版の不一致等の障害は`Unavailable`にする。
 */
export interface MyPendingInvitationListReadPort {
  /**
   * @param input 宛先本人（認証で確立したActor）と、Lock・復号するGroupの上限件数。
   * @returns 固定版のGroupと候補の超過有無、または障害時の`Unavailable`。
   */
  readCandidates(
    input: Readonly<{
      /** 一覧を読む宛先本人。Clientの申告ではなく、認証済みSessionのActor。 */
      recipientSubject: ActorSubject;
      /** Lock・復号するGroupの上限。1以上で、Use Caseの候補上限を超えない。 */
      limit: number;
    }>,
  ): Promise<MyPendingInvitationCandidateReadResult>;
}

/**
 * 宛先索引にhitしたのに再認可で否となったGroupを、索引の不整合として通知する。
 * 宛先のActor、Invitation、Group本文は渡さない。
 */
export interface MyPendingInvitationListIntegrityAlertPort {
  /**
   * @param input 不整合を調べる運用者が対象を特定するためのGroupIdだけ。
   * @throws Error 通知先の失敗。Use Caseは一覧全体を`UNAVAILABLE`にする。
   */
  reportDeniedIndexHit(input: Readonly<{ groupId: GroupId }>): Promise<void>;
}
