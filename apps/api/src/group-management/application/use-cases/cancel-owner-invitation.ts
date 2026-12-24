import {
  GroupInvariantViolation,
  type ActorSubject,
  type GroupId,
  type GroupInvariantViolationCode,
  type InvitationId,
  type UtcInstant,
} from '../../domain/group.js';
import { cancelInvitationFingerprint } from '../group-command-service.js';
import type {
  CommandFingerprint,
  GroupCommandResult,
  LoadedGroup,
  OperationId,
} from '../group-repository.js';
import type {
  OwnerInvitationCancellationDecision,
  OwnerInvitationCancellationOutcome,
  OwnerInvitationCancellationPort,
  OwnerInvitationCancellationRejection,
} from '../owner-invitation-cancellation-port.js';

/** Ownerによる招待取消のCommand。 */
export type CancelOwnerInvitationCommand = Readonly<{
  /** 認証で確立した操作者。Clientの申告から作らない。 */
  actorSubject: ActorSubject;
  /** Clientが取消の操作ごとに生成し、結果不明の再試行で再利用するID。 */
  operationId: OperationId;
  /** 取り消すInvitationのGroup。 */
  groupId: GroupId;
  /** 取り消すInvitation。 */
  invitationId: InvitationId;
  /** Group概要で得たGroupの版。1以上で、+1してもsafe integerの整数。 */
  expectedVersion: number;
}>;

/** 取消がLock後の時刻を得るための依存。 */
export type CancelOwnerInvitationDependencies = Readonly<{
  /** UTCの現在時刻。期限の判定と取消時刻に使い、期待版の一致後に1回だけ読む。 */
  now: () => UtcInstant;
}>;

/**
 * 取消の結果。ADR `group-overview-and-owner-invitation-cancel-contract` §4のとおり`version`を
 * 返さない（成功再送で古い版が返るため）。Clientは概要を取り直して新しい版を得る。
 */
export type OwnerInvitationCancelled = Readonly<{
  /** 取り消したInvitationのGroup。 */
  groupId: GroupId;
  /** 取り消したInvitation。 */
  invitationId: InvitationId;
}>;

/**
 * 取消の失敗の種類（ADR `group-overview-and-owner-invitation-cancel-contract` §4・§10）。
 *
 * - `NOT_FOUND`: access索引でhitしない、または期待版の一致後にDomainが取消を拒否した
 * - `CONFLICT`: access索引でhitし、期待版が一致しない（在籍者だけが受ける）
 * - `OPERATION_MISMATCH`: 同じoperationIdを別の内容・別Commandで使用済み
 * - `INVALID_EXPECTED_VERSION`: 期待版が1以上で+1してもsafe integerの整数でない
 *   （公開経路ではPresentationが先に`INVALID_INPUT`で拒否する）
 * - `UNAVAILABLE`: 障害、結果不明で保存成功が見つからない、ADRに列挙のない拒否
 */
export type OwnerInvitationCancellationApplicationErrorCode =
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'OPERATION_MISMATCH'
  | 'INVALID_EXPECTED_VERSION'
  | 'UNAVAILABLE';

/** 取消の失敗。messageと原因にActor、Group、Invitation、digestを含めない。 */
export class OwnerInvitationCancellationApplicationError extends Error {
  /**
   * @param code 失敗の種類。
   * @param message 固定の説明。入力値を含めない。
   */
  constructor(
    readonly code: OwnerInvitationCancellationApplicationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OwnerInvitationCancellationApplicationError';
  }
}

/**
 * 期待版の一致後に`NOT_FOUND`へまとめるDomainの拒否（ADR §4の手順6）。在籍者にも、
 * 現在Ownerか、Groupの状態、Invitationの状態を区別して見せない。これ以外の拒否は想定外として
 * `UNAVAILABLE`にする。
 */
const notFoundViolations: ReadonlySet<GroupInvariantViolationCode> =
  new Set<GroupInvariantViolationCode>([
    'NOT_CURRENT_OWNER',
    'GROUP_NOT_ACTIVE',
    'INVITATION_NOT_FOUND',
    'INVITATION_NOT_PENDING',
    'INVITATION_EXPIRED',
  ]);

const failure = (
  code: OwnerInvitationCancellationApplicationErrorCode,
  message: string,
) => new OwnerInvitationCancellationApplicationError(code, message);

const operationMismatch = () =>
  failure(
    'OPERATION_MISMATCH',
    'The operation ID was already used for a different command',
  );

const notFound = () => failure('NOT_FOUND', 'The invitation was not found');

const isAcceptableExpectedVersion = (value: number): boolean =>
  Number.isSafeInteger(value) && value >= 1 && Number.isSafeInteger(value + 1);

/**
 * 公開経路から現在OwnerがPending招待を取り消すUse Case（#359、ADR
 * `group-overview-and-owner-invitation-cancel-contract` §4・契約OC）。
 *
 * 取消は`group_actor_access_index`で事前認可するPortの1 Transactionで行う。成功再送の照合を
 * 先に行い、access索引でhitしない者（不在、非在籍、Left、自分宛てのPendingだけの非在籍者、
 * 別Groupの在籍者）にはGroupを復号せず`NOT_FOUND`を返す（`CONFLICT`を返さない）。hitした
 * 在籍者だけ、Lock後に固定した版で期待版を照合し（不一致は`CONFLICT`）、既存のDomainの判断へ
 * 委ねる。版をDomainより前に照合する順序は内部Command（#36）と同じである。
 *
 * 既存の内部Command `GroupCommandService.cancelInvitation`とfingerprintと再送のnamespaceを
 * 共有し、Domainの判断を重複実装しない。Security auditとGMの招待Auditは書かず（ADR 6A）、
 * Rateも掛けない（5A）。
 */
