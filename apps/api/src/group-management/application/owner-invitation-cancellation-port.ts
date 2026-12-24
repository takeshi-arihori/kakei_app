import type { ActorSubject, GroupId } from '../domain/group.js';
import type {
  CommandFingerprint,
  CommitGroupRequest,
  FindOperationResult,
  GroupCommandResult,
  LoadedGroup,
  OperationId,
} from './group-repository.js';

/**
 * 取消を保存しない理由。Use CaseがLock後の判断で決め、Portはそのまま返す。
 *
 * - `CONFLICT`: access索引でhitしたGroupの版が期待版と違う（ADR
 *   `group-overview-and-owner-invitation-cancel-contract` §4の手順5。在籍者だけが受ける）
 * - `NOT_FOUND`: 期待版は一致したが、Domainが取消を拒否した（現在Ownerでない、Groupが
 *   Activeでない、Invitationの不在・取消済み・受諾済み・期限切れ）
 * - `UNAVAILABLE`: ADRに列挙のないDomainの拒否や、Clockの失敗
 */
export type OwnerInvitationCancellationRejection =
  'CONFLICT' | 'NOT_FOUND' | 'UNAVAILABLE';

/** Lock後に固定版のGroupを見て、Use Caseが決める取消の可否。 */
export type OwnerInvitationCancellationDecision =
  | Readonly<{
      /** 取消を保存する。 */
      kind: 'Cancel';
      /**
       * 取消の保存計画。Groupは固定したGroupと同じID、期待版は固定した版、operationは
       * Portへ渡したActor・operationId・fingerprintと一致し、結果は`InvitationCancelled`で
       * なければならない。一致しなければPortは保存せず`Unavailable`を返す。
       */
      request: CommitGroupRequest;
    }>
  | Readonly<{
      /** 保存せず、業務状態を変えない。 */
      kind: 'Reject';
      /** 拒否の理由。Portは解釈せず`Rejected`で返す。 */
      rejection: OwnerInvitationCancellationRejection;
    }>;

/** Ownerによる取消の結果。障害は一部だけ保存せず`Unavailable`にまとめる。 */
export type OwnerInvitationCancellationOutcome =
  | Readonly<{
      /** このTransactionで取消を保存し、commitできた。 */
      kind: 'Committed';
      /** 保存した版を含む結果。 */
      result: GroupCommandResult;
    }>
  | Readonly<{
      /**
       * 同じActor・operationIdの保存成功があり、fingerprintが一致した。access索引もGroupも
       * 照合せずに返す（Owner譲渡や退出の後でも再送できる。#36）。
       */
      kind: 'Replayed';
      /** 元の保存結果。 */
      result: GroupCommandResult;
    }>
  | Readonly<{
      /**
       * 自分のdigestと`groupId`のaccess索引行が、Lock前またはLock後の再照合でなかった。
       * Lock待ちの間にGroup行が消えた場合を含め、Groupを復号していない。
       */
      kind: 'NotIndexed';
    }>
  | Readonly<{
      /** Use Caseの判断で保存しなかった。業務状態は変わらない。 */
      kind: 'Rejected';
      /** Use Caseが返した拒否の理由。 */
      rejection: OwnerInvitationCancellationRejection;
    }>
  | Readonly<{
      /** 同じoperationIdを別の内容・別Commandで使用済み。業務状態は変わらない。 */
      kind: 'OperationMismatch';
    }>
  | Readonly<{
      /**
       * 鍵・接続・SQL・Lock・復号・版の不一致・保存の障害、または保存計画の契約違反。
       * COMMIT送信後の障害では保存されたかが不明なので、呼出し側は同じoperationで照合する。
       */
      kind: 'Unavailable';
    }>;

/**
 * Ownerによる招待の取消を、`group_actor_access_index`で事前認可して1 Transactionで保存する
 * （ADR `group-overview-and-owner-invitation-cancel-contract` §4）。実装は次の順に処理する。
 *
 * 1. 成功再送の照合。hitすればaccess索引もGroupも見ずに返す
 * 2. Group単位の用途鍵による自分の現行版digestと`groupId`のaccess索引行。missなら復号せず
 *    `NotIndexed`
 * 3. Groupを`FOR UPDATE`で固定し、同じTransactionで成功再送を再照合してから（並行した同じ
 *    operationの成功へ収束させる）、自分の索引行を再照合する。消えていれば復号せず`NotIndexed`
 * 4. 復号して固定した版と一致することを確かめ、`decide`の判断に従って保存する（宛先索引は
 *    State Writerが同じTransactionで置き換える）
 *
 * 索引のhitは認可の根拠にしない。期待版とDomainの判断（現在Owner等）は`decide`が行う。
 */
export interface OwnerInvitationCancellationPort {
  /**
   * @param input 取り消す操作者、operation、対象Group、Lock後の判断。
   * @returns 保存・再送・索引にない・拒否・Mismatch・障害のいずれか。
   */
  cancelAsOwner(
    input: Readonly<{
      /** 認証で確立した操作者。Clientの申告から作らない。 */
      actorSubject: ActorSubject;
      /** Actor内・全Command共通namespaceのoperationId。 */
      operationId: OperationId;
      /** 再送照合に使う、既存の内部Command `CancelInvitation`と同じfingerprint。 */
      fingerprint: CommandFingerprint;
      /** 取り消すInvitationのGroup。 */
      groupId: GroupId;
      /**
       * Lock後の索引の再照合と復号の後に1回だけ呼ぶ同期の判断。Lockを持ったまま呼ぶので
       * I/Oをしない。例外を投げた場合、Portは保存せず`Unavailable`を返す。
       */
      decide: (locked: LoadedGroup) => OwnerInvitationCancellationDecision;
    }>,
  ): Promise<OwnerInvitationCancellationOutcome>;

  /**
   * COMMITの結果が不明なときに、同じoperationの保存成功を照合する。access索引やGroupの現在の
   * 状態は条件にしない。
   * @param actorSubject 取り消した操作者。
   * @param operationId 取消のoperationId。
   * @returns 既存Command形式の保存成功、不在、または別actionの保存成功（`OperationMismatch`）。
   * @throws Error 読取・復号の障害。Use Caseは`UNAVAILABLE`にする。
   */
  findOperation(
    actorSubject: ActorSubject,
    operationId: OperationId,
  ): Promise<FindOperationResult>;
}
