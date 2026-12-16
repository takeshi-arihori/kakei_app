import { randomBytes, randomUUID } from 'node:crypto';
import type {
  AuthenticationDataKeyPort,
  AuthenticationKeyScope,
  AuthenticationMacKeyPorts,
  AuthenticationMacPurpose,
} from '../src/shared/application/authentication/authentication-crypto-keys.js';
import type {
  RecipientCodeKeyQuery,
  RecipientCodeMacKeyPorts,
  RecipientCodeMacPurpose,
} from '../src/shared/application/authentication/recipient-code-crypto-ports.js';
import type { RecipientCodeStateKeyAllocationPort } from '../src/shared/application/authentication/recipient-code-key-lifecycle.js';
import { importAuthenticationDataKey } from '../src/shared/infrastructure/authentication/authentication-record-codec.js';
import { importAuthenticationMacKey } from '../src/shared/infrastructure/authentication/authentication-digests.js';
import { authenticationUuid } from '../src/shared/infrastructure/authentication/canonical-authentication.js';
import { importRecipientCodeMacKey } from '../src/shared/infrastructure/authentication/recipient-code-crypto.js';

const canonicalUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** 再起動後に復元できないlocalhost専用の能力。永続Providerとして利用しない。 */
export interface AuthenticationDevelopmentKeys {
  /** process固有の公開世代。旧DBを再利用するための鍵ではない。 */
  readonly epoch: string;
  /** HMACのprocess固有世代。用途ごとにMaterialは独立する。 */
  readonly keyVersion: string;
  /** process内でのみNonceを単調割当する、承認済みdurability例外。 */
  readonly dataKeys: AuthenticationDataKeyPort;
  /** 8用途それぞれ独立したOS乱数鍵。 */
  readonly macKeys: AuthenticationMacKeyPorts;
  /** 認証HMAC/DEKと独立したHTTP予算専用鍵のCopy。 */
  readonly rateKey: Uint8Array;
  /**
   * 招待コードの検索・状態MAC・Audit仮名の3用途（#338）。検索とAuditは`authentication`の固定Scope、
   * 状態MACは`recipientCodeStateKeys`で確保済みのcodeIdだけに鍵を返す。どれも現行世代だけを返す。
   */
  readonly recipientCodeKeys: RecipientCodeMacKeyPorts;
  /** codeIdごとの状態MAC鍵の確保。同じDescriptorの再確保だけを`created: false`で受ける。 */
  readonly recipientCodeStateKeys: RecipientCodeStateKeyAllocationPort;
  /** 認証HTTP予算・コード鍵と独立した、招待Rate専用鍵のCopy（#338）。 */
  readonly invitationRateKey: Uint8Array;
  /** 終了後の再利用を拒否し、所有する鍵Materialを消去する。 */
  dispose(): void;
}

/**
 * 空の専用DBで単一process leaseを得た開発Compositionだけが生成する。
 * @returns 再起動やDB rollbackでは再生成・復元しない使い捨て鍵群。
 */
