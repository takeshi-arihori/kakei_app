import {
  importPurposeSeparatedDigest,
  type PurposeSeparatedDigest,
} from '../../shared/application/purpose-separated-digest.js';
import type { ExpenseChangeOperation } from '../application/expense-change-store.js';
import type {
  ExpenseRegistrationContent,
  ExpenseRegistrationOperation,
} from '../application/expense-registration-store.js';

/**
 * 再送照合用の鍵の、ただ1つの世代。Migration 0015のCHECKと同じ値にする。
 * 版を切り替えると照合も保存も失敗する（ADR `expense-registration-consistency-and-protection` §5）。
 */
export const EXPENSE_OPERATION_DIGEST_KEY_VERSION = 'expense-operation-v1';

const DIGEST_LENGTH = 32;
const LONE_SURROGATE = /\p{Surrogate}/u;
const textEncoder = new TextEncoder();

/** 1つの操作のlocatorとfingerprintを作るための、用途鍵への入力。 */
export type ExpenseOperationDigestRequest = Readonly<{
  /** 用途鍵の名前空間。鍵はGroupごとに分け、Groupを横断した同一性を作らない。 */
  groupId: string;
  /** 操作の同一性。操作者と`operationId`だけで決まる。 */
  locator: Readonly<{
    /** 鍵を選ぶ用途の固定値。 */
    purpose: 'expense-operation-locator/v1';
    /** 変更せずに鍵へ渡すCanonical TLV。 */
    canonicalInput: Uint8Array;
  }>;
  /** 内容の同一性。操作者と`operationId`も含み、同じ内容の別の支出とは一致しない。 */
  fingerprint: Readonly<{
    /** 鍵を選ぶ用途の固定値。 */
    purpose: 'expense-operation-fingerprint/v1';
    /** 変更せずに鍵へ渡すCanonical TLV。 */
    canonicalInput: Uint8Array;
  }>;
}>;

/** 用途鍵Providerの、検査前の結果。 */
export type ExpenseOperationKeyedDigests = Readonly<{
  /** locator用の鍵で作った32 byte。 */
  locator: Uint8Array;
  /** fingerprint用の鍵で作った32 byte。 */
  fingerprint: Uint8Array;
  /** 両方の鍵の版。1つの版は、Groupごとに1つの鍵Materialだけを指す。 */
  digestKeyVersion: string;
}>;

/**
 * Group単位の再送照合用鍵のPort。locatorとfingerprintで別の鍵を使い、支出のDEKや
 * 他Contextの鍵ともMaterialを共有しない。
 */
export interface ExpenseOperationDigestKeyPort {
  /**
   * 発行済みの鍵でDigestを作る。鍵を発行しない。
   * @param request `expenseOperationDigestRequest`または`expenseChangeDigestRequest`が作った
   *   入力。変更せずに使う。
   * @returns Digest。鍵を一度も発行していないGroup（不在のGroupを含む）は`null`。
   * @throws Error 発行済みの鍵の喪失、版の不一致、Provider障害。`null`にすると再送を
   *   見落として重複登録になるので、区別する。
   */
  find(
    request: ExpenseOperationDigestRequest,
  ): Promise<ExpenseOperationKeyedDigests | null>;

  /**
   * 登録のために、鍵が未発行なら発行してDigestを作る。同時に呼んでも、同じGroupの鍵は
   * 1つに確定する。在籍を確認した後にだけ呼ぶ。
   * @param request `expenseOperationDigestRequest`が作った入力。変更せずに使う。
   * @returns 検査前のDigestと鍵版。`null`を返さない。
   * @throws Error 発行済みの鍵の喪失、版の不一致、Provider障害。失った鍵を発行し直さない。
   */
  findOrIssue(
    request: ExpenseOperationDigestRequest,
  ): Promise<ExpenseOperationKeyedDigests>;
}

