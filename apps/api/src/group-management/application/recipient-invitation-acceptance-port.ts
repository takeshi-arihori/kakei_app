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
 * 受諾を保存しない理由。Use CaseがLock後の判断で決め、Portはそのまま返す。
 *
 * - `CONFLICT`: 宛先索引でhitしたGroupの版が期待版と違う（ADR
 *   `recipient-invitation-public-contract` §3）
 * - `NOT_FOUND`: 期待版は一致したが、Domainが受諾を拒否した（Invitationの不在・取消・受諾済み・
 *   期限切れ・他人宛て、GroupがActiveでない、Active 4人、Active重複）
 * - `UNAVAILABLE`: ADRに列挙のないDomainの拒否や、Clock・IDの生成の失敗
 */
export type RecipientInvitationAcceptanceRejection =
  'CONFLICT' | 'NOT_FOUND' | 'UNAVAILABLE';

/** Lock後に固定版のGroupを見て、Use Caseが決める受諾の可否。 */
export type RecipientInvitationAcceptanceDecision =
  | Readonly<{
      /** 受諾を保存する。 */
      kind: 'Accept';
      /**
       * 受諾の保存計画。Groupは固定したGroupと同じID、期待版は固定した版、operationは
       * Portへ渡したActor・operationId・fingerprintと一致しなければならない。一致しなければ
       * Portは保存せず`Unavailable`を返す。
       */
      request: CommitGroupRequest;
    }>
  | Readonly<{
      /** 保存せず、業務状態を変えない。 */
      kind: 'Reject';
      /** 拒否の理由。Portは解釈せず`Rejected`で返す。 */
      rejection: RecipientInvitationAcceptanceRejection;
    }>;

/** 宛先本人による受諾の結果。障害は一部だけ保存せず`Unavailable`にまとめる。 */
export type RecipientInvitationAcceptanceOutcome =
  | Readonly<{
      /** このTransactionで受諾を保存し、commitできた。 */
      kind: 'Committed';
      /** 保存した版を含む結果。 */
      result: GroupCommandResult;
    }>
  | Readonly<{
      /**
       * 同じActor・operationIdの保存成功があり、fingerprintが一致した。宛先索引もGroupも
       * 照合せずに返す（受諾後に自分の索引行が消えていても再送できる）。
       */
      kind: 'Replayed';
      /** 元の保存結果。 */
      result: GroupCommandResult;
    }>
  | Readonly<{
      /**
       * 自分のdigestと`groupId`の宛先索引行が、Lock前またはLock後の再照合でなかった。
       * GroupのLock後に消えていた場合を含め、Groupを復号していない。
       */
      kind: 'NotRecipient';
    }>
  | Readonly<{
      /** Use Caseの判断で保存しなかった。業務状態は変わらない。 */
      kind: 'Rejected';
      /** Use Caseが返した拒否の理由。 */
      rejection: RecipientInvitationAcceptanceRejection;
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
 * 宛先本人による受諾を、宛先索引で事前認可して1 Transactionで保存する（ADR
 * `recipient-invitation-public-contract` §5 受諾の事前認可）。実装は次の順に処理する。
 *
 * 1. 成功再送の照合。hitすれば宛先索引もGroupも見ずに返す
 * 2. 自分のdigest（現行とRetiredの全候補）と`groupId`の宛先索引行。missなら復号せず`NotRecipient`
 * 3. Groupを`FOR UPDATE`で固定し、同じTransactionで同じoperationの成功再送を再照合してから
 *    （並行した同じoperationの成功へ収束させる）、自分の索引行を再照合する。消えていれば
 *    復号せず`NotRecipient`
 * 4. 復号して固定した版と一致することを確かめ、`decide`の判断に従って保存する
 *
 * 索引のhitは認可の根拠にしない。期待版とDomainの判断は`decide`が行う。
 */
export interface RecipientInvitationAcceptancePort {
  /**
   * @param input 受諾する宛先本人、operation、対象Group、Lock後の判断。
   * @returns 保存・再送・非宛先・拒否・Mismatch・障害のいずれか。
   */
  acceptAsRecipient(
    input: Readonly<{
      /** 認証で確立した宛先本人。Clientの申告から作らない。 */
      actorSubject: ActorSubject;
      /** Actor内・全Command共通namespaceのoperationId。 */
      operationId: OperationId;
      /** 再送照合に使う、既存の内部Command `AcceptInvitation`と同じfingerprint。 */
      fingerprint: CommandFingerprint;
      /** 受諾するInvitationのGroup。 */
      groupId: GroupId;
      /**
       * Lock後の索引の再照合と復号の後に1回だけ呼ぶ同期の判断。Lockを持ったまま呼ぶので
       * I/Oをしない。例外を投げた場合、Portは保存せず`Unavailable`を返す。
       */
      decide: (locked: LoadedGroup) => RecipientInvitationAcceptanceDecision;
    }>,
  ): Promise<RecipientInvitationAcceptanceOutcome>;

  /**
   * COMMITの結果が不明なときに、同じoperationの保存成功を照合する。宛先索引やGroupの現在の
   * 状態は条件にしない。
   * @param actorSubject 受諾した宛先本人。
   * @param operationId 受諾のoperationId。
   * @returns 既存Command形式の保存成功、不在、または別actionの保存成功（`OperationMismatch`）。
   * @throws Error 読取・復号の障害。Use Caseは`UNAVAILABLE`にする。
   */
  findOperation(
    actorSubject: ActorSubject,
    operationId: OperationId,
  ): Promise<FindOperationResult>;
}
