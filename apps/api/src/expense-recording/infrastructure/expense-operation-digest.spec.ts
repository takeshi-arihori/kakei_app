import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import type { ExpenseChangeOperation } from '../application/expense-change-store.js';
import type { ExpenseRegistrationOperation } from '../application/expense-registration-store.js';
import {
  EXPENSE_OPERATION_DIGEST_KEY_VERSION,
  expenseChangeDigestRequest,
  expenseOperationDigestRequest,
  findExpenseChangeDigests,
  findExpenseOperationDigests,
  issueExpenseOperationDigests,
  type ExpenseOperationDigestKeyPort,
  type ExpenseOperationKeyedDigests,
} from './expense-operation-digest.js';

const participantA = '11111111-1111-4111-8111-111111111111';
const participantB = '22222222-2222-4222-8222-222222222222';

const operation: ExpenseRegistrationOperation = {
  groupId: '99999999-9999-4999-8999-999999999999',
  actorSubject: 'actor-1',
  operationId: '0b0e7c1e-5a0f-4c55-9d5e-2f6a1c3b4d5e',
  content: {
    occurredOn: '2026-12-01',
    amount: 1200,
    description: '夕食 🍣',
    payerParticipantId: participantA,
    allocations: [
      { participantId: participantA, percentage: 70 },
      { participantId: participantB, percentage: 30 },
    ],
  },
};

const withContent = (
  content: Partial<ExpenseRegistrationOperation['content']>,
): ExpenseRegistrationOperation => ({
  ...operation,
  content: { ...operation.content, ...content },
});

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const sha256 = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');
const locatorOf = (value: ExpenseRegistrationOperation): string =>
  hex(expenseOperationDigestRequest(value).locator.canonicalInput);
const fingerprintOf = (value: ExpenseRegistrationOperation): string =>
  hex(expenseOperationDigestRequest(value).fingerprint.canonicalInput);

const keyed = (
  override: Partial<ExpenseOperationKeyedDigests> = {},
): ExpenseOperationKeyedDigests => ({
  locator: new Uint8Array(32).fill(1),
  fingerprint: new Uint8Array(32).fill(2),
  digestKeyVersion: EXPENSE_OPERATION_DIGEST_KEY_VERSION,
  ...override,
});

const portReturning = (result: ExpenseOperationKeyedDigests | null) => ({
  find: vi.fn<ExpenseOperationDigestKeyPort['find']>(() =>
    Promise.resolve(result),
  ),
  findOrIssue: vi.fn<ExpenseOperationDigestKeyPort['findOrIssue']>(() =>
    Promise.resolve(result as ExpenseOperationKeyedDigests),
  ),
});

