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
  encodeExpenseRecordPayload,
} from './expense-record-payload.js';

const SCHEMA_VERSION = 1n;
/** 登録だけを扱うので、集約の版は1に固定する。訂正を足すときに広げる。 */
const AGGREGATE_VERSION = 1n;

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
  /** 支出の業務の値と登録時刻の暗号文。 */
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

const headerOf = (expenseId: string, groupId: string) =>
  ({
    envelopeVersion: PROTECTED_RECORD_ENVELOPE_VERSION,
    algorithmId: PROTECTED_RECORD_ALGORITHM,
    app: PROTECTED_RECORD_APP,
    contextName: 'expense-recording',
    recordKind: 'expense',
    groupId,
    logicalRecordId: expenseId,
    schemaVersion: SCHEMA_VERSION,
    aggregateVersion: AGGREGATE_VERSION,
    revisionOrdinal: null,
  }) as const;

/**
 * 登録事実を暗号化し、保存する1行を作る（ADR `expense-registration-consistency-and-protection`
 * §3・§4）。暗号文は、AADで支出IDとGroupに結び付ける。
 * @param codec 既存のEnvelopeで暗号化する境界。
 * @param registration 訂正のない版1の支出と登録時刻。
 * @returns 平文が技術項目だけの行。
 * @throws ExpenseRecordUnavailable 版・登録時刻・IDの形式が不正、または鍵・暗号の障害。
 */
export const sealExpenseRecord = async (
  codec: Pick<ProtectedRecordCodec, 'seal'>,
  registration: ExpenseRegistration,
): Promise<ProtectedExpenseRecord> => {
  try {
    const plaintext = encodeExpenseRecordPayload(registration);
    const { id, groupId } = registration.expense.snapshot();
    const envelope = await codec.seal({
      header: headerOf(id.value, groupId),
      plaintext,
    });
    return Object.freeze({
      expenseId: id.value,
      groupId,
      aggregateVersion: AGGREGATE_VERSION,
      envelopeVersion: envelope.header.envelopeVersion,
      algorithmId: envelope.header.algorithmId,
      schemaVersion: envelope.header.schemaVersion,
      keyVersion: envelope.header.keyVersion,
      ciphertext: envelope.ciphertext,
      nonce: envelope.nonce,
      authenticationTag: envelope.authenticationTag,
      createdAt: new Date(registration.registeredAt),
    });
  } catch {
    throw new ExpenseRecordUnavailable();
  }
};

/**
 * 保存した1行を検証して復号する。知らない版は鍵を読む前に拒否し、改ざん・行の差替え・
 * `created_at`の書換えがあれば、一部の値も返さない。閲覧の可否は呼出し側が先に確かめる。
 * @param codec 既存のEnvelopeを復号する境界。
 * @param record 保存した行。
 * @param onUnavailable 復号できなかったことだけを知らせる通知。通知の失敗は無視する。
 * @returns 登録時と同じ支出と登録時刻。
 * @throws ExpenseRecordUnavailable 知らない版、改ざん、差替え、時刻の不一致、鍵の障害。
 *   理由を区別しない。
 */
export const openExpenseRecord = async (
  codec: Pick<ProtectedRecordCodec, 'open'>,
  record: ProtectedExpenseRecord,
  onUnavailable?: () => void,
): Promise<ExpenseRegistration> => {
  try {
    const header = {
      ...headerOf(record.expenseId, record.groupId),
      keyVersion: record.keyVersion,
    };
    if (
      record.envelopeVersion !== header.envelopeVersion ||
      record.algorithmId !== header.algorithmId ||
      record.schemaVersion !== header.schemaVersion ||
      record.aggregateVersion !== header.aggregateVersion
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
    const registration = decodeExpenseRecordPayload(plaintext, record);
    if (record.createdAt.getTime() !== Date.parse(registration.registeredAt))
      throw new ExpenseRecordUnavailable();
    return registration;
  } catch {
    try {
      onUnavailable?.();
    } catch {
      // 通知の失敗で、値を含まない失敗を置き換えない。
    }
    throw new ExpenseRecordUnavailable();
  }
};
