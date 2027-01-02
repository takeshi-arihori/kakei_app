import type { GroupPolicyDigestPort } from '../../application/group-policy-digest.js';
import {
  MEMBERSHIP_NOT_AVAILABLE,
  type MembershipNotAvailable,
} from '../../application/membership-judgment.js';
import { viewerParticipantOf } from '../../application/use-cases/group-viewer-summary.js';
import { ActorSubject, GroupId, type Group } from '../../domain/group.js';
import {
  readAccessIndexedGroup,
  type AccessIndexedGroupDecryption,
} from './access-indexed-group-read.js';
import { prepareGroupActorAccessIndexLookup } from './group-actor-access-index.js';
import type { GroupSqlQuery } from './group-storage-contracts.js';

/**
 * 在籍確認で、索引行が残るのに操作者が閲覧の対象者でなかったGroupの通知。Actor、digest、
 * Group本文、用途は含めない。
 */
export type MembershipIntegritySignal<Kind extends string> = Readonly<{
  /** 固定の種別。どのContextのための在籍確認で起きた索引の不整合かを示す。 */
  kind: Kind;
  /** 不整合のあったGroupのID（Random UUID）。 */
  groupId: string;
}>;

/** 在籍確認が必要とする依存。PoolとTransactionの制御を受け取らない。 */
export type MembershipConfirmationDependencies<SignalKind extends string> =
  AccessIndexedGroupDecryption &
    Readonly<{
      /**
       * 書込と同じGroup単位の用途鍵。現行版のdigestだけで照会する。不在のGroupにも同じように
       * digestを返すこと。失敗させると、Groupの有無が障害として利用者に分かる。
       */
      accessIndexDigests: Pick<GroupPolicyDigestPort, 'digest'>;
      /**
       * 索引の不整合の通知先。呼出し側のTransactionとLockの中で完了を待つので、短時間で終えること。
       * 失敗すると在籍確認全体を障害にする。
       */
      onDeniedIndexHit: (
        signal: MembershipIntegritySignal<SignalKind>,
      ) => void | Promise<void>;
    }>;

/** 在籍確認の対象。 */
export type MembershipConfirmationInput = Readonly<{
  /** 小文字canonicalのUUID。 */
  groupId: string;
  /** 認証で確立した操作者・閲覧者。Clientの申告から作らない。 */
  actorSubject: string;
}>;

/** 接続を取る前の準備を終えた在籍確認。 */
export type PreparedMembershipConfirmation<Result> = Readonly<{
  /**
   * 借りたquery能力で、索引照会 → Group行の`FOR SHARE` → 索引の再照合 → 復号 → 判断を行う。
   * 1つのTransactionで1回だけ呼ぶ。Lockは呼出し側のTransactionが終わるまで残る。
   * @param query 呼出し側が開始したREAD COMMITTEDのTransactionのquery能力。保持し続けない。
   * @returns 在籍の判断、または理由を区別しない`NotAvailable`。
   * @throws Error SQL・Lock・復号・版の不一致・通知先の障害。用途ごとの例外型とする。
   */
  confirm(query: GroupSqlQuery): Promise<Result>;
}>;

/** 在籍確認を求めるContextごとに変わるもの。 */
export type MembershipConfirmationPurpose<
  Result,
  SignalKind extends string,
> = Readonly<{
  /** Lockで固定した版のGroupから結果を決める純粋な判断。 */
  judge: (group: Group, actorSubject: ActorSubject) => Result;
  /** 索引の不整合の通知に付ける固定の種別。 */
  signalKind: SignalKind;
  /** 原因・入力・識別子を持たない例外を作る。 */
  unavailable: () => Error;
}>;

/**
 * 他のContextのための在籍確認に共通の、準備と順序。鍵の処理を待つ間に接続を占有しないよう、
 * 接続を取る前に索引のdigestを求める。GMの表への`SELECT`だけを行い、commit・rollback・接続の
 * 解放をしない。
 * @param dependencies 復号、索引の用途鍵、不整合の通知先。
 * @param input 対象のGroupと操作者。不在のGroupも障害にしない。
 * @param purpose 判断、通知の種別、例外。
 * @returns Transactionの中で1回だけ呼ぶ在籍確認。
 * @throws Error 入力の形、鍵、digestの障害。`purpose.unavailable`の例外とする。
 */
export const prepareMembershipConfirmation = <
  Result,
  SignalKind extends string,
>(
  dependencies: MembershipConfirmationDependencies<SignalKind>,
  input: MembershipConfirmationInput,
  purpose: MembershipConfirmationPurpose<Result, SignalKind>,
): Promise<PreparedMembershipConfirmation<Result | MembershipNotAvailable>> => {
  const orUnavailable = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch {
      // SQL・鍵・通知先の例外は、入力や識別子を含みうるので引き継がない。
      throw purpose.unavailable();
    }
  };
  return orUnavailable(async () => {
    const groupId = GroupId.from(input.groupId);
    const actorSubject = ActorSubject.from(input.actorSubject);
    const lookup = await prepareGroupActorAccessIndexLookup(
      dependencies.accessIndexDigests,
      groupId,
      actorSubject,
    );
    return Object.freeze({
      confirm: (query: GroupSqlQuery) =>
        orUnavailable(async () => {
          const loaded = await readAccessIndexedGroup(
            query,
            groupId,
            lookup,
            dependencies,
          );
          if (loaded === null) {
            return MEMBERSHIP_NOT_AVAILABLE;
          }
          // 索引に載る条件はGroup概要の対象者と同じ。満たさないのに行が残るときだけが不整合で、
          // Closing中のActive参加者の操作を断るのは正常である。
          if (viewerParticipantOf(loaded.group, actorSubject) === null) {
            await dependencies.onDeniedIndexHit(
              Object.freeze({
                kind: purpose.signalKind,
                groupId: groupId.value,
              }),
            );
          }
          return purpose.judge(loaded.group, actorSubject);
        }),
    });
  });
};
