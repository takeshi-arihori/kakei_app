import {
  isRecord,
  isUtcTimestamp,
  isUuidV4,
} from '../../../shared/graphql/business-graphql-response';
import type {
  ExpenseGroupQuery,
  ExpenseRevisionKind,
  ExpenseStatus,
  GroupExpenseQuery,
  GroupExpensesQuery,
  GroupLifecycle,
} from '../../../shared/graphql/generated';

/** 支出一覧の1ページの検査済みの値。 */
export type GroupExpenseList = GroupExpensesQuery['groupExpenses'];
/** 支出1件。参加者は、支出に保存された登録時の値。 */
export type GroupExpenseItem = GroupExpenseList['items'][number];
/** 支出1件の現在の内容と版、訂正・取消ができるか、変更の履歴の検査済みの値。 */
export type GroupExpenseDetail = GroupExpenseQuery['groupExpense'];
/** 履歴の1版。`actor`は操作した時点の参加者で、登録ではnull（登録者は公開しない）。 */
export type ExpenseRevision = GroupExpenseDetail['revisions'][number];
/** 現在の支出と履歴の各版に共通の、支出の内容。 */
export type ExpenseContent = Pick<
  GroupExpenseItem,
  'occurredOn' | 'amount' | 'description' | 'payer' | 'allocations'
>;
/** 登録時の参加者。現在の在籍は表さない。 */
export type ExpenseParticipant = GroupExpenseItem['payer'];
/** 支出の画面が使う、Groupの状態と現在の参加者。 */
export type ExpenseGroup = ExpenseGroupQuery['group'];
/** 参加者1人の割合と負担額。 */
export type ExpenseAllocation = GroupExpenseItem['allocations'][number];
/** 支出の詳細と訂正の画面に出す値。 */
export type GroupExpensePageData = Readonly<{
  /** 現在の内容と変更の履歴。 */ detail: GroupExpenseDetail;
  /** 支出を読んだ後に確かめた、Groupの状態と参加者。 */ group: ExpenseGroup;
}>;
/** 現在の参加者1人。 */
export type ActiveParticipant = ExpenseGroup['activeParticipants'][number];

const maxPageSize = 20;
const maxParticipants = 4;
// 登録1版、訂正50版、取消1版（ADR `manual-expense-correction-and-cancellation` §2・§6）。
const maxRevisions = 52;
const maxInt = 2_147_483_647;
// 生成型のunionを網羅するRecordにし、Schemaの値の追加・削除をtypecheckで検出する。
const lifecycles: Readonly<Record<GroupLifecycle, true>> = {
  ACTIVE: true,
  CLOSING: true,
  CANCELING: true,
  ARCHIVED: true,
};

const statuses: Readonly<Record<ExpenseStatus, true>> = {
  REGISTERED: true,
  CANCELLED: true,
};
const revisionKinds: Readonly<Record<ExpenseRevisionKind, true>> = {
  REGISTERED: true,
  CORRECTED: true,
  CANCELLED: true,
};

const isStatus = (value: unknown): value is ExpenseStatus =>
  typeof value === 'string' && Object.hasOwn(statuses, value);
const isRevisionKind = (value: unknown): value is ExpenseRevisionKind =>
  typeof value === 'string' && Object.hasOwn(revisionKinds, value);
/** 「内容」と「理由」に共通の、省略できる文字列。 */
const isOptionalText = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && value !== '');
const isLifecycle = (value: unknown): value is GroupLifecycle =>
  typeof value === 'string' && Object.hasOwn(lifecycles, value);
const isInteger = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= min &&
  value <= max;
/**
 * 暦日なので、時刻の検査を借りるだけで変換はしない。
 * @param value 未検証の値。
 * @returns 実在する`YYYY-MM-DD`ならtrue。
 */
export const isCalendarDate = (value: unknown): value is string =>
  typeof value === 'string' && isUtcTimestamp(`${value}T00:00:00.000Z`);
const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

