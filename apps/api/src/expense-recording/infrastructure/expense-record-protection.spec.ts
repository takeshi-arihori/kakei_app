import { describe, expect, it, vi } from 'vitest';

import {
  createProtectedRecordCodec,
  encodeCanonicalAad,
  importProtectedRecordKey,
  type ProtectedRecordHeader,
  type ProtectedRecordKeyPort,
} from '../../shared/infrastructure/protected-record/index.js';
import type { ExpenseRegistration } from '../application/expense-registration-store.js';
import {
  GroupExpense,
  type RegisterGroupExpenseInput,
} from '../domain/group-expense.js';
import {
  ExpenseRecordUnavailable,
  openExpenseRecord,
  sealExpenseRecord,
  type ProtectedExpenseRecord,
} from './expense-record-protection.js';

const groupId = '99999999-9999-4999-8999-999999999999';
const otherGroupId = '88888888-8888-4888-8888-888888888888';
const expenseId = '0b0e7c1e-5a0f-4c55-9d5e-2f6a1c3b4d5e';
const otherExpenseId = '1c1f8d2f-6b1a-4d66-8e6f-3a7b2d4c5e6f';
const participantA = '11111111-1111-4111-8111-111111111111';
const participantB = '22222222-2222-4222-8222-222222222222';
const participantC = '33333333-3333-4333-8333-333333333333';
const registeredAt = '2026-12-26T01:02:03.456Z';

const input: RegisterGroupExpenseInput = {
  id: expenseId,
  groupId,
  sourceOwnerSubject: 'actor-1',
  occurredOn: '2026-12-01',
  amount: 1001,
  description: '夕食 🍣',
  payerParticipantId: participantB,
  participants: [
    { participantId: participantA, joinOrder: 1, percentage: 50 },
    { participantId: participantB, joinOrder: 2, percentage: 50 },
    { participantId: participantC, joinOrder: 4, percentage: 0 },
  ],
};
const registrationOf = (
  override: Partial<RegisterGroupExpenseInput> = {},
): ExpenseRegistration => ({
  expense: GroupExpense.register({ ...input, ...override }),
  registeredAt,
});

/** 保存形式そのもの。変わると保存済みの支出を読めなくなる。端数1円は実支払者が負担する。 */
const goldenPayload =
  '{"sourceOwnerSubject":"actor-1","registeredAt":"2026-12-26T01:02:03.456Z",' +
  '"occurredOn":"2026-12-01","amount":1001,"description":"夕食 🍣",' +
  `"payerParticipantId":"${participantB}","allocations":[` +
  `{"participantId":"${participantA}","joinOrder":1,"percentage":50,"burden":500},` +
  `{"participantId":"${participantB}","joinOrder":2,"percentage":50,"burden":501},` +
  `{"participantId":"${participantC}","joinOrder":4,"percentage":0,"burden":0}]}`;

const header: Extract<
  ProtectedRecordHeader,
  { contextName: 'expense-recording' }
> = {
  envelopeVersion: 1n,
  algorithmId: 'AES-256-GCM',
  app: 'kakei_app',
  contextName: 'expense-recording',
  recordKind: 'expense',
  groupId,
  logicalRecordId: expenseId,
  schemaVersion: 1n,
  keyVersion: 'key-v1',
  aggregateVersion: 1n,
  revisionOrdinal: null,
};

/** どのContext・Group・版にも同じ鍵を返す。差替えを、鍵の違いではなくAADが拒否することを示す。 */
const createFixture = () => {
  const key = importProtectedRecordKey(new Uint8Array(32).fill(7));
  let sealCount = 0;
  const keyPort = {
    allocateForSeal: vi.fn<ProtectedRecordKeyPort['allocateForSeal']>(() => {
      sealCount += 1;
      const nonce = new Uint8Array(12);
      nonce[11] = sealCount;
      return Promise.resolve({
        status: 'allocated',
        key,
        keyVersion: 'key-v1',
        nonce,
        sealCount: BigInt(sealCount),
      });
    }),
    readKey: vi.fn<ProtectedRecordKeyPort['readKey']>(() =>
      Promise.resolve({ status: 'available', key, lifecycle: 'current' }),
    ),
    requestRotation: vi.fn<ProtectedRecordKeyPort['requestRotation']>(() =>
      Promise.resolve(),
    ),
  };
  return { keyPort, codec: createProtectedRecordCodec({ keyPort }) };
};

/** 正しい鍵とAADで任意の本文を暗号化した行。本文の検査だけを確かめるために使う。 */
const recordWithPayload = async (
  codec: ReturnType<typeof createFixture>['codec'],
  plaintext: Uint8Array,
): Promise<ProtectedExpenseRecord> => {
  const { ciphertext, nonce, authenticationTag } = await codec.seal({
    header,
    plaintext,
  });
  return {
    ...(await sealExpenseRecord(codec, registrationOf())),
    ciphertext,
    nonce,
    authenticationTag,
  };
};

const flipFirstBit = (bytes: Uint8Array): Uint8Array =>
  bytes.map((byte, index) => (index === 0 ? byte ^ 1 : byte));

