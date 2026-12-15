import { RecipientCodeSecret } from '../../../shared/application/authentication/recipient-code-input.js';
import {
  isSessionCredential,
  type SessionCredential,
} from '../../../shared/application/authentication/session-credential.js';
import type {
  AuthenticationClock,
  AuthenticatedActor,
} from '../../../shared/application/authentication/authentication-ports.js';
import type {
  AuthenticationSerializedValue,
  AuthenticationTransactionScope,
} from '../../../shared/application/authentication/authentication-transaction-scope.js';
import type {
  RecipientCodeConflict,
  RecipientCodeOperationMismatch,
  RecipientCodeSessionPort,
  RecipientCodeUnavailableToActor,
  RecipientCodeUseResult,
} from '../../../shared/application/authentication/recipient-code-ports.js';
import {
  ActorSubject,
  GroupId,
  GroupInvariantViolation,
  InvitationId,
  UtcInstant,
  type GroupInvariantViolationCode,
} from '../../domain/group.js';
import { GroupCommandApplicationError } from '../group-command-service.js';
import {
  CommandFingerprint,
  OperationId,
  type InvitationCreatedResult,
} from '../group-repository.js';
import { recipientCodeInvitationFingerprint } from '../group-policy-digest.js';
import type { RecipientCodeRequestProofPort } from '../recipient-code-request-proof.js';
import type {
  RecipientInvitationRepository,
  StoredRecipientInvitationOperation,
} from '../recipient-invitation-repository.js';

/** Client入力だけ。caller/宛先/Role/codeIdは有効leaseのfactsから得る。 */
export interface CreateInvitationFromRecipientCodeCommand {
  /** 本人のSessionとCSRF Tokenの不透明なhandle。中身を読まず専用leaseへ渡し、結果へ保存しない。 */ readonly credential: SessionCredential;
  /** 最初のawait前に固定する不変VO。保護operationにも原値を保存しない。 */ readonly code: RecipientCodeSecret;
  /** Clientが指定できる対象Group。認可はscope内のloadとDomainで行う。 */ readonly groupId: GroupId;
  /** 変更前の正のsafe integer。 */ readonly expectedVersion: number;
  /** Actor内・全Command/全Group共通。 */ readonly operationId: OperationId;
}

// 同じoperationIdを別の内容・別Commandで使用済み。業務を書かずにleaseが拒否Auditだけをcommitする（#333）。
const mismatch = (): RecipientCodeOperationMismatch =>
  Object.freeze({ status: 'operation-mismatch' });
const notFound = (): RecipientCodeUnavailableToActor =>
  Object.freeze({ status: 'unavailable-to-actor' });
const conflict = (): RecipientCodeConflict =>
  Object.freeze({ status: 'conflict' });
/**
 * 期待版の一致後に`unavailable-to-actor`（公開`NOT_FOUND`）へまとめるDomainの拒否（ADR §3）。
 * 現在Ownerでない、Active以外（Closing・Archived）、Active 4人、自己招待を含む宛先のActive重複。
 * これ以外（Owner不在の不整合、Server生成IDの衝突等）は想定外として障害にする（#353と同じ）。
 */
const notFoundViolations: ReadonlySet<GroupInvariantViolationCode> =
  new Set<GroupInvariantViolationCode>([
    'NOT_CURRENT_OWNER',
    'GROUP_NOT_ACTIVE',
    'GROUP_CAPACITY_REACHED',
    'ACTIVE_SUBJECT_DUPLICATED',
  ]);
const unavailable = (): never => {
  throw new GroupCommandApplicationError(
    'UNAVAILABLE',
    'Recipient invitation unavailable',
  );
};
const snapshot = (
  command: CreateInvitationFromRecipientCodeCommand,
): CreateInvitationFromRecipientCodeCommand => {
  try {
    if (
      !command ||
      typeof command !== 'object' ||
      (Object.getPrototypeOf(command) !== Object.prototype &&
        Object.getPrototypeOf(command) !== null)
    )
      return unavailable();
    const fields = [
      'credential',
      'code',
      'groupId',
      'expectedVersion',
      'operationId',
    ];
    const keys = Reflect.ownKeys(command);
    if (
      keys.length !== fields.length ||
      keys.some(
        (k) =>
          typeof k !== 'string' ||
          !fields.includes(k) ||
          !Object.getOwnPropertyDescriptor(command, k)?.enumerable ||
          !('value' in Object.getOwnPropertyDescriptor(command, k)!),
      )
    )
      return unavailable();
    if (
      // 中身は開かず、parseが作った本物のhandleかだけを確かめる。
      !isSessionCredential(command.credential) ||
      !(command.code instanceof RecipientCodeSecret) ||
      Object.getPrototypeOf(command.code) !== RecipientCodeSecret.prototype ||
      !(command.groupId instanceof GroupId) ||
      !(command.operationId instanceof OperationId)
    )
      return unavailable();
    RecipientCodeSecret.prototype.copyBytes.call(command.code);
    if (
      !Number.isSafeInteger(command.expectedVersion) ||
      command.expectedVersion < 1 ||
      !Number.isSafeInteger(command.expectedVersion + 1)
    )
      throw new GroupCommandApplicationError(
        'INVALID_EXPECTED_VERSION',
        'Expected version must allow one safe increment',
      );
    return Object.freeze({
      credential: command.credential,
      code: command.code,
      groupId: GroupId.from(command.groupId.value),
      expectedVersion: command.expectedVersion,
      operationId: OperationId.from(command.operationId.value),
    });
  } catch (error) {
    if (error instanceof GroupCommandApplicationError) throw error;
    return unavailable();
  }
};
const minimal = (result: InvitationCreatedResult) => ({
  kind: 'InvitationCreated',
  groupId: result.groupId.value,
  invitationId: result.invitationId.value,
  version: result.version,
});
const minimalKeys = ['groupId', 'invitationId', 'kind', 'version'];

