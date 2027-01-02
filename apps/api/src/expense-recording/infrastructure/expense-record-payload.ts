import type { ExpenseRegistration } from '../application/expense-registration-store.js';
import {
  GroupExpense,
  type GroupExpenseSnapshot,
} from '../domain/group-expense.js';

/** 支出と、支出と一緒に暗号化する登録時刻。 */
export type StoredExpense = Readonly<{
  /** 登録だけの版1、または訂正・取消と精算の出来事の全履歴を持つ版2以上の支出。 */
  expense: GroupExpense;
  /** UTC・ミリ秒のISO 8601。訂正・取消しても変わらない。 */
  registeredAt: string;
}>;

/** AADで認証し、本文には入れない識別子。 */
export type ExpenseRecordReference = Readonly<{
  /** 支出ID。 */
  expenseId: string;
  /** 支出が属するGroup。 */
  groupId: string;
}>;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const invalid = (): never => {
  throw new TypeError('Invalid expense record payload');
};

const requireRegisteredAt = (registeredAt: string): void => {
  const time = new Date(registeredAt);
  if (Number.isNaN(time.getTime()) || time.toISOString() !== registeredAt)
    invalid();
};

/** 1つの版の内容。どのschema版でも使うので、項目と順序を変えない。 */
const contentOf = (snapshot: GroupExpenseSnapshot) => ({
  occurredOn: snapshot.occurredOn.value,
  amount: snapshot.total.amount,
  description: snapshot.description?.value ?? null,
  payerParticipantId: snapshot.payerParticipantId,
  allocations: snapshot.allocations.map((allocation) => ({
    participantId: allocation.participantId,
    joinOrder: allocation.joinOrder,
    percentage: allocation.percentage,
    burden: allocation.burden.amount,
  })),
});

/**
 * 登録事実を、暗号化する本文（schema版1）にする。支出IDとGroupはAADで認証するので含めない。
 * 項目と順序を変えると保存済みの支出を読めなくなるため、変えるときはschema版を上げる。
 * @param registration 訂正のない版1の支出と、UTC・ミリ秒のISO 8601の登録時刻。
 * @returns UTF-8のJSON。平文なので、暗号化せずに保存・出力しない。
 * @throws TypeError 版1でない支出、または形式の違う登録時刻。値を含めない。
 */
export const encodeExpenseRecordPayload = ({
  expense,
  registeredAt,
}: ExpenseRegistration): Uint8Array => {
  // 訂正と精算の履歴はこの形式に入らない。黙って落とさずに拒否する。
  if (expense.version !== 1) return invalid();
  requireRegisteredAt(registeredAt);
  const snapshot = expense.snapshot();
  return encoder.encode(
    JSON.stringify({
      sourceOwnerSubject: snapshot.sourceOwnerSubject,
      registeredAt,
      ...contentOf(snapshot),
    }),
  );
};

/** schema版2と3に共通の項目。順序を変えると、両方の保存済みの支出を読めなくなる。 */
const revisedBodyOf = ({ expense, registeredAt }: StoredExpense) => {
  const snapshot = expense.snapshot();
  return {
    sourceOwnerSubject: snapshot.sourceOwnerSubject,
    registeredAt,
    status: expense.status,
    current: contentOf(snapshot),
    initial: contentOf(expense.initialSnapshot),
    revisions: expense.preSettlementRevisions.map((revision) => ({
      version: revision.version,
      kind: revision.kind,
      at: revision.at,
      actorSubject: revision.actorSubject,
      actorParticipantId: revision.actorParticipantId,
      actorJoinOrder: revision.actorJoinOrder,
      reason: revision.reason,
      content: contentOf(revision.after),
    })),
  };
};

/**
 * 訂正・取消した支出を、暗号化する本文（schema版2）にする。現在の内容、状態、各版の内容は履歴から
 * 求められるが、復号時に食い違いを見つけるために入れる。項目と順序の扱いはschema版1と同じ。
 * @param stored 精算前の訂正・取消だけで版2以上に進んだ支出と、登録時刻。
 * @returns UTF-8のJSON。平文なので、暗号化せずに保存・出力しない。
 * @throws TypeError 変更のない支出、ほかの操作の履歴がある支出、または形式の違う登録時刻。値を含めない。
 */
export const encodeRevisedExpenseRecordPayload = (
  stored: StoredExpense,
): Uint8Array => {
  const { preSettlementRevisions: revisions, version } = stored.expense;
  // 版はどの操作でも1つ進むので、数が合わなければ、この形式に入らない履歴（精算の出来事など）がある。
  if (revisions.length === 0 || version !== revisions.length + 1)
    return invalid();
  requireRegisteredAt(stored.registeredAt);
  return encoder.encode(JSON.stringify(revisedBodyOf(stored)));
};