const expectUnavailable = async (operation: Promise<unknown>) => {
  const error = await operation.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ExpenseRecordUnavailable);
  expect((error as Error).message).toBe('Expense record unavailable');
  expect((error as Error).cause).toBeUndefined();
};

describe('支出の暗号化', () => {
  it.each<[string, Partial<RegisterGroupExpenseInput>]>([
    ['内容・端数・0%の参加者がある', {}],
    ['内容がない', { description: null }],
    [
      '参加者が1人',
      {
        payerParticipantId: participantA,
        participants: [
          { participantId: participantA, joinOrder: 3, percentage: 100 },
        ],
      },
    ],
  ])('%s支出を、登録時刻とともに同じ値へ戻す', async (_name, override) => {
    const { codec } = createFixture();
    const registration = registrationOf(override);

    const opened = await openExpenseRecord(
      codec,
      await sealExpenseRecord(codec, registration),
    );

    expect(opened).toEqual(registration);
    expect(opened.expense).toBeInstanceOf(GroupExpense);
  });

  it('平文で持つのは技術項目だけで、鍵をExpense RecordingとGroupの組で要求する', async () => {
    const { codec, keyPort } = createFixture();

    const record = await sealExpenseRecord(codec, registrationOf());
    await openExpenseRecord(codec, record);

    const { ciphertext, nonce, authenticationTag, ...plain } = record;
    expect(plain).toEqual({
      expenseId,
      groupId,
      aggregateVersion: 1n,
      envelopeVersion: 1n,
      algorithmId: 'AES-256-GCM',
      schemaVersion: 1n,
      keyVersion: 'key-v1',
      createdAt: new Date(registeredAt),
    });
    expect(nonce).toHaveLength(12);
    expect(authenticationTag).toHaveLength(16);
    expect(Buffer.from(ciphertext).includes('actor-1')).toBe(false);
    const scope = { contextName: 'expense-recording', groupId };
    expect(keyPort.allocateForSeal).toHaveBeenCalledExactlyOnceWith(scope);
    expect(keyPort.readKey).toHaveBeenCalledExactlyOnceWith({
      ...scope,
      keyVersion: 'key-v1',
    });
  });

  it('保存形式を、支出IDとGroupに束縛したAADと本文のbyte列で固定する', async () => {
    const { codec } = createFixture();
    const { ciphertext, nonce, authenticationTag } = await sealExpenseRecord(
      codec,
      registrationOf(),
    );

    const plaintext = await codec.open({
      expectedHeader: header,
      envelope: {
        header,
        aad: encodeCanonicalAad(header),
        ciphertext,
        nonce,
        authenticationTag,
      },
    });

    expect(new TextDecoder().decode(plaintext)).toBe(goldenPayload);
  });

  it('登録時の版でない支出を、鍵を割り当てる前に拒否する', async () => {
    const { codec, keyPort } = createFixture();
    const corrected = registrationOf().expense.correctAmount({
      expectedExpenseVersion: 1,
      expectedCaseVersion: 1,
      caseFact: {
        groupId,
        expenseId,
        caseId: otherExpenseId,
        version: 1,
        lifecycle: 'Rejected',
        allTargetsReleased: true,
      },
      actorSubject: 'actor-1',
      currentOwnerSubject: 'actor-1',
      amount: 2000,
      reason: '金額の誤り',
      correctedAt: new Date(registeredAt),
    });

    await expectUnavailable(
      sealExpenseRecord(codec, { expense: corrected, registeredAt }),
    );
    expect(keyPort.allocateForSeal).not.toHaveBeenCalled();
  });

  it.each([
    '',
    '2026-12-26',
    '2026-12-26T01:02:03Z',
    '2026-02-30T00:00:00.000Z',
  ])(
    '形式が不正な登録時刻（%j）を、鍵を割り当てる前に拒否する',
    async (invalid) => {
      const { codec, keyPort } = createFixture();

      await expectUnavailable(
        sealExpenseRecord(codec, {
          ...registrationOf(),
          registeredAt: invalid,
        }),
      );
      expect(keyPort.allocateForSeal).not.toHaveBeenCalled();
    },
  );

  it('鍵の障害を、原因を含まない失敗にする', async () => {
    const { codec, keyPort } = createFixture();
    keyPort.allocateForSeal.mockRejectedValue(new Error(`secret ${groupId}`));

    await expectUnavailable(sealExpenseRecord(codec, registrationOf()));
  });
});