/** コード入力の公開結果（ADR recipient-invitation-public-contract §2）。`version`を含めない。 */
export type RecipientInvitationCreated = Readonly<{
  /** Invitationを作ったGroup。 */
  groupId: GroupId;
  /** 作ったInvitation。照合番号（先頭8文字）の表示にも使う。 */
  invitationId: InvitationId;
}>;

/**
 * `create`がcommit後に返した確定本文（`minimal`の形）を読み、公開結果の2項目だけを返す。
 * 保存結果の`version`は作成直後の版で、成功再送でも同じ値なので現在の版と誤認させないよう返さない（ADR §2）。
 * 本文の形はこのModuleが所有するので、読取もここに置く。
 * @param value `create`の成功で得た確定本文。
 * @returns 2項目の凍結済み結果。形が違えばnull（呼出し側が障害として扱う）。
 */
export const readRecipientInvitationCreated = (
  value: Pick<AuthenticationSerializedValue, 'body'>,
): RecipientInvitationCreated | null => {
  try {
    const parsed: unknown = JSON.parse(value.body);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      Object.keys(parsed).sort().join() !== minimalKeys.join()
    )
      return null;
    const { kind, groupId, invitationId, version } = parsed as Record<
      string,
      unknown
    >;
    if (
      kind !== 'InvitationCreated' ||
      typeof groupId !== 'string' ||
      typeof invitationId !== 'string' ||
      // 期待版は1以上なので、作成後の版は2以上の安全な整数になる。
      typeof version !== 'number' ||
      !Number.isSafeInteger(version) ||
      version < 2
    )
      return null;
    return Object.freeze({
      groupId: GroupId.from(groupId),
      invitationId: InvitationId.from(invitationId),
    });
  } catch {
    return null;
  }
};