/**
 * 精算の出来事を1件でも持つ支出を、暗号化する本文（schema版3）にする。schema版2の項目の後に、
 * 版・種別・時刻・精算のIDだけの出来事を足す（ADR `settlement-request-and-approval` §9）。
 * 項目と順序の扱いはschema版1と同じ。
 * @param stored 精算の出来事と、精算前の訂正・取消だけで版2以上に進んだ支出と、登録時刻。
 * @returns UTF-8のJSON。平文なので、暗号化せずに保存・出力しない。
 * @throws TypeError 精算の出来事がない支出、ほかの操作の履歴がある支出、または形式の違う登録時刻。
 *   値を含めない。
 */
export const encodeSettlementExpenseRecordPayload = (
  stored: StoredExpense,
): Uint8Array => {
  const { preSettlementRevisions, settlementEvents, version } = stored.expense;
  // 版の数の扱いはschema版2と同じ。
  if (
    settlementEvents.length === 0 ||
    version !== preSettlementRevisions.length + settlementEvents.length + 1
  )
    return invalid();
  requireRegisteredAt(stored.registeredAt);
  return encoder.encode(
    JSON.stringify({
      ...revisedBodyOf(stored),
      settlementEvents: settlementEvents.map((event) => ({
        version: event.version,
        kind: event.kind,
        at: event.at,
        caseId: event.caseId,
      })),
    }),
  );
};

/** 検査前の内容の形。値の型と条件は、Domainの操作と再符号化の一致で確かめる。 */
type UncheckedContent = Readonly<{
  occurredOn: string;
  amount: number;
  description: string | null;
  payerParticipantId: string;
  allocations: readonly Readonly<{
    participantId: string;
    joinOrder: number;
    percentage: number;
  }>[];
}>;

type UncheckedPayload = UncheckedContent &
  Readonly<{ sourceOwnerSubject: string; registeredAt: string }>;

type UncheckedRevision = Readonly<{
  version: number;
  kind: string;
  at: string;
  actorSubject: string;
  actorParticipantId: string;
  actorJoinOrder: number;
  reason: string | null;
  content: UncheckedContent;
}>;

type UncheckedRevisedPayload = Readonly<{
  sourceOwnerSubject: string;
  registeredAt: string;
  initial: UncheckedContent;
  revisions: readonly UncheckedRevision[];
}>;

type UncheckedSettlementEvent = Readonly<{
  version: number;
  kind: string;
  at: string;
  caseId: string;
}>;

type UncheckedSettlementPayload = UncheckedRevisedPayload &
  Readonly<{ settlementEvents: readonly UncheckedSettlementEvent[] }>;

/** OccurredOnは文字列でない値も文字列として照合するので、Domainへ渡す前に型を確かめる。 */
const requireOccurredOn = ({ occurredOn }: UncheckedContent): string =>
  typeof occurredOn === 'string' ? occurredOn : invalid();

const registerFrom = (
  { expenseId, groupId }: ExpenseRecordReference,
  sourceOwnerSubject: string,
  content: UncheckedContent,
): GroupExpense =>
  GroupExpense.register({
    id: expenseId,
    groupId,
    sourceOwnerSubject,
    occurredOn: requireOccurredOn(content),
    amount: content.amount,
    description: content.description,
    payerParticipantId: content.payerParticipantId,
    participants: content.allocations,
  });

/** 本文を作り直し、元のbyte列と同じ場合だけ返す。 */
const requireSameBytes = <Stored extends StoredExpense>(
  bytes: Uint8Array,
  stored: Stored,
  encode: (stored: Stored) => Uint8Array,
): Stored =>
  Buffer.from(bytes).equals(encode(stored)) ? Object.freeze(stored) : invalid();

/**
 * 復号した本文を登録事実へ戻す。負担額は割合から計算し直し、本文を作り直して元のbyte列と
 * 比べる。項目の過不足・重複・順序の違いと、計算に合わない負担額は、この比較で拒否する。
 * @param bytes AADと認証Tagの検証に成功した本文。
 * @param reference AADで認証した支出IDとGroup。
 * @returns 登録時と同じ支出と登録時刻。
 * @throws Error 本文が保存形式またはDomainの条件に合わない。Domainやparserの例外も投げるので、
 *   呼出し側が値を含まない失敗へ置き換える。
 */