export const createAuthenticationDevelopmentKeys =
  (): AuthenticationDevelopmentKeys => {
    const epoch = randomUUID(),
      keyVersion = randomUUID();
    let active = true;
    const rate = randomBytes(32);
    const invitationRate = randomBytes(32);
    const material: Uint8Array[] = [rate, invitationRate];
    const records = new Map<
      string,
      { key: Uint8Array; count: bigint; disabled: boolean }
    >();
    const namespace = (scope: AuthenticationKeyScope) => {
      if (
        !['google-identity', 'login-attempt', 'session'].includes(
          scope.recordKind,
        )
      )
        throw new Error('開発鍵Scopeが不正です');
      return JSON.stringify([
        scope.recordKind,
        authenticationUuid(scope.keyScopeId),
      ]);
    };
    const port = <P extends AuthenticationMacPurpose>(
      purpose: P,
      cookie = false,
    ) => {
      const bytes = randomBytes(32);
      material.push(bytes);
      return {
        readKey: async (input: {
          keyVersion: string;
          epoch: string | null;
        }) => {
          await Promise.resolve();
          if (
            !active ||
            input.keyVersion !== keyVersion ||
            input.epoch !== (cookie ? epoch : null)
          )
            return { status: 'unavailable' as const };
          return {
            status: 'available' as const,
            keyVersion,
            epoch: input.epoch,
            key: importAuthenticationMacKey(purpose, bytes),
          };
        },
      };
    };
    const macKeys: AuthenticationMacKeyPorts = {
      identity: port('auth-google-identity/v1'),
      attemptCookie: port('auth-attempt-cookie/v1', true),
      sessionCookie: port('auth-session-cookie/v1', true),
      auditActor: port('auth-audit-actor/v1'),
      auditAttempt: port('auth-audit-attempt/v1'),
      auditSession: port('auth-audit-session/v1'),
      deletedActor: port('auth-deleted-actor/v1'),
      actorState: port('auth-actor-state/v1'),
    };
    /** 発行本人と延長しない期限まで束縛した、codeIdごとの状態MAC鍵。 */
    const codeStates = new Map<
      string,
      { key: Buffer; recipientActorId: string; expiresAt: number }
    >();
    const codePort = <P extends RecipientCodeMacPurpose>(
      purpose: P,
      read: (scopeId: string) => Uint8Array | undefined,
    ) => ({
      readKey: async (query: RecipientCodeKeyQuery) => {
        await Promise.resolve();
        // 旧世代を保持しないので、現行世代とnull epochに完全一致する要求だけに返す。
        const bytes =
          active && query.keyVersion === keyVersion && query.epoch === null
            ? read(query.scopeId)
            : undefined;
        if (bytes === undefined) return { status: 'unavailable' as const };
        return {
          status: 'available' as const,
          keyVersion,
          epoch: null,
          scopeId: query.scopeId,
          key: importRecipientCodeMacKey(purpose, bytes),
        };
      },
    });
    const fixedScope = () => {
      const bytes = randomBytes(32);
      material.push(bytes);
      return (scopeId: string) =>
        scopeId === 'authentication' ? bytes : undefined;
    };
    const recipientCodeKeys: RecipientCodeMacKeyPorts = {
      lookup: codePort('auth-recipient-code-lookup/v1', fixedScope()),
      state: codePort(
        'auth-recipient-code-state/v1',
        (scopeId) => codeStates.get(scopeId)?.key,
      ),
      audit: codePort('auth-audit-recipient-code/v1', fixedScope()),
    };
    const recipientCodeStateKeys: RecipientCodeStateKeyAllocationPort = {
      async allocate(input) {
        await Promise.resolve();
        const { codeId, recipientActorId, expiresAt } = input;
        if (
          !active ||
          input.keyVersion !== keyVersion ||
          typeof codeId !== 'string' ||
          !canonicalUuid.test(codeId) ||
          typeof recipientActorId !== 'string' ||
          !canonicalUuid.test(recipientActorId) ||
          !Number.isSafeInteger(expiresAt) ||
          expiresAt < 0
        )
          return { status: 'unavailable' };
        const descriptor = { codeId, recipientActorId, keyVersion, expiresAt };
        const existing = codeStates.get(codeId);
        if (existing !== undefined)
          // 同じcodeIdへ別の本人・期限を束縛せず、既存鍵も作り直さない。
          return existing.recipientActorId === recipientActorId &&
            existing.expiresAt === expiresAt
            ? { status: 'allocated', created: false, ...descriptor }
            : { status: 'unavailable' };
        const key = randomBytes(32);
        material.push(key);
        codeStates.set(codeId, { key, recipientActorId, expiresAt });
        return { status: 'allocated', created: true, ...descriptor };
      },
    };
    const dataKeys: AuthenticationDataKeyPort = {
      async allocateForSeal(scope) {
        await Promise.resolve();
        if (!active) return { status: 'key-lost', keyVersion };
        const name = namespace(scope);
        let state = records.get(name);
        if (state === undefined) {
          const key = randomBytes(32);
          material.push(key);
          state = { key, count: 0n, disabled: false };
          records.set(name, state);
        }
        if (state.disabled || state.count >= (1n << 31n) - 1n)
          return { status: 'seal-disabled', keyVersion };
        // await前に割当をburnする。同processの外側Transactionで戻してはならない。
        const count = ++state.count;
        const nonce = Buffer.alloc(12);
        nonce.writeBigUInt64BE(count, 4);
        return {
          status: 'allocated',
          scope: { ...scope },
          lifecycle: 'current',
          key: importAuthenticationDataKey(state.key),
          keyVersion,
          nonce,
          sealCount: count,
        };
      },
      async readKey(input) {
        await Promise.resolve();
        if (!active || input.keyVersion !== keyVersion)
          return { status: 'unavailable' };
        const state = records.get(namespace(input.scope));
        if (!state) return { status: 'unavailable' };
        return {
          status: 'available',
          scope: { ...input.scope },
          keyVersion,
          lifecycle: state.disabled ? 'read-only' : 'current',
          key: importAuthenticationDataKey(state.key),
        };
      },
      async requestRotation(input) {
        await Promise.resolve();
        const state = records.get(namespace(input.scope));
        if (state && input.keyVersion === keyVersion) state.disabled = true;
        // 使い捨てProviderは自動Rotation/旧DB再利用を実装しない。明示reset後の新processが必要。
        throw new Error('開発鍵の再起動には専用DBの明示resetが必要です');
      },
    };
    return {
      epoch,
      keyVersion,
      dataKeys,
      macKeys,
      get rateKey() {
        return Uint8Array.from(rate);
      },
      recipientCodeKeys,
      recipientCodeStateKeys,
      get invitationRateKey() {
        return Uint8Array.from(invitationRate);
      },
      dispose() {
        active = false;
        for (const bytes of material) bytes.fill(0);
        records.clear();
        codeStates.clear();
      },
    };
  };
