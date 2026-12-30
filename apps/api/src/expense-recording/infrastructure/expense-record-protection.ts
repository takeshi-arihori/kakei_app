import {
  PROTECTED_RECORD_ALGORITHM,
  PROTECTED_RECORD_APP,
  PROTECTED_RECORD_ENVELOPE_VERSION,
  encodeCanonicalAad,
  type ProtectedRecordCodec,
} from '../../shared/infrastructure/protected-record/index.js';
import type { ExpenseRegistration } from '../application/expense-registration-store.js';
import {
  decodeExpenseRecordPayload,
  decodeRevisedExpenseRecordPayload,
  encodeExpenseRecordPayload,
  encodeRevisedExpenseRecordPayload,
  type ExpenseRecordReference,
  type StoredExpense,
} from './expense-record-payload.js';

/** 登録だけの支出の集約の版。 */
const REGISTERED_VERSION = 1n;

/** 本文の形式。どちらを使うかは集約の版だけで決まり、ほかの組合せを認めない。 */
type PayloadFormat = Readonly<{
  schemaVersion: bigint;
  decode: (
    bytes: Uint8Array,
    reference: ExpenseRecordReference,
  ) => StoredExpense;
}>;

const REGISTERED_FORMAT: PayloadFormat = {
  schemaVersion: 1n,
  decode: decodeExpenseRecordPayload,
};

const REVISED_FORMAT: PayloadFormat = {
  schemaVersion: 2n,
  decode: decodeRevisedExpenseRecordPayload,
};

const formatOf = (aggregateVersion: bigint): PayloadFormat => {
  if (aggregateVersion < REGISTERED_VERSION)
    throw new ExpenseRecordUnavailable();
  return aggregateVersion === REGISTERED_VERSION
    ? REGISTERED_FORMAT
    : REVISED_FORMAT;
};

/** `expense_aggregate_record`の1行。`ciphertext`のほかは平文なので、業務の値を足さない。 */
export type ProtectedExpenseRecord = Readonly<{
  /** 支出ID。Envelopeの論理Record IDを兼ねる。 */
  expenseId: string;
  /** 支出が属するGroup。鍵もこのGroup単位で選ぶ。 */
  groupId: string;
  /** 支出の集約の版。 */
  aggregateVersion: bigint;
  /** Canonical AADの形式の版。 */
  envelopeVersion: bigint;
  /** 認証付き暗号の名前。 */
  algorithmId: string;
  /** 暗号化した本文の形式の版。 */
  schemaVersion: bigint;
  /** 暗号化に使ったDEKの版。 */
  keyVersion: string;
  /** 支出の業務の値、登録時刻、訂正・取消の履歴と状態の暗号文。 */
  ciphertext: Uint8Array;
  /** 鍵Portが割り当てた12 byteのNonce。 */
  nonce: Uint8Array;
  /** 16 byteの認証Tag。 */
  authenticationTag: Uint8Array;
  /** 登録時刻と同じ時刻。並びと`after`の基準にだけ使い、業務の値として返さない。 */
  createdAt: Date;
}>;

/** 支出を暗号化または復号できない失敗。原因・値・識別子を含めない。 */
export class ExpenseRecordUnavailable extends Error {
  /** 固定のmessageだけを持つErrorを作る。 */
  constructor() {
    super('Expense record unavailable');
    this.name = 'ExpenseRecordUnavailable';
  }
}

const headerOf = (
  { expenseId, groupId }: ExpenseRecordReference,
  aggregateVersion: bigint,
) =>
  ({
    envelopeVersion: PROTECTED_RECORD_ENVELOPE_VERSION,
    algorithmId: PROTECTED_RECORD_ALGORITHM,
    app: PROTECTED_RECORD_APP,
    contextName: 'expense-recording',
    recordKind: 'expense',
    groupId,
    logicalRecordId: expenseId,
    schemaVersion: formatOf(aggregateVersion).schemaVersion,
    aggregateVersion,
    revisionOrdinal: null,
  }) as const;

const sealWith = async <Stored extends StoredExpense>(
  codec: Pick<ProtectedRecordCodec, 'seal'>,
  stored: Stored,
  encode: (stored: Stored) => Uint8Array,
): Promise<ProtectedExpenseRecord> => {
  try {
    const plaintext = encode(stored);
    const { id, groupId } = stored.expense.snapshot();
    const reference = { expenseId: id.value, groupId };
    const aggregateVersion = BigInt(stored.expense.version);
    const envelope = await codec.seal({
      header: headerOf(reference, aggregateVersion),
      plaintext,
    });
    return Object.freeze({
      ...reference,
      aggregateVersion,
      envelopeVersion: envelope.header.envelopeVersion,
      algorithmId: envelope.header.algorithmId,
      schemaVersion: envelope.header.schemaVersion,
      keyVersion: envelope.header.keyVersion,
      ciphertext: envelope.ciphertext,
      nonce: envelope.nonce,
      authenticationTag: envelope.authenticationTag,
      createdAt: new Date(stored.registeredAt),
    });
  } catch {
    throw new ExpenseRecordUnavailable();
  }
};