export class OwnerInvitationCancellationService {
  /**
   * @param port access索引で事前認可し、Lock・判断・保存を1 Transactionで行うPort。
   * @param dependencies Lock後に使うClock。
   */
  constructor(
    private readonly port: OwnerInvitationCancellationPort,
    private readonly dependencies: CancelOwnerInvitationDependencies,
  ) {}

  /**
   * @param command 取り消す操作者、operation、Group、Invitation、期待版。
   * @returns 保存した取消、または同じoperationの保存済みの取消の`groupId`と`invitationId`。
   * @throws OwnerInvitationCancellationApplicationError 期待版の形式（I/Oの前）、索引にない・
   *   Domainの拒否（`NOT_FOUND`）、版の不一致（`CONFLICT`）、Mismatch、障害（`UNAVAILABLE`）。
   *   元の例外は原因として保持しない。
   */
  async cancel(
    command: CancelOwnerInvitationCommand,
  ): Promise<OwnerInvitationCancelled> {
    if (!isAcceptableExpectedVersion(command.expectedVersion)) {
      throw failure(
        'INVALID_EXPECTED_VERSION',
        'The expected Group version is out of range',
      );
    }
    const fingerprint = cancelInvitationFingerprint(
      command.groupId,
      command.invitationId,
      command.expectedVersion,
    );

    let outcome: OwnerInvitationCancellationOutcome;
    try {
      outcome = await this.port.cancelAsOwner({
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
        return this.expectCancelled(outcome.result);
      case 'NotIndexed':
        throw notFound();
      case 'Rejected':
        throw this.rejected(outcome.rejection);
      case 'OperationMismatch':
        throw operationMismatch();
      case 'Unavailable':
        return this.recoverUnknownResult(command, fingerprint);
    }
  }

  /**
   * Lock後に固定版のGroupで取消の可否を決める。Portが同期で呼ぶので、I/Oをしない。
   * 例外を外へ出さず、想定外の失敗は`UNAVAILABLE`の拒否にする。
   */
  private decide(
    command: CancelOwnerInvitationCommand,
    fingerprint: CommandFingerprint,
    locked: LoadedGroup,
  ): OwnerInvitationCancellationDecision {
    // 版の照合をDomainとClockより前に置く（#36）。access索引でhitした在籍者にだけ届く。
    if (locked.version !== command.expectedVersion) {
      return { kind: 'Reject', rejection: 'CONFLICT' };
    }
    try {
      const cancelledAt = this.dependencies.now();
      const cancelled = locked.group.cancelInvitation({
        actorSubject: command.actorSubject,
        invitationId: command.invitationId,
        cancelledAt,
      });
      return {
        kind: 'Cancel',
        request: {
          group: cancelled.group,
          expectedVersion: locked.version,
          stateChanged: true,
          membershipChanges: [],
          invitationChanges: [
            {
              kind: 'Cancelled',
              invitationId: command.invitationId,
              at: cancelledAt,
            },
          ],
          groupCloseChanges: [],
          operation: {
            actorSubject: command.actorSubject,
            operationId: command.operationId,
            fingerprint,
          },
          result: {
            kind: 'InvitationCancelled',
            groupId: cancelled.group.id,
            invitationId: command.invitationId,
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
    rejection: OwnerInvitationCancellationRejection,
  ): OwnerInvitationCancellationApplicationError {
    switch (rejection) {
      case 'CONFLICT':
        return failure(
          'CONFLICT',
          'The Group has changed since the invitation was read',
        );
      case 'NOT_FOUND':
        return notFound();
      case 'UNAVAILABLE':
        return failure('UNAVAILABLE', 'The invitation could not be cancelled');
    }
  }

  /**
   * COMMITの結果が不明な場合と障害の場合に、同じoperationの保存成功を1回だけ照合する（#36）。
   * 新規処理は再実行しない。
   */
  private async recoverUnknownResult(
    command: CancelOwnerInvitationCommand,
    fingerprint: CommandFingerprint,
  ): Promise<OwnerInvitationCancelled> {
    let found: Awaited<
      ReturnType<OwnerInvitationCancellationPort['findOperation']>
    >;
    try {
      found = await this.port.findOperation(
        command.actorSubject,
        command.operationId,
      );
    } catch {
      throw failure(
        'UNAVAILABLE',
        'The cancellation is unavailable and its result is unknown',
      );
    }
    if (found.kind === 'OperationMismatch') throw operationMismatch();
    if (found.kind === 'Missing') {
      throw failure(
        'UNAVAILABLE',
        'The cancellation is unavailable and its result is unknown',
      );
    }
    if (!found.operation.fingerprint.equals(fingerprint)) {
      throw operationMismatch();
    }
    return this.expectCancelled(found.operation.result);
  }

  /** 保存結果から`version`を落とし、`groupId`と`invitationId`だけを返す。 */
  private expectCancelled(
    result: GroupCommandResult,
  ): OwnerInvitationCancelled {
    if (result.kind !== 'InvitationCancelled') throw operationMismatch();
    return Object.freeze({
      groupId: result.groupId,
      invitationId: result.invitationId,
    });
  }
}
