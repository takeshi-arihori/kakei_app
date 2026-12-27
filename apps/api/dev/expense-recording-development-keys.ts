import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import {
  EXPENSE_OPERATION_DIGEST_KEY_VERSION,
  type ExpenseOperationDigestKeyPort,
  type ExpenseOperationDigestRequest,
  type ExpenseOperationKeyedDigests,
} from '../src/expense-recording/infrastructure/expense-operation-digest.js';
import type { ProtectedRecordKeyPort } from '../src/shared/infrastructure/protected-record/protected-record-codec.js';
import {
  createDevelopmentRecordKeys,
  developmentKeyUnavailable,
  requireDevelopmentKeyGroupId,
  requireDevelopmentKeyInput,
} from './development-record-keys.js';

/** 再起動後に復元できないlocalhost専用の支出の鍵。永続Providerとして利用しない。 */
export interface ExpenseRecordingDevelopmentKeys {
  /** `expense-recording`のGroup別DEK。他のContextには配らない。 */
  readonly recordKeys: ProtectedRecordKeyPort;
  /**
   * Group別・用途別の再送照合用の鍵。未発行は`null`、破棄後は例外にして区別する。未発行の答えは、
   * 不在のGroupと、支出をまだ登録していないGroupで変わらない。
   */
  readonly operationDigestKeys: ExpenseOperationDigestKeyPort;
  /** 以後の利用を拒否し、所有する鍵Materialを消去する。 */
  dispose(): void;
}

type OperationKeys = Readonly<{ locator: Buffer; fingerprint: Buffer }>;

const requireRequest = (request: ExpenseOperationDigestRequest) => {
  if (
    request.locator.purpose !== 'expense-operation-locator/v1' ||
    request.fingerprint.purpose !== 'expense-operation-fingerprint/v1'
  )
    return developmentKeyUnavailable();
  return {
    groupId: requireDevelopmentKeyGroupId(request.groupId),
    locator: requireDevelopmentKeyInput(request.locator.canonicalInput),
    fingerprint: requireDevelopmentKeyInput(request.fingerprint.canonicalInput),
  };
};

/**
 * 空の専用DBで単一process leaseを得た開発Compositionだけが生成する。認証とGroupの開発用鍵とは
 * Materialを共有しない。鍵の処理はprocess内で終わり、外部I/Oを待たない。
 * @returns 再起動やDB rollbackでは再生成・復元しない使い捨ての支出の鍵。
 */
export const createExpenseRecordingDevelopmentKeys =
  (): ExpenseRecordingDevelopmentKeys => {
    let active = true;
    const records = createDevelopmentRecordKeys({
      contextName: 'expense-recording',
      keyVersion: randomUUID(),
    });
    const operationKeys = new Map<string, OperationKeys>();

    /** @returns 計算済みの値。await中に破棄された場合は、未発行の答えも返さない。 */
    const whileActive = async <T>(value: T): Promise<T> => {
      await Promise.resolve();
      return active ? value : developmentKeyUnavailable();
    };
    const digest = (
      keys: OperationKeys,
      input: ReturnType<typeof requireRequest>,
    ): ExpenseOperationKeyedDigests =>
      Object.freeze({
        locator: createHmac('sha256', keys.locator)
          .update(input.locator)
          .digest(),
        fingerprint: createHmac('sha256', keys.fingerprint)
          .update(input.fingerprint)
          .digest(),
        digestKeyVersion: EXPENSE_OPERATION_DIGEST_KEY_VERSION,
      });

    return {
      recordKeys: records.port,
      operationDigestKeys: {
        async find(request) {
          const input = requireRequest(request);
          if (!active) return developmentKeyUnavailable();
          const keys = operationKeys.get(input.groupId);
          return whileActive(keys === undefined ? null : digest(keys, input));
        },
        async findOrIssue(request) {
          const input = requireRequest(request);
          if (!active) return developmentKeyUnavailable();
          // 照会から登録までawaitを挟まないので、同時に呼ばれても鍵は1つに確定する。
          let keys = operationKeys.get(input.groupId);
          if (keys === undefined) {
            keys = { locator: randomBytes(32), fingerprint: randomBytes(32) };
            operationKeys.set(input.groupId, keys);
          }
          return whileActive(digest(keys, input));
        },
      },
      dispose() {
        active = false;
        records.dispose();
        for (const { locator, fingerprint } of operationKeys.values()) {
          locator.fill(0);
          fingerprint.fill(0);
        }
        operationKeys.clear();
      },
    };
  };