/** 全件を検査できた、件数の範囲内の配列だけを返す。 */
const parseAll = <T>(
  value: unknown,
  min: number,
  max: number,
  parse: (item: unknown) => T | undefined,
): T[] | undefined => {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    return undefined;
  const parsed: T[] = [];
  for (const item of value) {
    const result = parse(item);
    if (result === undefined) return undefined;
    parsed.push(result);
  }
  return parsed;
};

const parseParticipant = (value: unknown): ExpenseParticipant | undefined => {
  if (!isRecord(value)) return undefined;
  const { participantId, joinOrder } = value;
  return typeof participantId === 'string' &&
    participantId !== '' &&
    isInteger(joinOrder, 1, maxInt)
    ? { participantId, joinOrder }
    : undefined;
};
const distinct = (participants: readonly ExpenseParticipant[]): boolean =>
  new Set(participants.map(({ participantId }) => participantId)).size ===
    participants.length &&
  new Set(participants.map(({ joinOrder }) => joinOrder)).size ===
    participants.length;

const parseAllocation = (value: unknown): ExpenseAllocation | undefined => {
  if (!isRecord(value)) return undefined;
  const { percentage, burden } = value;
  const participant = parseParticipant(value.participant);
  return participant !== undefined &&
    isInteger(percentage, 0, 100) &&
    isInteger(burden, 0, maxInt)
    ? { participant, percentage, burden }
    : undefined;
};

const parseContent = (
  value: Readonly<Record<string, unknown>>,
): ExpenseContent | undefined => {
  const { occurredOn, amount, description } = value;
  const payer = parseParticipant(value.payer);
  const allocations = parseAll(
    value.allocations,
    1,
    maxParticipants,
    parseAllocation,
  );
  if (
    !isCalendarDate(occurredOn) ||
    !isInteger(amount, 0, maxInt) ||
    !isOptionalText(description) ||
    payer === undefined ||
    allocations === undefined
  )
    return undefined;
  // 画面は割合と負担額を計算し直さない。合わない内訳を見せないよう、合計だけを確かめる。
  const consistent =
    distinct(allocations.map(({ participant }) => participant)) &&
    allocations.some(
      ({ participant }) =>
        participant.participantId === payer.participantId &&
        participant.joinOrder === payer.joinOrder,
    ) &&
    sum(allocations.map(({ percentage }) => percentage)) === 100 &&
    sum(allocations.map(({ burden }) => burden)) === amount;
  return consistent
    ? { occurredOn, amount, description, payer, allocations }
    : undefined;
};

const parseItem = (value: unknown): GroupExpenseItem | undefined => {
  if (!isRecord(value)) return undefined;
  const { expenseId, registeredAt, status, isCorrected } = value;
  const content = parseContent(value);
  return content !== undefined &&
    isUuidV4(expenseId) &&
    isUtcTimestamp(registeredAt) &&
    isStatus(status) &&
    typeof isCorrected === 'boolean'
    ? { ...content, expenseId, registeredAt, status, isCorrected }
    : undefined;
};

const parseRevision = (value: unknown): ExpenseRevision | undefined => {
  if (!isRecord(value)) return undefined;
  const { version, kind, at, reason } = value;
  const content = parseContent(value);
  const actor = value.actor === null ? null : parseParticipant(value.actor);
  return content !== undefined &&
    isInteger(version, 1, maxRevisions) &&
    isRevisionKind(kind) &&
    isUtcTimestamp(at) &&
    isOptionalText(reason) &&
    actor !== undefined &&
    // 操作者がないのは登録だけ。登録に付いていれば、公開しない登録者を画面へ出してしまう。
    (kind === 'REGISTERED') === (actor === null) &&
    (kind !== 'REGISTERED' || reason === null)
    ? { ...content, version, kind, at, actor, reason }
    : undefined;
};

/**
 * `groupExpense`の`data`を契約どおりの値へ検査する。
 * @param data GraphQL応答の`data`。未検証。
 * @returns 現在の内容と、版1の登録から欠番なく続く最大52版の履歴。1版でも契約外、または版・状態・訂正の有無・訂正と取消の可否が履歴と合わなければundefined。
 */
