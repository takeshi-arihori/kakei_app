import { changedItems, toExpenseInput } from '../expense-difference';
import type {
  ActiveParticipant,
  ExpenseAllocation,
  ExpenseContent,
} from '../graphql/group-expenses-response';
import { findActive } from '../participant-label';
import {
  normalizeAmount,
  readOptionalText,
  validateExpenseInput,
  type ExpenseContent as ExpenseInputContent,
  type ExpenseFieldErrors,
  type ExpenseFormValues,
  type OptionalTextError,
} from './expense-input';

/** 訂正画面の入力欄の値。 */
export type CorrectionFormValues = ExpenseFormValues &
  Readonly<{ /** 理由の入力欄。前後の空白を含みうる。 */ reason: string }>;

/** 項目ごとの誤り。内容の条件は登録と同じ。 */
export type CorrectionFieldErrors = ExpenseFieldErrors &
  Readonly<{ /** 理由の誤り。 */ reason?: OptionalTextError }>;

/** 検査の結果。`unchanged`は、理由のほかに何も変わっていない。 */
export type CorrectionInputResult =
  | Readonly<{
      /** 送れる。 */ status: 'ok';
      /** 変えない項目も含む、訂正後の全項目。 */ content: ExpenseInputContent;
      /** 送る理由。なしなら`null`。 */ reason: string | null;
    }>
  | Readonly<{
      /** 直すまで送らない。 */ status: 'invalid';
      /** 誤りのある項目のすべて。 */ errors: CorrectionFieldErrors;
    }>
  | Readonly<{ /** 変えるまで送らない。 */ status: 'unchanged' }>;

/**
 * @param expense いまの支出の内容。
 * @param reason 理由の入力欄の値。最新を読み直したときは、書いてあった理由を渡す。
 * @returns いまの内容を入れた入力欄の値。
 */
export const correctionValues = (
  expense: ExpenseContent,
  reason = '',
): CorrectionFormValues => ({
  amount: String(expense.amount),
  occurredOn: expense.occurredOn,
  description: expense.description ?? '',
  payerParticipantId: expense.payer.participantId,
  percentages: Object.fromEntries(
    expense.allocations.map(({ participant, percentage }) => [
      participant.participantId,
      String(percentage),
    ]),
  ),
  reason,
});

/**
 * 登録と同じ条件に、理由と「何か変わっていること」を足して検査する（ADR `manual-expense-correction-and-cancellation` §2・§4）。正本はAPIの検査。
 * @param values 入力欄の値。
 * @param expense 画面が読んだ支出の内容。割合の対象と支払った人の候補は、この支出の参加者に限る。
 * @param today Asia/Tokyoの今日。
 * @returns 送れる内容、すべての誤り、または変更なし。
 */
export const validateCorrection = (
  values: CorrectionFormValues,
  expense: ExpenseContent,
  today: string,
): CorrectionInputResult => {
  const checked = validateExpenseInput(
    values,
    expense.allocations.map(({ participant }) => participant),
    today,
  );
  const reason = readOptionalText(values.reason);
  if (checked.status === 'invalid' || reason.error !== undefined)
    return {
      status: 'invalid',
      errors: {
        ...(checked.status === 'invalid' && checked.errors),
        ...(reason.error && { reason: reason.error }),
      },
    };
  return changedItems(toExpenseInput(expense), checked.content).length === 0
    ? { status: 'unchanged' }
    : { status: 'ok', content: checked.content, reason: reason.text };
};

/**
 * 負担額が変わりうる、退出した人。負担額は金額・支払った人・割合だけで決まる（支払った人は端数の割当てに効く）ので、
 * どれかが違えば変わりうるとみなし、変わるかどうかは計算しない。0%の人は必ず0円なので、前後とも0%なら除く。
 * @param values 入力欄の値。入力の途中でもよい。
 * @param expense 画面が読んだ支出の内容。
 * @param active 現在のActive参加者。
 * @returns 退出した人の、いまの割合と負担額。
 */
export const burdensAtRisk = (
  values: CorrectionFormValues,
  expense: ExpenseContent,
  active: readonly ActiveParticipant[],
): ExpenseAllocation[] => {
  const before = correctionValues(expense);
  const after = values.percentages;
  const changed =
    normalizeAmount(values.amount) !== before.amount ||
    values.payerParticipantId !== before.payerParticipantId ||
    expense.allocations.some(
      ({ participant: { participantId } }) =>
        after[participantId] !== before.percentages[participantId],
    );
  return changed
    ? expense.allocations.filter(
        ({ participant, percentage }) =>
          findActive(participant, active) === undefined &&
          (percentage > 0 || Number(after[participant.participantId]) > 0),
      )
    : [];
};