/** 純粋Group判断と同Scopeの保存/消費Portだけを調整する。実本人性/SQLは注入Adapterの責務。 */
export class RegisteredRecipientInvitationService {
  /**
   * @param options caller-only再送→新規lease、GM参加Port、独立proof、ID/Clockの信頼済み能力。
   */
  constructor(
    private readonly options: {
      /** #236のuse契約。実lease/wiringはこのUse Caseで作らない。 */ readonly sessions: Pick<
        RecipientCodeSessionPort,
        'use'
      >;
      /** 共通operation namespaceとGM保存証跡を所有する。 */ readonly repository: RecipientInvitationRepository;
      /** 保存世代でverifyし、新規時だけcurrentを選ぶ。 */ readonly proof: RecipientCodeRequestProofPort;
      /** 信頼済みCompositionのserver生成ID。Client指定させない。 */ readonly nextInvitationId: () => InvitationId;
      /** 全blocking Lock後のUTC判断点。 */ readonly clock: AuthenticationClock;
    },
  ) {}
  /**
   * @param command Client入力をfactsと区別して同期固定する。原値/Role/Actorを成功結果へ入れない。
   * @param signal 任意の中断。専用leaseが受付終了と接続破棄を所有する。
   * @returns commit確認後の最小本文、未認証/CSRF拒否/Rate超過、存在非開示の拒否（非在籍・Domain拒否を含む）、
   *   期待版の不一致、照合不一致、または結果不明を含む障害。拒否と照合不一致はleaseが拒否Auditだけをcommitした後に返る。
   * @throws GroupCommandApplicationError 入力形/期待版不正。Callbackの障害はlease ownerへ委譲する。
   */
  async create(
    command: CreateInvitationFromRecipientCodeCommand,
    signal?: AbortSignal,
  ): Promise<RecipientCodeUseResult<AuthenticationSerializedValue>> {
    const input = snapshot(command);
    const { repository, proof, clock } = this.options;
    const replay = async (
      caller: AuthenticatedActor,
      scope: AuthenticationTransactionScope,
    ) => {
      const actor = ActorSubject.from(caller.actorSubject);
      const saved = await repository.findOperation(
        scope,
        actor,
        input.operationId,
      );
      if (!saved) return { status: 'no-replay' as const };
      // 照会したActor・operationと違う保存Recordは照合不一致ではなく保存の不整合（障害）。
      if (
        !saved.actorSubject.equals(actor) ||
        !saved.operationId.equals(input.operationId)
      )
        return unavailable();
      // 同じoperationIdを別のCommandで使用済み。
      if (saved.fingerprint instanceof CommandFingerprint) return mismatch();
      const fp = recipientCodeInvitationFingerprint(
        saved.fingerprint.groupId,
        saved.fingerprint.expectedVersion,
        saved.fingerprint.proof,
      );
      // 保存Recordの自己整合（保存fingerprintと再計算、結果の形）が崩れていれば障害にする。
      if (
        saved.fingerprint.action !== fp.action ||
        saved.fingerprint.version !== 1 ||
        !(saved.fingerprint.canonicalInput instanceof Uint8Array) ||
        saved.fingerprint.canonicalInput.length !== fp.canonicalInput.length ||
        !saved.fingerprint.canonicalInput.every(
          (b, i) => b === fp.canonicalInput[i],
        ) ||
        saved.result.kind !== 'InvitationCreated' ||
        !saved.result.groupId.equals(fp.groupId) ||
        saved.result.version !== fp.expectedVersion + 1
      )
        return unavailable();
      // 同じoperationIdを別の内容（Group、期待版）で使用済み。
      if (
        !fp.groupId.equals(input.groupId) ||
        fp.expectedVersion !== input.expectedVersion
      )
        return mismatch();
      const result = { ...saved.result };
      // 別のコード。鍵Providerの障害はverifyが例外を投げ、照合不一致と型付けしない。
      if (!(await proof.verify({ secret: input.code, saved: fp.proof })))
        return mismatch();
      return {
        status: 'replayed' as const,
        value: scope.serialize(minimal(result)),
      };
    };
    return this.options.sessions.use(
      input.credential,
      input.code,
      clock,
      {
        replay,
        create: async (facts, handle, scope) => {
          const actor = ActorSubject.from(facts.caller.actorSubject);
          const binding = Object.freeze({
            codeId: facts.codeId,
            recipientActorId: facts.recipientActorId,
          });
          const recipient = ActorSubject.from(binding.recipientActorId);
          const loaded = await repository.loadForInvitation(
            scope,
            input.groupId,
            actor,
          );
          // 非在籍（Group不在を含む）はGroupを復号せずに存在非開示の拒否にする。
          if (!loaded) return notFound();
          if (!loaded.group.id.equals(input.groupId)) return unavailable();
          // 判定順は版→Domain（#36）。版の不一致は在籍者だけが受ける。
          if (loaded.version !== input.expectedVersion) return conflict();
          const now = clock.now();
          if (!Number.isSafeInteger(now) || now < 0) return unavailable();
          const invitationId = this.options.nextInvitationId();
          const createdAt = UtcInstant.from(new Date(now));
          let invited: ReturnType<typeof loaded.group.inviteParticipant>;
          try {
            invited = loaded.group.inviteParticipant({
              actorSubject: actor,
              invitationId,
              targetSubject: recipient,
              createdAt,
            });
          } catch (error) {
            if (
              error instanceof GroupInvariantViolation &&
              notFoundViolations.has(error.code)
            )
              return notFound();
            throw error;
          }
          const keyVersion = await repository.currentProofKeyVersion(scope);
          const fp = recipientCodeInvitationFingerprint(
            input.groupId,
            input.expectedVersion,
            await proof.create({ secret: input.code, keyVersion }),
          );
          const result: InvitationCreatedResult = Object.freeze({
            kind: 'InvitationCreated',
            groupId: input.groupId,
            invitationId,
            version: input.expectedVersion + 1,
          });
          const value = scope.serialize(minimal(result));
          const operation: StoredRecipientInvitationOperation = Object.freeze({
            actorSubject: actor,
            operationId: input.operationId,
            fingerprint: fp,
            result,
            binding,
          });
          const evidence = await repository.stage(scope, handle, {
            group: invited.group,
            expectedVersion: input.expectedVersion,
            stateChanged: true,
            membershipChanges: [],
            invitationChanges: [
              {
                kind: 'Created',
                invitationId,
                targetSubject: recipient,
                issuerParticipantId: invited.invitation.issuerParticipantId,
                createdAt,
                expiryAt: invited.invitation.expiryAt,
              },
            ],
            groupCloseChanges: [],
            operation,
            value,
          });
          await scope.consume(handle, evidence);
          return value;
        },
      },
      signal,
    );
  }
}