describe('再送照合の正規入力', () => {
  it('保存済みの値と照合し続けられるよう、byte列を固定する', () => {
    const request = expenseOperationDigestRequest(operation);

    expect(request.groupId).toBe(operation.groupId);
    expect(request.locator.purpose).toBe('expense-operation-locator/v1');
    expect(request.fingerprint.purpose).toBe(
      'expense-operation-fingerprint/v1',
    );
    // 期待値は、Tag 1 byte・長さ4 byte（big-endian）・値の連結を別の実装で計算した。
    expect(hex(request.locator.canonicalInput)).toBe(
      '010000001c657870656e73652d6f7065726174696f6e2d6c6f6361746f722f7631' +
        '02000000076163746f722d31' +
        '030000002430623065376331652d356130662d346335352d396435652d326636613163336234643565',
    );
    expect(sha256(request.fingerprint.canonicalInput)).toBe(
      '0a9b53461bd80715e63bc8fc2ab046cefb5736395463265070292f88e368c0b3',
    );
    expect(
      sha256(
        expenseOperationDigestRequest(withContent({ description: null }))
          .fingerprint.canonicalInput,
      ),
    ).toBe('4c115b391c7222243734b09fa8a44d03061d12a78a4ec37192728267fc21de6a');
  });

  it.each([
    ['発生日', { occurredOn: '2026-12-02' }],
    ['金額', { amount: 1201 }],
    ['内容', { description: '夕食 🍜' }],
    ['内容の空白', { description: '夕食  🍣' }],
    ['内容なし', { description: null }],
    ['実支払者', { payerParticipantId: participantB }],
    [
      '割合',
      {
        allocations: [
          { participantId: participantA, percentage: 60 },
          { participantId: participantB, percentage: 40 },
        ],
      },
    ],
    [
      '割合の対象',
      { allocations: [{ participantId: participantA, percentage: 100 }] },
    ],
  ])('%sが違えばfingerprintだけが変わる', (_name, content) => {
    const changed = withContent(content);

    expect(fingerprintOf(changed)).not.toBe(fingerprintOf(operation));
    expect(locatorOf(changed)).toBe(locatorOf(operation));
  });

  it('Unicodeの正規化をせず、見た目が同じでも別の内容として扱う', () => {
    expect(fingerprintOf(withContent({ description: '\u304c' }))).not.toBe(
      fingerprintOf(withContent({ description: '\u304b\u3099' })),
    );
  });

  it.each([
    ['操作者', { actorSubject: 'actor-2' }],
    ['operationId', { operationId: '5d4c3b2a-1f6e-4d9c-8b55-0f5a1e7c0e0b' }],
  ])('%sが違えば、同じ内容でも両方が変わる', (_name, override) => {
    const other = { ...operation, ...override };

    expect(locatorOf(other)).not.toBe(locatorOf(operation));
    expect(fingerprintOf(other)).not.toBe(fingerprintOf(operation));
  });

  const secret = 'secret-value';
  it.each<[string, ExpenseRegistrationOperation]>([
    ['空のGroup', { ...operation, groupId: '' }],
    ['空の操作者', { ...operation, actorSubject: '' }],
    ['空の内容', withContent({ description: '' })],
    [
      '対になっていないサロゲート',
      withContent({ description: `${secret}\ud83c` }),
    ],
    [
      '昇順でない割合',
      withContent({
        allocations: [...operation.content.allocations].reverse(),
      }),
    ],
    [
      '重複する割合の対象',
      withContent({
        allocations: [
          { participantId: participantA, percentage: 50 },
          { participantId: participantA, percentage: 50 },
        ],
      }),
    ],
    ['割合なし', withContent({ allocations: [] })],
  ])('%sは鍵を使う前に、入力値を含めず拒否する', async (_name, invalid) => {
    const port = portReturning(keyed());

    for (const derive of [
      findExpenseOperationDigests,
      issueExpenseOperationDigests,
    ]) {
      const error = await derive(port, invalid).catch(
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(TypeError);
      expect(String(error)).toBe(
        'TypeError: Invalid expense operation digest input',
      );
    }
    expect(port.find).not.toHaveBeenCalled();
    expect(port.findOrIssue).not.toHaveBeenCalled();
  });
});

describe('用途鍵の結果', () => {
  it('照合は発行せずに引き、登録だけが鍵を発行できる', async () => {
    const port = portReturning(keyed());

    const found = await findExpenseOperationDigests(port, operation);
    expect(port.find).toHaveBeenCalledExactlyOnceWith(
      expenseOperationDigestRequest(operation),
    );
    expect(port.findOrIssue).not.toHaveBeenCalled();

    const issued = await issueExpenseOperationDigests(port, operation);
    expect(port.findOrIssue).toHaveBeenCalledExactlyOnceWith(
      expenseOperationDigestRequest(operation),
    );
    expect(port.find).toHaveBeenCalledOnce();
    expect(found).toEqual(keyed());
    expect(issued).toEqual(keyed());
  });

  it('鍵が未発行のGroupは、照合では障害にせず「鍵なし」を返す', async () => {
    await expect(
      findExpenseOperationDigests(portReturning(null), operation),
    ).resolves.toBeNull();
  });

  it('登録で鍵を得られなければ例外にする', async () => {
    await expect(
      issueExpenseOperationDigests(portReturning(null), operation),
    ).rejects.toThrow('Invalid expense operation digest');
  });

  it('鍵の喪失などの障害を「鍵なし」にしない', async () => {
    const failure = new Error('key provider unavailable');
    const port: ExpenseOperationDigestKeyPort = {
      find: () => Promise.reject(failure),
      findOrIssue: () => Promise.reject(failure),
    };

    await expect(findExpenseOperationDigests(port, operation)).rejects.toBe(
      failure,
    );
    await expect(issueExpenseOperationDigests(port, operation)).rejects.toBe(
      failure,
    );
  });

  it.each<[string, unknown]>([
    ['知らない鍵版', keyed({ digestKeyVersion: 'expense-operation-v2' })],
    ['空の鍵版', keyed({ digestKeyVersion: '' })],
    ['31 byteのlocator', keyed({ locator: new Uint8Array(31) })],
    ['33 byteのlocator', keyed({ locator: new Uint8Array(33) })],
    ['31 byteのfingerprint', keyed({ fingerprint: new Uint8Array(31) })],
    ['33 byteのfingerprint', keyed({ fingerprint: new Uint8Array(33) })],
    ['結果なし（undefined）', undefined],
  ])('%sは照合でも登録でも例外にする', async (_name, result) => {
    const port = portReturning(result as ExpenseOperationKeyedDigests);

    await expect(findExpenseOperationDigests(port, operation)).rejects.toThrow(
      'Invalid expense operation digest',
    );
    await expect(issueExpenseOperationDigests(port, operation)).rejects.toThrow(
      'Invalid expense operation digest',
    );
  });

  it('Providerが後から書き換えても変わらない値を返す', async () => {
    const provided = keyed();
    const digests = await findExpenseOperationDigests(
      portReturning(provided),
      operation,
    );
    provided.locator.fill(9);
    provided.fingerprint.fill(9);

    expect(digests).toEqual(keyed());
  });
});

const { groupId, actorSubject, operationId, content } = operation;
const changeOf = (
  change: ExpenseChangeOperation['change'],
): ExpenseChangeOperation => ({
  groupId,
  actorSubject,
  operationId,
  expenseId: '33333333-3333-4333-8333-333333333333',
  change,
});
const correction = changeOf({
  kind: 'Correct',
  expectedVersion: 2,
  reason: '入力ミス',
  content,
});
const cancellation = changeOf({
  kind: 'Cancel',
  expectedVersion: 2,
  reason: '二重登録',
});
const withCorrection = (
  override: Partial<ExpenseRegistrationOperation['content']>,
): ExpenseChangeOperation =>
  changeOf({
    kind: 'Correct',
    expectedVersion: 2,
    reason: '入力ミス',
    content: { ...content, ...override },
  });
const changeFingerprintOf = (value: ExpenseChangeOperation): string =>
  hex(expenseChangeDigestRequest(value).fingerprint.canonicalInput);

describe('訂正・取消の正規入力', () => {
  it('保存済みの値と照合し続けられるよう、byte列を固定する', () => {
    const fingerprints = [
      correction,
      changeOf({
        kind: 'Correct',
        expectedVersion: 2,
        reason: null,
        content: { ...content, description: null },
      }),
      cancellation,
    ].map((value) =>
      sha256(expenseChangeDigestRequest(value).fingerprint.canonicalInput),
    );

    // 期待値は、登録と同じTLVを別の実装で計算した。
    expect(fingerprints).toEqual([
      '441e66885d0326d7e6c5ca841a08850bc4c00e9eb50a6b40a3c92fa00668cb60',
      'd28523b3c4557882be63d190ca58fd23b11f2ce771b4d4392de82df7aaf7594b',
      'c8dfd266755c72ca6204691ca9fe6add5187059d430c0eaabd3e9d2626400dc2',
    ]);
    // 登録と共通の先頭（用途・操作者・operationId）の後は、種別・支出・期待する版の順に続く。
    expect(
      changeFingerprintOf(
        changeOf({ kind: 'Cancel', expectedVersion: 2, reason: null }),
      ),
    ).toMatch(
      /090000000643616e63656c0a0000002433333333333333332d333333332d343333332d383333332d3333333333333333333333330b0000000132$/,
    );
  });

  it.each([
    ['訂正', correction],
    ['取消', cancellation],
  ])('%sは、登録と同じlocator・用途・Groupの鍵を使う', (_name, value) => {
    const registered = expenseOperationDigestRequest(operation);
    const changed = expenseChangeDigestRequest(value);

    expect(changed.groupId).toBe(registered.groupId);
    expect(changed.locator).toEqual(registered.locator);
    expect(changed.fingerprint.purpose).toBe(registered.fingerprint.purpose);
  });

  it('種別・支出・期待する版・理由・訂正の全項目のどれが違っても、登録とも互いにも一致しない', () => {
    const otherExpense = '44444444-4444-4444-8444-444444444444';
    const correct = { kind: 'Correct', content } as const;
    const variants: ExpenseChangeOperation[] = [
      correction,
      { ...correction, expenseId: otherExpense },
      changeOf({ ...correct, expectedVersion: 1, reason: '入力ミス' }),
      changeOf({ ...correct, expectedVersion: 2, reason: '入力ミス ' }),
      changeOf({ ...correct, expectedVersion: 2, reason: null }),
      withCorrection({ occurredOn: '2026-12-02' }),
      withCorrection({ amount: 1201 }),
      withCorrection({ description: '夕食 🍜' }),
      withCorrection({ description: null }),
      withCorrection({ payerParticipantId: participantB }),
      withCorrection({
        allocations: [
          { participantId: participantA, percentage: 60 },
          { participantId: participantB, percentage: 40 },
        ],
      }),
      withCorrection({
        allocations: [{ participantId: participantA, percentage: 100 }],
      }),
      cancellation,
      { ...cancellation, expenseId: otherExpense },
      changeOf({ kind: 'Cancel', expectedVersion: 1, reason: '二重登録' }),
      changeOf({ kind: 'Cancel', expectedVersion: 2, reason: '入力ミス' }),
      changeOf({ kind: 'Cancel', expectedVersion: 2, reason: null }),
    ];
    const fingerprints = [
      fingerprintOf(operation),
      ...variants.map(changeFingerprintOf),
    ];

    expect(new Set(fingerprints).size).toBe(fingerprints.length);
  });

  it('理由と内容を取り違えない', () => {
    const swapped = (reason: string | null, description: string | null) =>
      changeFingerprintOf(
        changeOf({
          kind: 'Correct',
          expectedVersion: 2,
          reason,
          content: { ...content, description },
        }),
      );

    expect(swapped('食費', null)).not.toBe(swapped(null, '食費'));
  });

  it.each([
    ['操作者', { actorSubject: 'actor-2' }],
    ['operationId', { operationId: '5d4c3b2a-1f6e-4d9c-8b55-0f5a1e7c0e0b' }],
  ])('%sが違えば、同じ変更でも両方が変わる', (_name, override) => {
    const [before, after] = [
      cancellation,
      { ...cancellation, ...override },
    ].map(expenseChangeDigestRequest);

    expect(after.locator).not.toEqual(before.locator);
    expect(after.fingerprint).not.toEqual(before.fingerprint);
  });

  const secret = 'secret-value';
  it.each<[string, ExpenseChangeOperation]>([
    ['空のGroup', { ...cancellation, groupId: '' }],
    ['空の操作者', { ...cancellation, actorSubject: '' }],
    ['空の支出', { ...cancellation, expenseId: '' }],
    ['空の理由', changeOf({ kind: 'Cancel', expectedVersion: 2, reason: '' })],
    [
      '理由の対になっていないサロゲート',
      changeOf({
        kind: 'Cancel',
        expectedVersion: 2,
        reason: `${secret}\ud83c`,
      }),
    ],
    ['空の内容', withCorrection({ description: '' })],
    [
      '昇順でない割合',
      withCorrection({ allocations: [...content.allocations].reverse() }),
    ],
    [
      '重複する割合の対象',
      withCorrection({
        allocations: [
          { participantId: participantA, percentage: 50 },
          { participantId: participantA, percentage: 50 },
        ],
      }),
    ],
  ])('%sは鍵を使う前に、入力値を含めず拒否する', async (_name, invalid) => {
    const port = portReturning(keyed());

    const error = await findExpenseChangeDigests(port, invalid).catch(
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(TypeError);
    expect(String(error)).toBe(
      'TypeError: Invalid expense operation digest input',
    );
    expect(port.find).not.toHaveBeenCalled();
  });
});

describe('訂正・取消の用途鍵の結果', () => {
  it('鍵を発行せずに引き、検査済みのDigestを返す', async () => {
    const port = portReturning(keyed());

    await expect(findExpenseChangeDigests(port, correction)).resolves.toEqual(
      keyed(),
    );
    expect(port.find).toHaveBeenCalledExactlyOnceWith(
      expenseChangeDigestRequest(correction),
    );
    expect(port.findOrIssue).not.toHaveBeenCalled();
  });

  it('鍵が未発行のGroupは「鍵なし」、鍵の障害と不正なDigestは例外にする', async () => {
    await expect(
      findExpenseChangeDigests(portReturning(null), correction),
    ).resolves.toBeNull();

    const failure = new Error('key provider unavailable');
    await expect(
      findExpenseChangeDigests(
        {
          find: () => Promise.reject(failure),
          findOrIssue: () => Promise.reject(failure),
        },
        correction,
      ),
    ).rejects.toBe(failure);
    for (const invalid of [
      { digestKeyVersion: 'expense-operation-v2' },
      { locator: new Uint8Array(31) },
      { fingerprint: new Uint8Array(33) },
    ])
      await expect(
        findExpenseChangeDigests(portReturning(keyed(invalid)), correction),
      ).rejects.toThrow('Invalid expense operation digest');
  });
});
