import { describe, expect, it } from 'vitest';
import type { ExpenseRegistrationOperation } from '../src/expense-recording/application/expense-registration-store.js';
import {
  EXPENSE_OPERATION_DIGEST_KEY_VERSION,
  expenseOperationDigestRequest,
  findExpenseOperationDigests,
  issueExpenseOperationDigests,
} from '../src/expense-recording/infrastructure/expense-operation-digest.js';
import { createExpenseRecordingDevelopmentKeys } from './expense-recording-development-keys.js';
import { createGroupManagementDevelopmentKeys } from './group-management-development-keys.js';

const groupId = '00000000-0000-4000-8000-00000000a389';
const otherGroupId = '00000000-0000-4000-8000-000000000389';
const scope = { contextName: 'expense-recording' as const, groupId };
const operation = (group = groupId): ExpenseRegistrationOperation => ({
  groupId: group,
  actorSubject: 'synthetic-actor',
  operationId: '00000000-0000-4000-8000-000000000001',
  content: {
    occurredOn: '2026-12-01',
    amount: 1200,
    description: null,
    payerParticipantId: 'synthetic-participant',
    allocations: [{ participantId: 'synthetic-participant', percentage: 100 }],
  },
});
const request = (group = groupId) =>
  expenseOperationDigestRequest(operation(group));
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

describe('支出の開発用鍵Provider（#389）', () => {
  it('支出のContextだけにGroup別のDEKを配り、並行割当でもNonceを重複させない', async () => {
    const keys = createExpenseRecordingDevelopmentKeys();
    const values = await Promise.all(
      Array.from({ length: 10 }, () => keys.recordKeys.allocateForSeal(scope)),
    );
    const allocated = values.map((value) => {
      if (value.status !== 'allocated') throw new Error('割当が必要');
      return value;
    });
    expect(new Set(allocated.map(({ nonce }) => hex(nonce))).size).toBe(10);
    expect(new Set(allocated.map(({ key }) => hex(key))).size).toBe(1);
    const other = await keys.recordKeys.allocateForSeal({
      ...scope,
      groupId: otherGroupId,
    });
    if (other.status !== 'allocated') throw new Error('割当が必要');
    expect(hex(other.key)).not.toBe(hex(allocated[0].key));

    for (const contextName of ['group-management', 'settlement'] as const)
      await expect(
        keys.recordKeys.allocateForSeal({ contextName, groupId }),
      ).rejects.toThrow();
    // Group Managementの鍵は、逆に支出へ配らない。
    await expect(
      createGroupManagementDevelopmentKeys().recordKeys.allocateForSeal(scope),
    ).rejects.toThrow();
  });

  it('未発行のGroupは不在でもnullを返し、照会だけでは鍵を発行しない', async () => {
    const { operationDigestKeys } = createExpenseRecordingDevelopmentKeys();
    expect(await operationDigestKeys.find(request())).toBeNull();
    expect(await operationDigestKeys.find(request())).toBeNull();

    const issued = await operationDigestKeys.findOrIssue(request());
    expect(await operationDigestKeys.find(request())).toEqual(issued);
    // 別のGroupの発行は、未発行のGroupの答えを変えない。
    expect(await operationDigestKeys.find(request(otherGroupId))).toBeNull();
  });

  it('同時に発行を求めても、Groupの鍵は1つに確定する', async () => {
    const { operationDigestKeys } = createExpenseRecordingDevelopmentKeys();
    const issued = await Promise.all(
      Array.from({ length: 10 }, () =>
        operationDigestKeys.findOrIssue(request()),
      ),
    );
    expect(new Set(issued.map(({ locator }) => hex(locator))).size).toBe(1);
    expect(
      new Set(issued.map(({ fingerprint }) => hex(fingerprint))).size,
    ).toBe(1);
  });

  it('保存Adapterが受け付ける版と長さを返し、鍵を用途・Group・Processごとに分ける', async () => {
    const keys = createExpenseRecordingDevelopmentKeys();
    const port = keys.operationDigestKeys;
    const issued = await issueExpenseOperationDigests(port, operation());
    expect(issued.digestKeyVersion).toBe(EXPENSE_OPERATION_DIGEST_KEY_VERSION);
    expect(await findExpenseOperationDigests(port, operation())).toEqual(
      issued,
    );

    // 入力をそろえても、用途、Group、Processのどれかが違えばDigestは一致しない。
    const canonicalInput = new Uint8Array([3, 8, 9]);
    const same = (group: string) => ({
      groupId: group,
      locator: {
        purpose: 'expense-operation-locator/v1' as const,
        canonicalInput,
      },
      fingerprint: {
        purpose: 'expense-operation-fingerprint/v1' as const,
        canonicalInput,
      },
    });
    const digests = await Promise.all([
      port.findOrIssue(same(groupId)),
      port.findOrIssue(same(otherGroupId)),
      createExpenseRecordingDevelopmentKeys().operationDigestKeys.findOrIssue(
        same(groupId),
      ),
    ]);
    expect(
      new Set(
        digests.flatMap(({ locator, fingerprint }) => [
          hex(locator),
          hex(fingerprint),
        ]),
      ).size,
    ).toBe(6);
  });

  it('許可外の用途、入れ替えた用途、不正なGroup ID、空の入力を拒否し、鍵も発行しない', async () => {
    const { operationDigestKeys } = createExpenseRecordingDevelopmentKeys();
    const valid = request();
    for (const invalid of [
      { ...valid, groupId: groupId.toUpperCase() },
      { ...valid, locator: valid.fingerprint, fingerprint: valid.locator },
      {
        ...valid,
        locator: { ...valid.locator, purpose: 'group-operation-locator/v2' },
      },
      {
        ...valid,
        fingerprint: { ...valid.fingerprint, canonicalInput: new Uint8Array() },
      },
    ]) {
      await expect(
        operationDigestKeys.findOrIssue(invalid as typeof valid),
      ).rejects.toThrow();
      await expect(
        operationDigestKeys.find(invalid as typeof valid),
      ).rejects.toThrow();
    }
    expect(await operationDigestKeys.find(valid)).toBeNull();
  });

  it('破棄後は喪失として扱い、未発行のGroupもnullにせず、発行し直さない', async () => {
    const keys = createExpenseRecordingDevelopmentKeys();
    const port = keys.operationDigestKeys;
    await port.findOrIssue(request());
    await keys.recordKeys.allocateForSeal(scope);
    // 破棄をまたいだ要求にも、計算済みの値を返さない。
    const pending = [
      port.find(request()),
      port.find(request(otherGroupId)),
      port.findOrIssue(request()),
    ];
    keys.dispose();
    for (const value of pending) await expect(value).rejects.toThrow();
    for (const group of [groupId, otherGroupId]) {
      await expect(port.find(request(group))).rejects.toThrow();
      await expect(port.findOrIssue(request(group))).rejects.toThrow();
    }
    expect((await keys.recordKeys.allocateForSeal(scope)).status).toBe(
      'key-lost',
    );
  });
});
