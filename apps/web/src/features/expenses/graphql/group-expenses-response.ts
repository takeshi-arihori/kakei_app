import {
  isRecord,
  isUtcTimestamp,
  isUuidV4,
} from '../../../shared/graphql/business-graphql-response';
import type {
  ExpenseGroupQuery,
  GroupExpensesQuery,
  GroupLifecycle,
} from '../../../shared/graphql/generated';

/** 支出一覧の1ページの検査済みの値。 */
export type GroupExpenseList = GroupExpensesQuery['groupExpenses'];
/** 支出1件。参加者は、支出に保存された登録時の値。 */
export type GroupExpenseItem = GroupExpenseList['items'][number];
/** 登録時の参加者。現在の在籍は表さない。 */
export type ExpenseParticipant = GroupExpenseItem['payer'];
/** 支出の画面が使う、Groupの状態と現在の参加者。 */
export type ExpenseGroup = ExpenseGroupQuery['group'];
type ExpenseAllocation = GroupExpenseItem['allocations'][number];
/** 現在の参加者1人。 */
export type ActiveParticipant = ExpenseGroup['activeParticipants'][number];

const maxPageSize = 20;
const maxParticipants = 4;
const maxInt = 2_147_483_647;
// 生成型のunionを網羅するRecordにし、Schemaの値の追加・削除をtypecheckで検出する。
const lifecycles: Readonly<Record<GroupLifecycle, true>> = {
  ACTIVE: true,
  CLOSING: true,
  CANCELING: true,
  ARCHIVED: true,
};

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

const parseItem = (value: unknown): GroupExpenseItem | undefined => {
  if (!isRecord(value)) return undefined;
  const { expenseId, occurredOn, registeredAt, amount, description } = value;
  const payer = parseParticipant(value.payer);
  const allocations = parseAll(
    value.allocations,
    1,
    maxParticipants,
    parseAllocation,
  );
  if (
    !isUuidV4(expenseId) ||
    !isCalendarDate(occurredOn) ||
    !isUtcTimestamp(registeredAt) ||
    !isInteger(amount, 0, maxInt) ||
    !(
      description === null ||
      (typeof description === 'string' && description !== '')
    ) ||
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
    ? {
        expenseId,
        occurredOn,
        registeredAt,
        amount,
        description,
        payer,
        allocations,
      }
    : undefined;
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