/** 保存と照合に使う、検査済みのDigest。 */
export type ExpenseOperationDigests = Readonly<{
  /** Group内で操作を一意に決めるDigest。 */
  locator: PurposeSeparatedDigest;
  /** 再送の内容が同じかを決めるDigest。 */
  fingerprint: PurposeSeparatedDigest;
  /** 常に`EXPENSE_OPERATION_DIGEST_KEY_VERSION`。 */
  digestKeyVersion: typeof EXPENSE_OPERATION_DIGEST_KEY_VERSION;
}>;

const rejectInput = (): never => {
  throw new TypeError('Invalid expense operation digest input');
};

const concat = (parts: readonly Uint8Array[]): Uint8Array =>
  Uint8Array.from(Buffer.concat(parts));

/** Tag 1 byte、big-endianの長さ4 byte、値。 */
const field = (tag: number, value: string | Uint8Array): Uint8Array => {
  // 対になっていないサロゲートはUTF-8で同じ置換文字になり、違う内容が一致してしまう。
  if (
    value.length === 0 ||
    (typeof value === 'string' && LONE_SURROGATE.test(value))
  )
    return rejectInput();
  const bytes = typeof value === 'string' ? textEncoder.encode(value) : value;
  const header = new Uint8Array(5);
  header[0] = tag;
  new DataView(header.buffer).setUint32(1, bytes.length, false);
  return concat([header, bytes]);
};

const allocationsField = (
  tag: number,
  allocations: ExpenseRegistrationContent['allocations'],
): Uint8Array => {
  const encoded = allocations.map(({ participantId, percentage }, index) => {
    // Portの契約どおりの昇順でなければ、同じ内容の再送が別の内容になる。
    const previous = allocations[index - 1];
    if (previous !== undefined && previous.participantId >= participantId)
      return rejectInput();
    return concat([field(1, participantId), field(2, String(percentage))]);
  });
  return field(tag, concat(encoded));
};

const contentFields = (content: ExpenseRegistrationContent): Uint8Array[] => [
  field(4, content.occurredOn),
  field(5, String(content.amount)),
  ...(content.description === null ? [] : [field(6, content.description)]),
  field(7, content.payerParticipantId),
  allocationsField(8, content.allocations),
];

/** 登録と変更で同じlocatorと、共通の先頭の後に`details`を続けたfingerprintの入力を作る。 */
const digestRequest = (
  {
    groupId,
    actorSubject,
    operationId,
  }: Pick<
    ExpenseRegistrationOperation,
    'groupId' | 'actorSubject' | 'operationId'
  >,
  details: readonly Uint8Array[],
): ExpenseOperationDigestRequest => {
  if (groupId.length === 0) return rejectInput();
  const operationFields = [field(2, actorSubject), field(3, operationId)];
  return Object.freeze({
    groupId,
    locator: Object.freeze({
      purpose: 'expense-operation-locator/v1',
      canonicalInput: concat([
        field(1, 'expense-operation-locator/v1'),
        ...operationFields,
      ]),
    }),
    fingerprint: Object.freeze({
      purpose: 'expense-operation-fingerprint/v1',
      canonicalInput: concat([
        field(1, 'expense-operation-fingerprint/v1'),
        ...operationFields,
        ...details,
      ]),
    }),
  });
};

/**
 * 登録操作から、用途鍵へ渡す入力を作る。値は正規化しない。内容なしはTagごと省き、
 * 内容ありと区別する。byte列の形を変えると保存済みの記録と照合できなくなる。
 * @param operation Use Caseが検査した登録操作。
 * @returns 用途を固定した入力。
 * @throws TypeError 空の値、対になっていないサロゲート、昇順でないか重複する割合。入力値を含めない。
 */
export const expenseOperationDigestRequest = (
  operation: ExpenseRegistrationOperation,
): ExpenseOperationDigestRequest =>
  digestRequest(operation, contentFields(operation.content));