describe('支出の復号の拒否', () => {
  it.each<[string, (record: ProtectedExpenseRecord) => object]>([
    ['暗号文', (r) => ({ ciphertext: flipFirstBit(r.ciphertext) })],
    ['Nonce', (r) => ({ nonce: flipFirstBit(r.nonce) })],
    ['Tag', (r) => ({ authenticationTag: flipFirstBit(r.authenticationTag) })],
    ['短いTag', (r) => ({ authenticationTag: r.authenticationTag.slice(1) })],
    ['支出ID', () => ({ expenseId: otherExpenseId })],
    ['Group', () => ({ groupId: otherGroupId })],
    ['鍵版', () => ({ keyVersion: 'key-v2' })],
    ['形式が不正な鍵版', () => ({ keyVersion: 'key v1' })],
    [
      '1ミリ秒進めたcreated_at',
      () => ({ createdAt: new Date(Date.parse(registeredAt) + 1) }),
    ],
    [
      '1ミリ秒戻したcreated_at',
      () => ({ createdAt: new Date(Date.parse(registeredAt) - 1) }),
    ],
    ['無効なcreated_at', () => ({ createdAt: new Date(Number.NaN) })],
  ])('%sが保存時と違えば拒否し、1回だけ知らせる', async (_name, change) => {
    const { codec } = createFixture();
    const record = await sealExpenseRecord(codec, registrationOf());
    const onUnavailable = vi.fn();

    await expectUnavailable(
      openExpenseRecord(codec, { ...record, ...change(record) }, onUnavailable),
    );
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith();
  });

  it.each<[string, Partial<ProtectedExpenseRecord>]>([
    ['Envelope版', { envelopeVersion: 2n }],
    ['algorithm', { algorithmId: 'AES-128-GCM' }],
    ['schema版', { schemaVersion: 2n }],
    ['集約の版', { aggregateVersion: 2n }],
  ])('知らない%sを、鍵を読む前に拒否する', async (_name, override) => {
    const { codec, keyPort } = createFixture();
    const record = await sealExpenseRecord(codec, registrationOf());

    await expectUnavailable(
      openExpenseRecord(codec, { ...record, ...override }),
    );
    expect(keyPort.readKey).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<RegisterGroupExpenseInput>]>([
    ['同じGroupの別の支出', { id: otherExpenseId }],
    ['別のGroupの支出', { groupId: otherGroupId }],
  ])('%sの暗号文との入替えを拒否する', async (_name, override) => {
    const { codec } = createFixture();
    const record = await sealExpenseRecord(codec, registrationOf());
    const { ciphertext, nonce, authenticationTag } = await sealExpenseRecord(
      codec,
      registrationOf(override),
    );

    await expectUnavailable(
      openExpenseRecord(codec, {
        ...record,
        ciphertext,
        nonce,
        authenticationTag,
      }),
    );
  });

  it('同じIDと鍵で作った別のContextの暗号文を拒否する', async () => {
    const { codec } = createFixture();
    const record = await sealExpenseRecord(codec, registrationOf());
    const { ciphertext, nonce, authenticationTag } = await codec.seal({
      header: {
        ...header,
        contextName: 'group-management',
        recordKind: 'group',
      },
      plaintext: new TextEncoder().encode(goldenPayload),
    });

    await expectUnavailable(
      openExpenseRecord(codec, {
        ...record,
        ciphertext,
        nonce,
        authenticationTag,
      }),
    );
  });

  it.each<[string, string]>([
    ['JSONでない', 'not json'],
    ['objectでない', 'null'],
    ['項目が足りない', goldenPayload.replace('"amount":1001,', '')],
    ['内容の項目がない', goldenPayload.replace('"description":"夕食 🍣",', '')],
    ['知らない項目がある', goldenPayload.replace('{', '{"extra":1,')],
    ['項目が重複する', goldenPayload.replace('{', '{"amount":1,')],
    ['金額が文字列', goldenPayload.replace('1001', '"1001"')],
    ['発生日が配列', goldenPayload.replace('"2026-12-01"', '["2026-12-01"]')],
    ['実在しない発生日', goldenPayload.replace('2026-12-01', '2026-02-30')],
    ['割合の合計が100でない', goldenPayload.replace(':50', ':40')],
    ['参加者でない実支払者', goldenPayload.replace(participantB, otherGroupId)],
    ['負担額が割合と合わない', goldenPayload.replace(':500}', ':501}')],
    ['参加者が配列でない', goldenPayload.replace(/\[.*\]/, '{}')],
    ['登録時刻の形式が違う', goldenPayload.replace('.456Z', '.4560Z')],
  ])('本文が不正（%s）なら拒否する', async (_name, payload) => {
    expect(payload).not.toBe(goldenPayload);
    const { codec } = createFixture();
    const record = await recordWithPayload(
      codec,
      new TextEncoder().encode(payload),
    );

    await expectUnavailable(openExpenseRecord(codec, record));
  });

  it('不正なUTF-8の本文を拒否する', async () => {
    const { codec } = createFixture();
    const bytes = new TextEncoder().encode(goldenPayload);
    bytes[bytes.indexOf(0xe5)] = 0xff;

    await expectUnavailable(
      openExpenseRecord(codec, await recordWithPayload(codec, bytes)),
    );
  });

  it('鍵の喪失を拒否し、通知の失敗で元の失敗を置き換えない', async () => {
    const { codec, keyPort } = createFixture();
    const record = await sealExpenseRecord(codec, registrationOf());
    keyPort.readKey.mockResolvedValue({ status: 'key-lost' });

    await expectUnavailable(
      openExpenseRecord(codec, record, () => {
        throw new Error('alert failed');
      }),
    );
  });
});
