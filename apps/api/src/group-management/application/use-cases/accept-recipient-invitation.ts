import {
  GroupInvariantViolation,
  type ActorSubject,
  type GroupId,
  type GroupInvariantViolationCode,
  type InvitationId,
  type ParticipantId,
  type UtcInstant,
} from '../../domain/group.js';
import { acceptInvitationFingerprint } from '../group-command-service.js';
import type {
  CommandFingerprint,
  GroupCommandResult,
  InvitationAcceptedResult,
  LoadedGroup,
  OperationId,
} from '../group-repository.js';
import type {
  RecipientInvitationAcceptanceDecision,
  RecipientInvitationAcceptancePort,
} from '../recipient-invitation-acceptance-port.js';

/** 宛先本人による受諾のCommand。 */
export type AcceptRecipientInvitationCommand = Readonly<{
  /** 認証で確立した宛先本人。Clientの申告から作らない。 */
  actorSubject: ActorSubject;
  /** Clientが受諾の操作ごとに生成し、結果不明の再試行で再利用するID。 */
  operationId: OperationId;
  /** 受諾するInvitationのGroup。 */
  groupId: GroupId;
  /** 受諾するInvitation。 */
  invitationId: InvitationId;
  /** 本人Pending一覧で得たGroupの版。1以上の安全な整数。 */
  expectedVersion: number;
}>;

/** 受諾が新しいParticipantとLock後の時刻を得るための依存。 */
export type AcceptRecipientInvitationDependencies = Readonly<{
  /** 信頼済みCompositionがCSPRNGによるUUIDv4を注入する。Lock後に1回だけ呼ぶ。 */
  nextParticipantId: () => ParticipantId;
  /** UTCの現在時刻。期限の判定と参加時刻に使い、Lock後に1回だけ読む。 */
  now: () => UtcInstant;
}>;

/**
 * 受諾の失敗の種類（ADR `recipient-invitation-public-contract` §3 受諾）。
 *
 * - `NOT_FOUND`: 宛先索引でhitしない、または期待版の一致後にDomainが受諾を拒否した
 * - `CONFLICT`: 宛先索引でhitし、期待版が一致しない
 * - `OPERATION_MISMATCH`: 同じoperationIdを別の内容・別Commandで使用済み
 * - `INVALID_EXPECTED_VERSION`: 期待版が1以上の安全な整数でない
 * - `UNAVAILABLE`: 障害、COMMIT結果不明で保存成功が見つからない、ADRに列挙のない拒否
 */
export type RecipientInvitationAcceptanceApplicationErrorCode =
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'OPERATION_MISMATCH'
  | 'INVALID_EXPECTED_VERSION'
  | 'UNAVAILABLE';

/** 受諾の失敗。messageと原因にActor、Group、Invitation、digestを含めない。 */
export class RecipientInvitationAcceptanceApplicationError extends Error {
  /**
   * @param code 失敗の種類。
   * @param message 固定の説明。入力値を含めない。
   */
  constructor(
    readonly code: RecipientInvitationAcceptanceApplicationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RecipientInvitationAcceptanceApplicationError';
  }
}

/**
 * 期待版の一致後に`NOT_FOUND`へまとめるDomainの拒否（ADR §3）。宛先本人にも、Invitationの
 * 状態やGroupの人数・在籍を区別して見せない。これ以外の拒否は想定外として`UNAVAILABLE`にする。
 */
const notFoundViolations: ReadonlySet<GroupInvariantViolationCode> =
  new Set<GroupInvariantViolationCode>([
    'GROUP_NOT_ACTIVE',
    'INVITATION_NOT_FOUND',
    'INVITATION_NOT_PENDING',
    'INVITATION_EXPIRED',
    'INVITATION_TARGET_MISMATCH',
    'GROUP_CAPACITY_REACHED',
    'ACTIVE_SUBJECT_DUPLICATED',
  ]);

const failure = (
  code: RecipientInvitationAcceptanceApplicationErrorCode,
  message: string,
) => new RecipientInvitationAcceptanceApplicationError(code, message);

const operationMismatch = () =>
  failure(
    'OPERATION_MISMATCH',
    'The operation ID was already used for a different command',
  );

/**
 * 公開経路から宛先本人がInvitationを受諾するUse Case（#353、ADR
 * `recipient-invitation-public-contract` §3・§5）。
 *
 * 受諾は宛先索引で事前認可するPortの1 Transactionで行う。成功再送の照合を先に行い、宛先索引で
 * hitしない者にはGroupを復号せず`NOT_FOUND`を返す（`CONFLICT`を返さない）。hitした場合だけ、
 * Lock後に固定した版で期待版を照合し（不一致は`CONFLICT`）、既存のDomainの判断へ委ねる。
 * 版をDomainより前に照合する順序は内部Command（#36）と同じである。
 *
 * 既存の内部Command `GroupCommandService.acceptInvitation`とfingerprintと再送のnamespaceを共有し、
 * Domainの判断を重複実装しない。Security auditは書かない（既存の受諾Commandと同じ）。
 */
export class RecipientInvitationAcceptanceService {
  /**
   * @param port 宛先索引で事前認可し、Lock・判断・保存を1 Transactionで行うPort。
   * @param dependencies Lock後に使うParticipantIdの生成とClock。
   */
  constructor(
    private readonly port: RecipientInvitationAcceptancePort,
    private readonly dependencies: AcceptRecipientInvitationDependencies,
  ) {}