/**
 * 訂正・取消の操作から、用途鍵へ渡す入力を作る。locatorは登録と同じになる。fingerprintは、登録が
 * 発生日（Tag 4）を置く位置に種別（Tag 9）を置くので、登録とは一致しない。理由なしと内容なしは
 * Tagごと省く。byte列の形を変えると保存済みの記録と照合できなくなる。
 * @param operation Use Caseが検査した訂正・取消の操作。
 * @returns 用途を固定した入力。
 * @throws TypeError 空の値、対になっていないサロゲート、昇順でないか重複する割合。入力値を含めない。
 */
export const expenseChangeDigestRequest = (
  operation: ExpenseChangeOperation,
): ExpenseOperationDigestRequest => {
  const { expenseId, change } = operation;
  return digestRequest(operation, [
    field(9, change.kind),
    field(10, expenseId),
    field(11, String(change.expectedVersion)),
    ...(change.reason === null ? [] : [field(12, change.reason)]),
    ...(change.kind === 'Correct' ? contentFields(change.content) : []),
  ]);
};

const verifyDigests = (
  keyed: ExpenseOperationKeyedDigests | null | undefined,
): ExpenseOperationDigests => {
  if (
    keyed?.digestKeyVersion !== EXPENSE_OPERATION_DIGEST_KEY_VERSION ||
    keyed.locator.length !== DIGEST_LENGTH ||
    keyed.fingerprint.length !== DIGEST_LENGTH
  )
    throw new Error('Invalid expense operation digest');
  return Object.freeze({
    locator: importPurposeSeparatedDigest(keyed.locator),
    fingerprint: importPurposeSeparatedDigest(keyed.fingerprint),
    digestKeyVersion: EXPENSE_OPERATION_DIGEST_KEY_VERSION,
  });
};

/**
 * 再送照合用のDigestを、鍵を発行せずに求める。
 * @param keys Group単位の再送照合用鍵のPort。
 * @param operation Use Caseが検査した登録操作。
 * @returns 検査済みのDigest。鍵を一度も発行していないGroupは`null`で、成功記録もない。
 * @throws TypeError 操作の値が不正な場合。
 * @throws Error 鍵の障害、知らない鍵版、長さの不正なDigest。
 */
export const findExpenseOperationDigests = async (
  keys: ExpenseOperationDigestKeyPort,
  operation: ExpenseRegistrationOperation,
): Promise<ExpenseOperationDigests | null> => {
  const keyed = await keys.find(expenseOperationDigestRequest(operation));
  return keyed === null ? null : verifyDigests(keyed);
};

/**
 * 訂正・取消の照合と成功記録の保存に使うDigestを、鍵を発行せずに求める。支出があれば登録のときに
 * 鍵を発行済みなので、発行する操作は設けない。
 * @param keys Group単位の再送照合用鍵のPort。
 * @param operation Use Caseが検査した訂正・取消の操作。
 * @returns 検査済みのDigest。鍵を一度も発行していないGroup（不在のGroupを含む）は`null`で、
 *   成功記録も支出もない。
 * @throws TypeError 操作の値が不正な場合。
 * @throws Error 鍵の障害、知らない鍵版、長さの不正なDigest。
 */
export const findExpenseChangeDigests = async (
  keys: ExpenseOperationDigestKeyPort,
  operation: ExpenseChangeOperation,
): Promise<ExpenseOperationDigests | null> => {
  const keyed = await keys.find(expenseChangeDigestRequest(operation));
  return keyed === null ? null : verifyDigests(keyed);
};

/**
 * 登録の成功記録に保存するDigestを求める。鍵が未発行なら発行する。
 * @param keys Group単位の再送照合用鍵のPort。
 * @param operation Use Caseが検査した登録操作。
 * @returns 検査済みのDigest。
 * @throws TypeError 操作の値が不正な場合。
 * @throws Error 鍵の障害、知らない鍵版、長さの不正なDigest。
 */
export const issueExpenseOperationDigests = async (
  keys: ExpenseOperationDigestKeyPort,
  operation: ExpenseRegistrationOperation,
): Promise<ExpenseOperationDigests> =>
  verifyDigests(
    await keys.findOrIssue(expenseOperationDigestRequest(operation)),
  );