export const decodeExpenseRecordPayload = (
  bytes: Uint8Array,
  reference: ExpenseRecordReference,
): ExpenseRegistration => {
  const payload = JSON.parse(decoder.decode(bytes)) as UncheckedPayload;
  return requireSameBytes(
    bytes,
    {
      expense: registerFrom(reference, payload.sourceOwnerSubject, payload),
      registeredAt: payload.registeredAt,
    },
    encodeExpenseRecordPayload,
  );
};

const replayRevision = (
  expense: GroupExpense,
  revision: UncheckedRevision,
): GroupExpense => {
  const operation = {
    expectedVersion: expense.version,
    actor: {
      subject: revision.actorSubject,
      participantId: revision.actorParticipantId,
      joinOrder: revision.actorJoinOrder,
      // 資格は操作したときに確かめてあり、当時のOwnerは記録しない。登録者には影響しない。
      isCurrentOwner: true,
    },
    at: new Date(revision.at),
    reason: revision.reason,
  };
  if (revision.kind === 'Corrected') {
    const { content } = revision;
    return expense.correctBeforeSettlement({
      ...operation,
      occurredOn: requireOccurredOn(content),
      amount: content.amount,
      description: content.description,
      payerParticipantId: content.payerParticipantId,
      percentages: content.allocations,
    });
  }
  return revision.kind === 'Cancelled'
    ? expense.cancelBeforeSettlement(operation)
    : invalid();
};

const replaySettlementEvent = (
  expense: GroupExpense,
  { kind, at, caseId }: UncheckedSettlementEvent,
): GroupExpense => {
  const operation = { caseId, at: new Date(at) };
  const expectedVersion = expense.version;
  switch (kind) {
    case 'Started':
      return expense.startSettlement({ ...operation, expectedVersion });
    case 'Released':
      return expense.releaseFromSettlement(operation);
    case 'Completed':
      // 申請と同時に終わった場合は、対象になった出来事がない。
      return expense.settlement.status === 'InSettlement'
        ? expense.completeSettlement(operation)
        : expense.settleAtOnce({ ...operation, expectedVersion });
    default:
      return invalid();
  }
};

/**
 * 復号した本文（schema版2）から、登録と各操作をDomainで順に再生して支出を戻す。再生の結果から
 * 本文を作り直して元のbyte列と比べ、保存値との食い違いを1つでも見つければ拒否する。
 * Domainの条件を厳しくすると、保存済みの支出を再生できなくなる。
 * @param bytes AADと認証Tagの検証に成功した本文。
 * @param reference AADで認証した支出IDとGroup。
 * @returns 保存時と同じ支出（登録時の内容、全履歴、状態を含む）と登録時刻。
 * @throws Error `decodeExpenseRecordPayload`と同じ。
 */
export const decodeRevisedExpenseRecordPayload = (
  bytes: Uint8Array,
  reference: ExpenseRecordReference,
): StoredExpense => {
  const payload = JSON.parse(decoder.decode(bytes)) as UncheckedRevisedPayload;
  const expense = payload.revisions.reduce(
    replayRevision,
    registerFrom(reference, payload.sourceOwnerSubject, payload.initial),
  );
  return requireSameBytes(
    bytes,
    { expense, registeredAt: payload.registeredAt },
    encodeRevisedExpenseRecordPayload,
  );
};

/**
 * 復号した本文（schema版3）から、訂正・取消と精算の出来事を版の順に混ぜて再生し、支出を戻す。
 * 版の重複・欠け・並びの違いは、再生の拒否か、byte列の比較で拒否する。検査はschema版2と同じ。
 * @param bytes AADと認証Tagの検証に成功した本文。
 * @param reference AADで認証した支出IDとGroup。
 * @returns 保存時と同じ支出（精算の出来事と状態を含む）と登録時刻。
 * @throws Error `decodeExpenseRecordPayload`と同じ。
 */
export const decodeSettlementExpenseRecordPayload = (
  bytes: Uint8Array,
  reference: ExpenseRecordReference,
): StoredExpense => {
  const payload = JSON.parse(
    decoder.decode(bytes),
  ) as UncheckedSettlementPayload;
  const history = [
    ...payload.revisions.map((revision) => ({
      version: revision.version,
      replay: (expense: GroupExpense) => replayRevision(expense, revision),
    })),
    ...payload.settlementEvents.map((event) => ({
      version: event.version,
      replay: (expense: GroupExpense) => replaySettlementEvent(expense, event),
    })),
  ].sort((a, b) => a.version - b.version);
  const expense = history.reduce(
    (current, { replay }) => replay(current),
    registerFrom(reference, payload.sourceOwnerSubject, payload.initial),
  );
  return requireSameBytes(
    bytes,
    { expense, registeredAt: payload.registeredAt },
    encodeSettlementExpenseRecordPayload,
  );
};
