import type { ExpenseRegistration } from '../application/expense-registration-store.js';
import { GroupExpense } from '../domain/group-expense.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const invalid = (): never => {
  throw new TypeError('Invalid expense record payload');
};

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
  // 訂正の履歴はこの形式に入らない。黙って落とさずに拒否する。
  if (expense.version !== 1) return invalid();
  const time = new Date(registeredAt);
  if (Number.isNaN(time.getTime()) || time.toISOString() !== registeredAt)
    return invalid();
  const snapshot = expense.snapshot();
  return encoder.encode(
    JSON.stringify({
      sourceOwnerSubject: snapshot.sourceOwnerSubject,
      registeredAt,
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
    }),
  );
};

/** 検査前の本文の形。値の型と条件は、Domainの生成と再符号化の一致で確かめる。 */
type UncheckedPayload = Readonly<{
  sourceOwnerSubject: string;
  registeredAt: string;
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
  reference: Readonly<{
    /** 支出ID。 */
    expenseId: string;
    /** 支出が属するGroup。 */
    groupId: string;
  }>,
): ExpenseRegistration => {
  const payload = JSON.parse(decoder.decode(bytes)) as UncheckedPayload;
  // OccurredOnは文字列でない値も文字列として照合するので、先に型を確かめる。
  if (typeof payload.occurredOn !== 'string') return invalid();
  const registration: ExpenseRegistration = Object.freeze({
    expense: GroupExpense.register({
      id: reference.expenseId,
      groupId: reference.groupId,
      sourceOwnerSubject: payload.sourceOwnerSubject,
      occurredOn: payload.occurredOn,
      amount: payload.amount,
      description: payload.description,
      payerParticipantId: payload.payerParticipantId,
      participants: payload.allocations,
    }),
    registeredAt: payload.registeredAt,
  });
  if (!Buffer.from(bytes).equals(encodeExpenseRecordPayload(registration)))
    return invalid();
  return registration;
};
