import { randomBytes } from 'node:crypto';
import {
  importProtectedRecordKey,
  type ProtectedRecordKeyPort,
} from '../src/shared/infrastructure/protected-record/protected-record-codec.js';

type ContextName = Parameters<
  ProtectedRecordKeyPort['allocateForSeal']
>[0]['contextName'];

/** 1つのContextだけに配る、process内のGroup別DEK。 */
export interface DevelopmentRecordKeys {
  /** Group別DEK。Nonceはprocess内でだけ単調に割り当てる。 */
  readonly port: ProtectedRecordKeyPort;
  /** 以後の利用を拒否し、所有する鍵Materialを消去する。 */
  dispose(): void;
}

const canonicalUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * @param value 鍵のScopeになるGroup。
 * @returns 小文字canonicalのUUIDなら`true`。
 */
export const isDevelopmentKeyGroupId = (value: unknown): value is string =>
  typeof value === 'string' && canonicalUuid.test(value);

/** Codecが`seal-threshold`でRotationを要求する値。到達後は封印しない。 */
const sealCountLimit = 1n << 31n;

/**
 * 開発用鍵の利用を、入力値と鍵Materialを含まない固定文で断る。
 * @returns 値を返さない。
 * @throws Error 常に投げる。
 */
export const developmentKeyUnavailable = (): never => {
  throw new Error('開発用鍵を利用できません');
};

/**
 * @param groupId 鍵のScopeになるGroup。
 * @returns 小文字canonicalのUUIDであることを確かめた値。
 * @throws Error 形式の違反。入力値を含めない。
 */
export const requireDevelopmentKeyGroupId = (groupId: unknown): string =>
  isDevelopmentKeyGroupId(groupId) ? groupId : developmentKeyUnavailable();

/**
 * @param value 用途鍵へ渡すcanonicalな入力。
 * @returns 空でないことを確かめた同じ値。
 * @throws Error 空、またはbyte列でない。
 */
export const requireDevelopmentKeyInput = (value: Uint8Array): Uint8Array =>
  value instanceof Uint8Array && value.length > 0
    ? value
    : developmentKeyUnavailable();

/**
 * 使い捨て開発Compositionの、Context専用のGroup別DEKを作る。Contextごとに別のInstanceを作り、
 * Materialを共有しない。永続Providerとして利用しない。
 * @param options 鍵を配る唯一のContextと、process固有の世代識別子。
 * @returns 再起動やDB rollbackでは再生成・復元しない鍵。
 */
export const createDevelopmentRecordKeys = (
  options: Readonly<{ contextName: ContextName; keyVersion: string }>,
): DevelopmentRecordKeys => {
  const { contextName, keyVersion } = options;
  let active = true;
  const records = new Map<
    string,
    { key: Buffer; count: bigint; disabled: boolean }
  >();
  const requireScope = (input: { contextName: string; groupId: string }) =>
    input.contextName === contextName
      ? requireDevelopmentKeyGroupId(input.groupId)
      : developmentKeyUnavailable();

  return {
    port: {
      async allocateForSeal(input) {
        const groupId = requireScope(input);
        if (!active) return { status: 'key-lost', keyVersion };
        let state = records.get(groupId);
        if (state === undefined) {
          state = { key: randomBytes(32), count: 0n, disabled: false };
          records.set(groupId, state);
        }
        if (state.disabled || state.count >= sealCountLimit)
          return { status: 'key-lost', keyVersion };
        // await前に割当をburnする。同processの外側Transactionがrollbackしても戻さない。
        const count = ++state.count;
        const nonce = Buffer.alloc(12);
        nonce.writeBigUInt64BE(count, 4);
        // dispose前のMaterialをawait前にCopyし、await中のdisposeを再確認する。
        const key = importProtectedRecordKey(state.key);
        await Promise.resolve();
        if (!active) {
          key.fill(0);
          return { status: 'key-lost', keyVersion };
        }
        return {
          status: 'allocated',
          key,
          keyVersion,
          nonce,
          sealCount: count,
        };
      },
      async readKey(input) {
        const groupId = requireScope(input);
        await Promise.resolve();
        const state = records.get(groupId);
        if (!active || input.keyVersion !== keyVersion || state === undefined)
          return { status: 'key-lost' };
        return {
          status: 'available',
          key: importProtectedRecordKey(state.key),
          lifecycle: state.disabled ? 'retired' : 'current',
        };
      },
      async requestRotation(input) {
        const groupId = requireScope(input);
        const state = records.get(groupId);
        if (state !== undefined && input.keyVersion === keyVersion)
          state.disabled = true;
        await Promise.resolve();
        // 使い捨てProviderは新しい鍵へ移らない。明示reset後の新processが必要。
        throw new Error('開発用鍵の再起動には専用DBの明示resetが必要です');
      },
    },
    dispose() {
      active = false;
      for (const { key } of records.values()) key.fill(0);
      records.clear();
    },
  };
};