export const parseGroupExpense = (
  data: unknown,
): GroupExpenseDetail | undefined => {
  if (!isRecord(data) || !isRecord(data.groupExpense)) return undefined;
  const { version, viewerCanCorrect, viewerCanCancel } = data.groupExpense;
  const expense = parseItem(data.groupExpense.expense);
  const revisions = parseAll(
    data.groupExpense.revisions,
    1,
    maxRevisions,
    parseRevision,
  );
  if (
    expense === undefined ||
    revisions === undefined ||
    typeof viewerCanCorrect !== 'boolean' ||
    typeof viewerCanCancel !== 'boolean'
  )
    return undefined;
  const last = revisions.length - 1;
  const consistent =
    revisions.every(
      ({ version, kind }, index) =>
        version === index + 1 &&
        (kind === 'REGISTERED') === (index === 0) &&
        (kind !== 'CANCELLED' || index === last),
    ) &&
    // 競合の判定に使う版なので、画面に見せる履歴の最後の版と同じであることを確かめる。
    version === revisions[last].version &&
    (expense.status === 'CANCELLED') ===
      (revisions[last].kind === 'CANCELLED') &&
    !(viewerCanCancel && expense.status === 'CANCELLED') &&
    // 訂正の条件は、取消の条件に上限を足したもの（同ADR §6）。
    !(viewerCanCorrect && !viewerCanCancel) &&
    expense.isCorrected === revisions.some(({ kind }) => kind === 'CORRECTED');
  return consistent
    ? {
        expense,
        version: revisions[last].version,
        viewerCanCorrect,
        viewerCanCancel,
        revisions,
      }
    : undefined;
};

/**
 * 求めた支出の`groupExpense`だけを受け入れる。
 * @param data GraphQL応答の`data`。未検証。
 * @param expenseId 送った支出ID。
 * @returns 検査済みの詳細。契約外、または別の支出ならundefined。
 */
export const parseRequestedExpense = (
  data: unknown,
  expenseId: string,
): GroupExpenseDetail | undefined => {
  const detail = parseGroupExpense(data);
  return detail?.expense.expenseId === expenseId ? detail : undefined;
};

/**
 * `groupExpenses`の`data`を契約どおりの値へ検査する。
 * @param data GraphQL応答の`data`。未検証。
 * @returns 最大20件の検査済みの一覧。1件でも契約外、または続きがあるのに0件ならundefined。
 */
export const parseGroupExpenses = (
  data: unknown,
): GroupExpenseList | undefined => {
  if (!isRecord(data) || !isRecord(data.groupExpenses)) return undefined;
  const { hasMore } = data.groupExpenses;
  const items = parseAll(data.groupExpenses.items, 0, maxPageSize, parseItem);
  return items === undefined ||
    typeof hasMore !== 'boolean' ||
    (hasMore && items.length === 0)
    ? undefined
    : { items, hasMore };
};

const parseActiveParticipant = (
  value: unknown,
): ActiveParticipant | undefined => {
  const participant = parseParticipant(value);
  if (participant === undefined || !isRecord(value)) return undefined;
  const { isMe, isOwner } = value;
  return typeof isMe === 'boolean' && typeof isOwner === 'boolean'
    ? { ...participant, isMe, isOwner }
    : undefined;
};

/**
 * 支出の画面が使う`group`の`data`を検査する。
 * @param data GraphQL応答の`data`。未検証。
 * @returns 状態と、自分とオーナーがちょうど1人ずついる参加者。契約外ならundefined。
 */
export const parseExpenseGroup = (data: unknown): ExpenseGroup | undefined => {
  if (!isRecord(data) || !isRecord(data.group)) return undefined;
  const { lifecycle } = data.group;
  const activeParticipants = parseAll(
    data.group.activeParticipants,
    1,
    maxParticipants,
    parseActiveParticipant,
  );
  return isLifecycle(lifecycle) &&
    activeParticipants !== undefined &&
    distinct(activeParticipants) &&
    activeParticipants.filter(({ isMe }) => isMe).length === 1 &&
    activeParticipants.filter(({ isOwner }) => isOwner).length === 1
    ? { lifecycle, activeParticipants }
    : undefined;
};
