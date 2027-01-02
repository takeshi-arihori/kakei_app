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
  sealRevisedExpenseRecord,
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

/** 精算の却下後に金額を直した支出。どの保存形式にも入らない履歴を持つ。 */
const correctedAfterRejection = (expense: GroupExpense): GroupExpense =>
  expense.correctAmount({
    expectedExpenseVersion: expense.version,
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

const settlementCase = { caseId: otherExpenseId, at: new Date(registeredAt) };
const startedSettlement = (expense: GroupExpense): GroupExpense =>
  expense.startSettlement({
    ...settlementCase,
    expectedVersion: expense.version,
  });
const releasedSettlement = (expense: GroupExpense): GroupExpense =>
  startedSettlement(expense).releaseFromSettlement(settlementCase);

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
      settlementSelectable: true,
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

  it.each([
    ['却下後の金額訂正がある', correctedAfterRejection],
    ['精算中の', startedSettlement],
    ['精算から外れた', releasedSettlement],
  ])(
    '登録時の版でない支出（%s）を、鍵を割り当てる前に拒否する',
    async (_name, change) => {
      const { codec, keyPort } = createFixture();

      await expectUnavailable(
        sealExpenseRecord(codec, {
          expense: change(registrationOf().expense),
          registeredAt,
        }),
      );
      expect(keyPort.allocateForSeal).not.toHaveBeenCalled();
    },
  );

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
    ['選べるか', () => ({ settlementSelectable: false })],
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

const correctedAt = '2026-12-27T04:05:06.789Z';
const cancelledAt = '2026-12-28T07:08:09.012Z';

/** Ownerが全項目を直した版2の支出。端数1円は、余りの最も大きい参加者Cが負担する。 */
const correctedExpense = (): GroupExpense =>
  registrationOf().expense.correctBeforeSettlement({
    expectedVersion: 1,
    actor: {
      subject: 'actor-2',
      participantId: participantA,
      joinOrder: 1,
      isCurrentOwner: true,
    },
    at: new Date(correctedAt),
    reason: '金額の誤り',
    occurredOn: '2026-12-02',
    amount: 2001,
    description: null,
    payerParticipantId: participantA,
    percentages: [
      { participantId: participantA, percentage: 20 },
      { participantId: participantB, percentage: 30 },
      { participantId: participantC, percentage: 50 },
    ],
  });

/** 登録者が、再参加した後の参加者番号で取り消した版3の支出。 */
const cancelledExpense = (): GroupExpense =>
  correctedExpense().cancelBeforeSettlement({
    expectedVersion: 2,
    actor: {
      subject: 'actor-1',
      participantId: otherExpenseId,
      joinOrder: 5,
      isCurrentOwner: false,
    },
    at: new Date(cancelledAt),
    reason: null,
  });

/** 登録時の内容は、schema版1の本文と同じ形にする。 */
const initialContent = goldenPayload.slice(
  goldenPayload.indexOf('"occurredOn"'),
  -1,
);
const correctedContent =
  '"occurredOn":"2026-12-02","amount":2001,"description":null,' +
  `"payerParticipantId":"${participantA}","allocations":[` +
  `{"participantId":"${participantA}","joinOrder":1,"percentage":20,"burden":400},` +
  `{"participantId":"${participantB}","joinOrder":2,"percentage":30,"burden":600},` +
  `{"participantId":"${participantC}","joinOrder":4,"percentage":50,"burden":1001}]`;
const goldenCorrection =
  `{"version":2,"kind":"Corrected","at":"${correctedAt}","actorSubject":"actor-2",` +
  `"actorParticipantId":"${participantA}","actorJoinOrder":1,"reason":"金額の誤り",` +
  `"content":{${correctedContent}}}`;
const goldenCancellation =
  `{"version":3,"kind":"Cancelled","at":"${cancelledAt}","actorSubject":"actor-1",` +
  `"actorParticipantId":"${otherExpenseId}","actorJoinOrder":5,"reason":null,` +
  `"content":{${correctedContent}}}`;
const goldenHead =
  `{"sourceOwnerSubject":"actor-1","registeredAt":"${registeredAt}",` +
  `"status":"Cancelled","current":{${correctedContent}},`;
/** schema版2の保存形式そのもの。変わると保存済みの支出を読めなくなる。 */
const goldenRevisedPayload =
  `${goldenHead}"initial":{${initialContent}},` +
  `"revisions":[${goldenCorrection},${goldenCancellation}]}`;

const revisedHeader = { ...header, schemaVersion: 2n, aggregateVersion: 3n };

/** 正しい鍵とAADで、任意の本文をschema版2・集約の版3として暗号化した行。 */
const revisedRecordWithPayload = async (
  codec: ReturnType<typeof createFixture>['codec'],
  payload: string,
): Promise<ProtectedExpenseRecord> => {
  const { ciphertext, nonce, authenticationTag } = await codec.seal({
    header: revisedHeader,
    plaintext: new TextEncoder().encode(payload),
  });
  return {
    ...(await sealRevisedExpenseRecord(codec, {
      expense: cancelledExpense(),
      registeredAt,
    })),
    ciphertext,
    nonce,
    authenticationTag,
  };
};

describe('訂正・取消した支出の暗号化', () => {
  it.each<[string, () => GroupExpense, bigint]>([
    ['訂正した', correctedExpense, 2n],
    ['訂正して取り消した', cancelledExpense, 3n],
    [
      '訂正せずに取り消した',
      () =>
        registrationOf().expense.cancelBeforeSettlement({
          expectedVersion: 1,
          actor: {
            subject: 'actor-1',
            participantId: participantA,
            joinOrder: 1,
            isCurrentOwner: false,
          },
          at: new Date(cancelledAt),
          reason: '二重登録',
        }),
      2n,
    ],
  ])(
    '%s支出を、登録時の内容・全履歴・状態・登録時刻ごと同じ値へ戻す',
    async (_name, build, aggregateVersion) => {
      const { codec } = createFixture();
      const expense = build();

      const record = await sealRevisedExpenseRecord(codec, {
        expense,
        registeredAt,
      });
      const opened = await openExpenseRecord(codec, record);

      expect(record).toMatchObject({ schemaVersion: 2n, aggregateVersion });
      expect(opened).toEqual({ expense, registeredAt });
      expect(opened.expense.status).toBe(expense.status);
    },
  );

  it('訂正50回と取消1回の支出も、同じ値へ戻す', async () => {
    const { codec } = createFixture();
    const actor = {
      subject: 'actor-1',
      participantId: participantA,
      joinOrder: 1,
      isCurrentOwner: false,
    };
    let { expense } = registrationOf();
    for (let count = 1; count <= 50; count += 1) {
      expense = expense.correctBeforeSettlement({
        expectedVersion: expense.version,
        actor,
        at: new Date(correctedAt),
        reason: null,
        occurredOn: '2026-12-01',
        amount: 1001 + count,
        description: '🍣'.repeat(50),
        payerParticipantId: participantB,
        percentages: input.participants,
      });
    }
    expense = expense.cancelBeforeSettlement({
      expectedVersion: 51,
      actor,
      at: new Date(cancelledAt),
      reason: null,
    });

    const opened = await openExpenseRecord(
      codec,
      await sealRevisedExpenseRecord(codec, { expense, registeredAt }),
    );

    expect(opened).toEqual({ expense, registeredAt });
    expect(opened.expense.version).toBe(52);
  });

  it('保存形式を、版を含むAADと本文のbyte列で固定し、平文の項目を増やさない', async () => {
    const { codec } = createFixture();
    const { ciphertext, nonce, authenticationTag, ...plain } =
      await sealRevisedExpenseRecord(codec, {
        expense: cancelledExpense(),
        registeredAt,
      });

    const plaintext = await codec.open({
      expectedHeader: revisedHeader,
      envelope: {
        header: revisedHeader,
        aad: encodeCanonicalAad(revisedHeader),
        ciphertext,
        nonce,
        authenticationTag,
      },
    });

    expect(new TextDecoder().decode(plaintext)).toBe(goldenRevisedPayload);
    expect(plain).toEqual({
      expenseId,
      groupId,
      aggregateVersion: 3n,
      envelopeVersion: 1n,
      algorithmId: 'AES-256-GCM',
      schemaVersion: 2n,
      keyVersion: 'key-v1',
      createdAt: new Date(registeredAt),
      settlementSelectable: false,
    });
  });

  it.each<[string, () => GroupExpense]>([
    ['変更のない', () => registrationOf().expense],
    [
      '精算前の訂正の後に、却下後の金額訂正がある',
      () => correctedAfterRejection(correctedExpense()),
    ],
  ])('%s支出を、鍵を割り当てる前に拒否する', async (_name, build) => {
    const { codec, keyPort } = createFixture();

    await expectUnavailable(
      sealRevisedExpenseRecord(codec, { expense: build(), registeredAt }),
    );
    expect(keyPort.allocateForSeal).not.toHaveBeenCalled();
  });

  it('形式が不正な登録時刻を拒否する', async () => {
    const { codec, keyPort } = createFixture();

    await expectUnavailable(
      sealRevisedExpenseRecord(codec, {
        expense: correctedExpense(),
        registeredAt: '2026-12-26T01:02:03Z',
      }),
    );
    expect(keyPort.allocateForSeal).not.toHaveBeenCalled();
  });

  it('登録用の暗号化は、訂正した支出を鍵を割り当てる前に拒否する', async () => {
    const { codec, keyPort } = createFixture();

    await expectUnavailable(
      sealExpenseRecord(codec, { expense: correctedExpense(), registeredAt }),
    );
    expect(keyPort.allocateForSeal).not.toHaveBeenCalled();
  });
});

describe('訂正・取消した支出の復号の拒否', () => {
  it.each([
    [1n, 0n],
    [1n, 2n],
    [2n, 0n],
    [2n, 1n],
    [2n, -1n],
    [3n, 0n],
    [3n, 1n],
    [3n, -1n],
    [4n, 2n],
    [0n, 1n],
  ])(
    'schema版%dと集約の版%dの組を、鍵を読む前に拒否する',
    async (schemaVersion, aggregateVersion) => {
      const { codec, keyPort } = createFixture();
      const record = await sealRevisedExpenseRecord(codec, {
        expense: correctedExpense(),
        registeredAt,
      });

      await expectUnavailable(
        openExpenseRecord(codec, {
          ...record,
          schemaVersion,
          aggregateVersion,
        }),
      );
      expect(keyPort.readKey).not.toHaveBeenCalled();
    },
  );

  it.each<[string, (record: ProtectedExpenseRecord) => object]>([
    ['暗号文', (r) => ({ ciphertext: flipFirstBit(r.ciphertext) })],
    ['Tag', (r) => ({ authenticationTag: flipFirstBit(r.authenticationTag) })],
    ['支出ID', () => ({ expenseId: otherExpenseId })],
    ['Group', () => ({ groupId: otherGroupId })],
    ['1つ戻した集約の版', () => ({ aggregateVersion: 2n })],
    ['1つ進めた集約の版', () => ({ aggregateVersion: 4n })],
    [
      '変更の時刻にしたcreated_at',
      () => ({ createdAt: new Date(cancelledAt) }),
    ],
    ['選べるか', () => ({ settlementSelectable: true })],
  ])('%sが保存時と違えば拒否し、1回だけ知らせる', async (_name, change) => {
    const { codec } = createFixture();
    const record = await sealRevisedExpenseRecord(codec, {
      expense: cancelledExpense(),
      registeredAt,
    });
    const onUnavailable = vi.fn();

    await expectUnavailable(
      openExpenseRecord(codec, { ...record, ...change(record) }, onUnavailable),
    );
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith();
  });

  it('同じ支出の前の版の暗号文を、新しい版の行へ戻しても拒否する', async () => {
    const { codec } = createFixture();
    const latest = await sealRevisedExpenseRecord(codec, {
      expense: cancelledExpense(),
      registeredAt,
    });
    for (const previous of [
      await sealExpenseRecord(codec, registrationOf()),
      await sealRevisedExpenseRecord(codec, {
        expense: correctedExpense(),
        registeredAt,
      }),
    ]) {
      await expectUnavailable(
        openExpenseRecord(codec, {
          ...previous,
          schemaVersion: latest.schemaVersion,
          aggregateVersion: latest.aggregateVersion,
        }),
      );
    }
  });

  it('認証済みの集約の版が、履歴から求めた版と違えば拒否する', async () => {
    const { codec } = createFixture();
    const payload = new TextEncoder().encode(goldenRevisedPayload);
    const wrongHeader = { ...revisedHeader, aggregateVersion: 4n };
    const { ciphertext, nonce, authenticationTag } = await codec.seal({
      header: wrongHeader,
      plaintext: payload,
    });

    await expectUnavailable(
      openExpenseRecord(codec, {
        ...(await revisedRecordWithPayload(codec, goldenRevisedPayload)),
        aggregateVersion: 4n,
        ciphertext,
        nonce,
        authenticationTag,
      }),
    );
  });

  it('固定した本文は、そのままなら復号できる', async () => {
    const { codec } = createFixture();

    expect(
      await openExpenseRecord(
        codec,
        await revisedRecordWithPayload(codec, goldenRevisedPayload),
      ),
    ).toEqual({ expense: cancelledExpense(), registeredAt });
  });

  const edited = (from: string, to: string, part = goldenRevisedPayload) =>
    goldenRevisedPayload.replace(part, part.replace(from, to));

  it.each<[string, string]>([
    ['登録だけの本文', goldenPayload],
    ['知らない項目がある', edited('{', '{"extra":1,')],
    ['履歴に知らない項目がある', edited('{', '{"extra":1,', goldenCorrection)],
    ['状態がない', edited('"status":"Cancelled",', '')],
    ['状態が履歴と違う', edited('"Cancelled"', '"Registered"')],
    [
      '現在の内容が履歴と違う',
      edited('"amount":2001', '"amount":2002', goldenHead),
    ],
    ['登録時の金額だけが違う', edited('"amount":1001', '"amount":1002')],
    ['登録時の発生日が配列', edited('"2026-12-01"', '["2026-12-01"]')],
    [
      '各版の負担額が割合と合わない',
      edited(':1001}', ':1000}', goldenCorrection),
    ],
    [
      '訂正の発生日が配列',
      goldenRevisedPayload.replaceAll('"2026-12-02"', '["2026-12-02"]'),
    ],
    [
      '訂正の参加順だけが違う',
      edited('"joinOrder":4', '"joinOrder":3', goldenCorrection),
    ],
    [
      '取消の内容が直前と違う',
      edited('"amount":2001', '"amount":2002', goldenCancellation),
    ],
    ['履歴の版が飛んでいる', edited('"version":2', '"version":3')],
    ['知らない種別', edited('"Corrected"', '"Restored"')],
    ['時刻の形式が違う', edited('.789Z', '.7890Z')],
    ['操作者が空', edited('"actor-2"', '""')],
    [
      '操作者の番号が文字列',
      edited('"actorJoinOrder":1', '"actorJoinOrder":"1"'),
    ],
    ['理由が空', edited('"金額の誤り"', '""')],
    ['理由の項目がない', edited('"reason":null,', '')],
    ['履歴が空', edited(`${goldenCorrection},${goldenCancellation}`, '')],
    ['履歴が1件足りない', edited(`${goldenCorrection},`, '')],
    [
      '履歴の順序が違う',
      edited(
        `${goldenCorrection},${goldenCancellation}`,
        `${goldenCancellation},${goldenCorrection}`,
      ),
    ],
    [
      '履歴が配列でない',
      edited(
        /"revisions":.*$/.exec(goldenRevisedPayload)![0],
        '"revisions":{}}',
      ),
    ],
  ])('本文が不正（%s）なら拒否する', async (_name, payload) => {
    expect(payload).not.toBe(goldenRevisedPayload);
    const { codec } = createFixture();

    await expectUnavailable(
      openExpenseRecord(codec, await revisedRecordWithPayload(codec, payload)),
    );
  });

  it('訂正した支出の本文を、登録だけの支出の行としては読まない', async () => {
    const { codec } = createFixture();

    await expectUnavailable(
      openExpenseRecord(
        codec,
        await recordWithPayload(
          codec,
          new TextEncoder().encode(goldenRevisedPayload),
        ),
      ),
    );
  });
});

const startedAt = '2026-12-27T10:00:00.001Z';
const releasedAt = '2026-12-27T11:00:00.002Z';
const completedAt = '2026-12-29T12:00:00.003Z';
const firstCase = '44444444-4444-4444-8444-444444444444';
const secondCase = '55555555-5555-4555-8555-555555555555';
const registrant = {
  subject: 'actor-1',
  participantId: participantA,
  joinOrder: 1,
  isCurrentOwner: false,
};

const startedIn = (expense: GroupExpense, caseId = firstCase): GroupExpense =>
  expense.startSettlement({
    expectedVersion: expense.version,
    caseId,
    at: new Date(startedAt),
  });
const releasedFrom = (
  expense: GroupExpense,
  caseId = firstCase,
): GroupExpense =>
  startedIn(expense, caseId).releaseFromSettlement({
    caseId,
    at: new Date(releasedAt),
  });
const completedIn = (expense: GroupExpense): GroupExpense =>
  startedIn(expense, secondCase).completeSettlement({
    caseId: secondCase,
    at: new Date(completedAt),
  });
const settledAtOnce = (expense: GroupExpense): GroupExpense =>
  expense.settleAtOnce({
    expectedVersion: expense.version,
    caseId: secondCase,
    at: new Date(completedAt),
  });
const correctAgain = (expense: GroupExpense, amount: number): GroupExpense =>
  expense.correctBeforeSettlement({
    expectedVersion: expense.version,
    actor: registrant,
    at: new Date(correctedAt),
    reason: null,
    occurredOn: '2026-12-01',
    amount,
    description: '🍣'.repeat(50),
    payerParticipantId: participantB,
    percentages: input.participants,
  });
const cancel = (expense: GroupExpense): GroupExpense =>
  expense.cancelBeforeSettlement({
    expectedVersion: expense.version,
    actor: registrant,
    at: new Date(cancelledAt),
    reason: null,
  });

/** 訂正（版2）、対象（版3）、解放（版4）、同時に完了（版5）した支出。 */
const settledExpense = (): GroupExpense =>
  settledAtOnce(releasedFrom(correctedExpense()));

const goldenStarted = `{"version":3,"kind":"Started","at":"${startedAt}","caseId":"${firstCase}"}`;
const goldenReleased = `{"version":4,"kind":"Released","at":"${releasedAt}","caseId":"${firstCase}"}`;
const goldenCompleted = `{"version":5,"kind":"Completed","at":"${completedAt}","caseId":"${secondCase}"}`;
/** schema版3の保存形式そのもの。変わると保存済みの支出を読めなくなる。 */
const goldenSettledPayload =
  `${goldenHead.replace('"Cancelled"', '"Registered"')}"initial":{${initialContent}},` +
  `"revisions":[${goldenCorrection}],` +
  `"settlementEvents":[${goldenStarted},${goldenReleased},${goldenCompleted}]}`;

const settledHeader = { ...header, schemaVersion: 3n, aggregateVersion: 5n };

/** 正しい鍵とAADで、任意の本文をschema版3として暗号化した行。 */
const settledRecordWithPayload = async (
  codec: ReturnType<typeof createFixture>['codec'],
  payload: string,
  aggregateVersion = 5n,
  settlementSelectable = false,
): Promise<ProtectedExpenseRecord> => {
  const { ciphertext, nonce, authenticationTag } = await codec.seal({
    header: { ...settledHeader, aggregateVersion },
    plaintext: new TextEncoder().encode(payload),
  });
  return {
    ...(await sealRevisedExpenseRecord(codec, {
      expense: settledExpense(),
      registeredAt,
    })),
    aggregateVersion,
    settlementSelectable,
    ciphertext,
    nonce,
    authenticationTag,
  };
};

describe('精算の出来事を持つ支出の暗号化', () => {
  it.each<[string, () => GroupExpense, bigint, boolean]>([
    ['精算中の', () => startedIn(registrationOf().expense), 2n, false],
    ['精算から外れた', () => releasedFrom(registrationOf().expense), 3n, true],
    [
      '精算中から終わった',
      () => completedIn(registrationOf().expense),
      3n,
      false,
    ],
    [
      '申請と同時に終わった',
      () => settledAtOnce(registrationOf().expense),
      2n,
      false,
    ],
    ['訂正の後に精算中の', () => startedIn(correctedExpense()), 3n, false],
    [
      '外れた後に訂正して取り消した',
      () =>
        cancel(
          correctAgain(
            releasedFrom(releasedFrom(correctedExpense()), secondCase),
            3001,
          ),
        ),
      8n,
      false,
    ],
  ])(
    '%s支出をschema版3で保存し、全履歴と状態ごと同じ値へ戻す',
    async (_name, build, aggregateVersion, settlementSelectable) => {
      const { codec } = createFixture();
      const expense = build();

      const record = await sealRevisedExpenseRecord(codec, {
        expense,
        registeredAt,
      });
      const opened = await openExpenseRecord(codec, record);

      expect(record).toMatchObject({
        schemaVersion: 3n,
        aggregateVersion,
        settlementSelectable,
      });
      expect(opened).toEqual({ expense, registeredAt });
      expect(opened.expense.settlement).toEqual(expense.settlement);
    },
  );

  it('訂正50回、精算の出来事100件、取消1回の152版も、選べるかごと同じ値へ戻す', async () => {
    const { codec } = createFixture();
    let { expense } = registrationOf();
    for (let count = 1; count <= 50; count += 1)
      expense = correctAgain(releasedFrom(expense), 1001 + count);

    for (const last of [expense, cancel(expense)]) {
      const record = await sealRevisedExpenseRecord(codec, {
        expense: last,
        registeredAt,
      });
      expect(await openExpenseRecord(codec, record)).toEqual({
        expense: last,
        registeredAt,
      });
      // 50回対象になった支出は、未精算でも選べない。
      expect(record.settlementSelectable).toBe(false);
    }
    expect(cancel(expense).version).toBe(152);
  });

  it('保存形式を、版を含むAADと本文のbyte列で固定し、平文は選べるかだけを持つ', async () => {
    const { codec } = createFixture();
    const { ciphertext, nonce, authenticationTag, ...plain } =
      await sealRevisedExpenseRecord(codec, {
        expense: settledExpense(),
        registeredAt,
      });

    const plaintext = await codec.open({
      expectedHeader: settledHeader,
      envelope: {
        header: settledHeader,
        aad: encodeCanonicalAad(settledHeader),
        ciphertext,
        nonce,
        authenticationTag,
      },
    });

    expect(new TextDecoder().decode(plaintext)).toBe(goldenSettledPayload);
    expect(plain).toEqual({
      expenseId,
      groupId,
      aggregateVersion: 5n,
      envelopeVersion: 1n,
      algorithmId: 'AES-256-GCM',
      schemaVersion: 3n,
      keyVersion: 'key-v1',
      createdAt: new Date(registeredAt),
      settlementSelectable: false,
    });
  });

  it('版3に入らない履歴がある（版と履歴の数が合わない）支出を、鍵を割り当てる前に拒否する', async () => {
    const { codec, keyPort } = createFixture();
    // いまのDomainは精算の出来事とほかの履歴を混ぜないので、版だけを進めた支出で確かめる。
    const expense = Object.create(settledExpense(), {
      version: { value: 6 },
    }) as GroupExpense;

    await expectUnavailable(
      sealRevisedExpenseRecord(codec, { expense, registeredAt }),
    );
    expect(keyPort.allocateForSeal).not.toHaveBeenCalled();
  });
});

describe('精算の出来事を持つ支出の復号の拒否', () => {
  it.each<[string, (record: ProtectedExpenseRecord) => object]>([
    ['暗号文', (r) => ({ ciphertext: flipFirstBit(r.ciphertext) })],
    ['支出ID', () => ({ expenseId: otherExpenseId })],
    ['Group', () => ({ groupId: otherGroupId })],
    ['schema版', () => ({ schemaVersion: 2n })],
    ['1つ戻した集約の版', () => ({ aggregateVersion: 4n })],
    ['1つ進めた集約の版', () => ({ aggregateVersion: 6n })],
    ['選べるか', () => ({ settlementSelectable: true })],
  ])('%sが保存時と違えば拒否し、1回だけ知らせる', async (_name, change) => {
    const { codec } = createFixture();
    const record = await sealRevisedExpenseRecord(codec, {
      expense: settledExpense(),
      registeredAt,
    });
    const onUnavailable = vi.fn();

    await expectUnavailable(
      openExpenseRecord(codec, { ...record, ...change(record) }, onUnavailable),
    );
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith();
  });

  it('精算中の行を、精算の前の暗号文へ戻しても拒否する', async () => {
    const { codec } = createFixture();
    const started = await sealRevisedExpenseRecord(codec, {
      expense: startedIn(correctedExpense()),
      registeredAt,
    });
    const before = await sealRevisedExpenseRecord(codec, {
      expense: correctedExpense(),
      registeredAt,
    });

    await expectUnavailable(
      openExpenseRecord(codec, {
        ...started,
        ciphertext: before.ciphertext,
        nonce: before.nonce,
        authenticationTag: before.authenticationTag,
      }),
    );
  });

  it('固定した本文は、そのままなら復号できる', async () => {
    const { codec } = createFixture();

    expect(
      await openExpenseRecord(
        codec,
        await settledRecordWithPayload(codec, goldenSettledPayload),
      ),
    ).toEqual({ expense: settledExpense(), registeredAt });
  });

  it('認証済みの集約の版が、履歴から求めた版と違えば拒否する', async () => {
    const { codec } = createFixture();

    await expectUnavailable(
      openExpenseRecord(
        codec,
        await settledRecordWithPayload(codec, goldenSettledPayload, 6n),
      ),
    );
  });

  const edited = (from: string, to: string) =>
    goldenSettledPayload.replace(from, to);
  const noEvents = edited(
    `${goldenStarted},${goldenReleased},${goldenCompleted}`,
    '',
  );

  // 選べるかの照合だけで拒否されないよう、出来事を落とした本文では、その状態での値を渡す。
  it.each<[string, string, bigint?, boolean?]>([
    ['精算の出来事が空', noEvents, 2n, true],
    [
      '精算の出来事の項目がない',
      noEvents.replace(',"settlementEvents":[]', ''),
      2n,
      true,
    ],
    [
      '出来事が配列でない',
      edited(
        /"settlementEvents":.*$/.exec(goldenSettledPayload)![0],
        '"settlementEvents":{}}',
      ),
    ],
    [
      '出来事に知らない項目がある',
      edited(goldenStarted, goldenStarted.replace('{', '{"extra":1,')),
    ],
    ['知らない種別', edited('"Started"', '"Reserved"')],
    ['最初の出来事が解放', edited(`${goldenStarted},`, ''), 4n],
    ['解放が足りない', edited(`${goldenReleased},`, ''), 4n],
    [
      '解放した精算が違う',
      edited(goldenReleased, goldenReleased.replace(firstCase, secondCase)),
    ],
    [
      'Case IDが大文字',
      goldenSettledPayload.replaceAll(
        secondCase,
        'AAAAAAAA-5555-4555-8555-555555555555',
      ),
    ],
    [
      'Case IDが配列',
      edited(
        goldenCompleted,
        goldenCompleted.replace(`"${secondCase}"`, `["${secondCase}"]`),
      ),
    ],
    ['時刻の形式が違う', edited('.001Z', '.0010Z')],
    ['出来事の版が飛んでいる', edited('"version":5', '"version":6')],
    ['出来事の版が文字列', edited('"version":5', '"version":"5"')],
    ['出来事の版が訂正と重なる', edited('"version":3', '"version":2')],
    [
      '出来事の並びが版の順でない',
      edited(
        `${goldenStarted},${goldenReleased}`,
        `${goldenReleased},${goldenStarted}`,
      ),
    ],
    [
      '精算中に訂正している',
      edited('"version":3', '"version":9')
        .replace('"version":2', '"version":3')
        .replace('"version":9', '"version":2'),
    ],
    ['状態が履歴と違う', edited('"Registered"', '"Cancelled"')],
  ])(
    '本文が不正（%s）なら拒否する',
    async (_name, payload, version, selectable) => {
      expect(payload).not.toBe(goldenSettledPayload);
      const { codec } = createFixture();

      await expectUnavailable(
        openExpenseRecord(
          codec,
          await settledRecordWithPayload(codec, payload, version, selectable),
        ),
      );
    },
  );

  it('精算の出来事を持つ本文を、schema版2の行としては読まない', async () => {
    const { codec } = createFixture();
    const schema2 = { ...settledHeader, schemaVersion: 2n };
    const { ciphertext, nonce, authenticationTag } = await codec.seal({
      header: schema2,
      plaintext: new TextEncoder().encode(goldenSettledPayload),
    });

    await expectUnavailable(
      openExpenseRecord(codec, {
        ...(await settledRecordWithPayload(codec, goldenSettledPayload)),
        schemaVersion: 2n,
        ciphertext,
        nonce,
        authenticationTag,
      }),
    );
  });
});