/**
 * 登録事実を暗号化し、保存する1行を作る（ADR `expense-registration-consistency-and-protection`
 * §3・§4）。暗号文は、AADで支出IDとGroupに結び付ける。
 * @param codec 既存のEnvelopeで暗号化する境界。
 * @param registration 訂正のない版1の支出と登録時刻。
 * @returns 平文が技術項目だけの行。
 * @throws ExpenseRecordUnavailable 版・登録時刻・IDの形式が不正、または鍵・暗号の障害。
 */
export const sealExpenseRecord = (
  codec: Pick<ProtectedRecordCodec, 'seal'>,
  registration: ExpenseRegistration,
): Promise<ProtectedExpenseRecord> =>
  sealWith(codec, registration, encodeExpenseRecordPayload);

/**
 * 訂正・取消した支出を暗号化し、同じ支出の行を置き換える1行を作る（ADR
 * `manual-expense-correction-and-cancellation` §7）。登録の経路が変更済みの支出を新しい支出として
 * 保存しないよう、`sealExpenseRecord`と分ける。版の先着は、行を更新する側が確かめる。
 * @param codec 既存のEnvelopeで暗号化する境界。
 * @param stored 精算前の訂正・取消だけで版2以上に進んだ支出と、登録したときの登録時刻。
 * @returns 平文が技術項目だけの行。`createdAt`は登録時刻のまま変わらない。
 * @throws ExpenseRecordUnavailable 変更のない支出、ほかの操作の履歴がある支出、登録時刻・IDの形式が
 *   不正、または鍵・暗号の障害。
 */
export const sealRevisedExpenseRecord = (
  codec: Pick<ProtectedRecordCodec, 'seal'>,
  stored: StoredExpense,
): Promise<ProtectedExpenseRecord> =>
  sealWith(codec, stored, encodeRevisedExpenseRecordPayload);

/**
 * 保存した1行を検証して復号する。知らない版と、schema版と集約の版の認めない組合せは鍵を読む前に
 * 拒否し、改ざん・行の差替え・`created_at`の書換え・履歴との食い違いがあれば、一部の値も返さない。
 * 閲覧の可否は呼出し側が先に確かめる。
 * @param codec 既存のEnvelopeを復号する境界。
 * @param record 保存した行。
 * @param onUnavailable 復号できなかったことだけを知らせる通知。通知の失敗は無視する。
 * @returns 保存時と同じ支出と登録時刻。訂正・取消した支出は、登録時の内容・全履歴・状態も持つ。
 * @throws ExpenseRecordUnavailable 知らない版、改ざん、差替え、時刻の不一致、鍵の障害。
 *   理由を区別しない。
 */
export const openExpenseRecord = async (
  codec: Pick<ProtectedRecordCodec, 'open'>,
  record: ProtectedExpenseRecord,
  onUnavailable?: () => void,
): Promise<StoredExpense> => {
  try {
    const header = {
      ...headerOf(record, record.aggregateVersion),
      keyVersion: record.keyVersion,
    };
    if (
      record.envelopeVersion !== header.envelopeVersion ||
      record.algorithmId !== header.algorithmId ||
      record.schemaVersion !== header.schemaVersion
    )
      throw new ExpenseRecordUnavailable();
    const plaintext = await codec.open({
      expectedHeader: header,
      envelope: {
        header,
        aad: encodeCanonicalAad(header),
        ciphertext: record.ciphertext,
        nonce: record.nonce,
        authenticationTag: record.authenticationTag,
      },
    });
    const stored = formatOf(record.aggregateVersion).decode(plaintext, record);
    if (
      record.aggregateVersion !== BigInt(stored.expense.version) ||
      record.createdAt.getTime() !== Date.parse(stored.registeredAt)
    )
      throw new ExpenseRecordUnavailable();
    return stored;
  } catch {
    try {
      onUnavailable?.();
    } catch {
      // 通知の失敗で、値を含まない失敗を置き換えない。
    }
    throw new ExpenseRecordUnavailable();
  }
};
