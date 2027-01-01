import { ExpenseInvariantViolation } from '../../domain/expense-invariant-violation.js';
import { GroupExpense } from '../../domain/group-expense.js';
import type { ExpenseRegistrationContent } from '../expense-registration-store.js';

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** GraphQL `Int`の上限。Domainの安全な整数の制限より狭い、公開契約の上限。 */
const MAX_GRAPHQL_INT = 2_147_483_647;
/** Asia/Tokyoは夏時間を持たず、常にUTC+9時間。 */
const TOKYO_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 登録と訂正に共通の、検査前の支出の内容。 */
export type ManualExpenseInput = Readonly<{
  /** YYYY-MM-DDの購入暦日。 */
  occurredOn: string;
  /** 円の整数額。 */
  amount: number;
  /** 任意の内容。省略と`null`は内容なし。 */
  description?: string | null;
  /** 実支払者のParticipant参照。 */
  payerParticipantId: string;
  /** 割合。並び順は意味を持たない。 */
  allocations: readonly Readonly<{
    /** 割合の対象のParticipant参照。 */
    participantId: string;
    /** 0〜100の10%刻みの割合。 */
    percentage: number;
  }>[];
}>;

/**
 * @param value 検査する識別子。
 * @returns 小文字canonicalのUUIDv4ならtrue。
 */
export const isUuidV4 = (value: string): boolean => UUID_V4.test(value);

/**
 * @param value 検査する金額または版。
 * @returns 公開契約で扱える1以上の整数ならtrue。
 */
export const isPositiveInt = (value: number): boolean =>
  Number.isInteger(value) && value >= 1 && value <= MAX_GRAPHQL_INT;

/**
 * 入力を複製し、意味を持たない違い（割合の並び順、内容の省略と`null`）だけをそろえる。
 * 値は直さず、検査もしない。
 * @param input 検査前の内容。後から書き換えられても、返した値は変わらない。
 * @returns 再送の照合と保存に使う形の内容。
 */
export const manualExpenseContentOf = (
  input: ManualExpenseInput,
): ExpenseRegistrationContent => ({
  occurredOn: input.occurredOn,
  amount: input.amount,
  description: input.description ?? null,
  payerParticipantId: input.payerParticipantId,
  allocations: input.allocations
    .map(({ participantId, percentage }) => ({ participantId, percentage }))
    .sort((left, right) => (left.participantId < right.participantId ? -1 : 1)),
});

const tokyoDateOf = (instant: Date): string =>
  new Date(instant.getTime() + TOKYO_OFFSET_MS).toISOString().slice(0, 10);

/**
 * 手入力の支出の内容を、入力だけで決まる条件で確かめる。登録と訂正で同じ条件にする。
 * 割合・内容・暦日のRuleはDomainに任せ、ここへ複製しない。
 * @param operation 操作のGroup・操作者・操作IDと、検査する内容。
 * @param now UTCの現在時刻。発生日の上限（Asia/Tokyoの今日）に使う。
 * @returns すべての条件を満たせばtrue。登録時の参加者との照合は含まない。
 * @throws Error 時刻の取得の失敗。入力の違反ではない。
 */
export const isValidManualExpense = (
  operation: Readonly<{
    /** 操作の対象のGroup。 */
    groupId: string;
    /** 認証で確立した操作者。 */
    actorSubject: string;
    /** Clientが作った操作ID。検査で使う仮の支出IDを兼ねる。 */
    operationId: string;
    /** 検査する内容。 */
    content: ExpenseRegistrationContent;
  }>,
  now: () => Date,
): boolean => {
  const { content } = operation;
  if (!isPositiveInt(content.amount)) return false;
  try {
    // 参加順は入力だけでは分からないので、可否に影響しない仮の順と仮のIDで検査だけを行う。
    GroupExpense.register({
      id: operation.operationId,
      groupId: operation.groupId,
      sourceOwnerSubject: operation.actorSubject,
      occurredOn: content.occurredOn,
      amount: content.amount,
      description: content.description,
      payerParticipantId: content.payerParticipantId,
      participants: content.allocations.map((allocation, index) => ({
        ...allocation,
        joinOrder: index + 1,
      })),
    });
  } catch (error) {
    if (error instanceof ExpenseInvariantViolation) return false;
    throw error;
  }
  // どちらも検査済みのYYYY-MM-DDなので、文字列の順が暦日の順になる。
  return content.occurredOn <= tokyoDateOf(now());
};