  /**
   * @param command 受諾する宛先本人、operation、Group、Invitation、期待版。
   * @returns 保存した受諾、または同じoperationの保存済みの受諾（Group、Invitation、新しい
   *   Participant、保存した版）。
   * @throws RecipientInvitationAcceptanceApplicationError 期待版の形式（I/Oの前）、非宛先・
   *   Domainの拒否（`NOT_FOUND`）、版の不一致（`CONFLICT`）、Mismatch、障害（`UNAVAILABLE`）。
   *   元の例外は原因として保持しない。
   */
  async accept(
    command: AcceptRecipientInvitationCommand,
  ): Promise<InvitationAcceptedResult> {
    const { expectedVersion } = command;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      throw failure(
        'INVALID_EXPECTED_VERSION',
        'The expected Group version must be a positive safe integer',
      );
    }
    const fingerprint = acceptInvitationFingerprint(
      command.groupId,
      command.invitationId,
      expectedVersion,
    );

    let outcome: Awaited<
      ReturnType<RecipientInvitationAcceptancePort['acceptAsRecipient']>
    >;
    try {
      outcome = await this.port.acceptAsRecipient({
        actorSubject: command.actorSubject,
        operationId: command.operationId,
        fingerprint,
        groupId: command.groupId,
        decide: (locked) => this.decide(command, fingerprint, locked),
      });
    } catch {
      outcome = { kind: 'Unavailable' };
    }

    switch (outcome.kind) {
      case 'Committed':
      case 'Replayed':
        return this.expectAccepted(outcome.result);
      case 'NotRecipient':
        throw failure('NOT_FOUND', 'The invitation was not found');
      case 'Rejected':
        throw this.rejected(outcome.rejection);
      case 'OperationMismatch':
        throw operationMismatch();
      case 'Unavailable':
        return this.recoverUnknownResult(command, fingerprint);
    }
  }

  /**
   * Lock後に固定版のGroupで受諾の可否を決める。Portが同期で呼ぶので、I/Oをしない。
   * 例外を外へ出さず、想定外の失敗は`UNAVAILABLE`の拒否にする。
   */
  private decide(
    command: AcceptRecipientInvitationCommand,
    fingerprint: CommandFingerprint,
    locked: LoadedGroup,
  ): RecipientInvitationAcceptanceDecision {
    // 版の照合をDomainより前に置く（#36）。宛先索引でhitした者にだけ届く。
    if (locked.version !== command.expectedVersion) {
      return { kind: 'Reject', rejection: 'CONFLICT' };
    }
    try {
      const participantId = this.dependencies.nextParticipantId();
      const acceptedAt = this.dependencies.now();
      const accepted = locked.group.acceptInvitation({
        actorSubject: command.actorSubject,
        invitationId: command.invitationId,
        participantId,
        acceptedAt,
      });
      return {
        kind: 'Accept',
        request: {
          group: accepted.group,
          expectedVersion: locked.version,
          stateChanged: true,
          membershipChanges: [
            { kind: 'Joined', participantId, at: acceptedAt },
          ],
          invitationChanges: [
            {
              kind: 'Consumed',
              invitationId: command.invitationId,
              participantId,
              at: acceptedAt,
            },
          ],
          groupCloseChanges: [],
          operation: {
            actorSubject: command.actorSubject,
            operationId: command.operationId,
            fingerprint,
          },
          result: {
            kind: 'InvitationAccepted',
            groupId: accepted.group.id,
            invitationId: command.invitationId,
            participantId,
          },
        },
      };
    } catch (error) {
      return {
        kind: 'Reject',
        rejection:
          error instanceof GroupInvariantViolation &&
          notFoundViolations.has(error.code)
            ? 'NOT_FOUND'
            : 'UNAVAILABLE',
      };
    }
  }

  private rejected(
    rejection: 'CONFLICT' | 'NOT_FOUND' | 'UNAVAILABLE',
  ): RecipientInvitationAcceptanceApplicationError {
    switch (rejection) {
      case 'CONFLICT':
        return failure(
          'CONFLICT',
          'The Group has changed since the invitation was read',
        );
      case 'NOT_FOUND':
        return failure('NOT_FOUND', 'The invitation was not found');
      case 'UNAVAILABLE':
        return failure('UNAVAILABLE', 'The invitation could not be accepted');
    }
  }

  /**
   * COMMITの結果が不明な場合と障害の場合に、同じoperationの保存成功を1回だけ照合する（#36）。
   * 新規処理は再実行しない。
   */
  private async recoverUnknownResult(
    command: AcceptRecipientInvitationCommand,
    fingerprint: CommandFingerprint,
  ): Promise<InvitationAcceptedResult> {
    let found: Awaited<
      ReturnType<RecipientInvitationAcceptancePort['findOperation']>
    >;
    try {
      found = await this.port.findOperation(
        command.actorSubject,
        command.operationId,
      );
    } catch {
      throw failure(
        'UNAVAILABLE',
        'The acceptance is unavailable and its result is unknown',
      );
    }
    if (found.kind === 'OperationMismatch') throw operationMismatch();
    if (found.kind === 'Missing') {
      throw failure(
        'UNAVAILABLE',
        'The acceptance is unavailable and its result is unknown',
      );
    }
    if (!found.operation.fingerprint.equals(fingerprint)) {
      throw operationMismatch();
    }
    return this.expectAccepted(found.operation.result);
  }

  private expectAccepted(result: GroupCommandResult): InvitationAcceptedResult {
    if (result.kind !== 'InvitationAccepted') throw operationMismatch();
    return result;
  }
}
