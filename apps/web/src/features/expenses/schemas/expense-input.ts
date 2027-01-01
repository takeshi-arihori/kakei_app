import type { RegisterExpenseInput } from '../../../shared/graphql/generated';
import {
  isCalendarDate,
  type ActiveParticipant,
  type ExpenseParticipant,
} from '../graphql/group-expenses-response';

/** 支出の内容の入力欄の値。割合は選択肢の値で、空文字は未選択。 */
export interface ExpenseFormValues {
  /** 金額の入力欄。 */
  readonly amount: string;
  /** 発生日（`YYYY-MM-DD`）。日付が揃うまでBrowserは空文字を返す。 */
  readonly occurredOn: string;
  /** 内容の入力欄。前後の空白を含みうる。 */
  readonly description: string;
  /** 支払った人。未選択は空文字。 */
  readonly payerParticipantId: string;
  /** 参加者ごとの割合。 */
  readonly percentages: Readonly<Record<string, string>>;
}

/** 省略できる文字列の誤り。50文字を超える、または使えない文字を含む。 */
export type OptionalTextError = 'too-long' | 'forbidden';

/** 項目ごとの誤り。誤りのない項目は持たない。 */
export type ExpenseFieldErrors = Readonly<{
  /** 1〜2,147,483,647の整数でない。 */ amount?: 'invalid';
  /** 実在する日付でない、または今日より後。 */ occurredOn?:
    'invalid' | 'future';
  /** 内容の誤り。 */ description?: OptionalTextError;
  /** 参加者から選んでいない。 */ payer?: 'empty';
  /** 選んでいない人がいる、または合計が100%でない。 */ allocations?:
    'incomplete' | 'total';
}>;

/** 送る支出の内容。Groupと操作IDはControllerが足す。 */
export type ExpenseContent = Readonly<
  Omit<RegisterExpenseInput, 'groupId' | 'operationId'>
>;

/** 検査の結果。正しければ、そのまま送れる内容を持つ。 */
export type ExpenseInputResult =
  | Readonly<{
      /** 送れる。 */ status: 'ok';
      /** 送る内容。 */ content: ExpenseContent;
    }>
  | Readonly<{
      /** 直すまで送らない。 */ status: 'invalid';
      /** 誤りのある項目のすべて。 */ errors: ExpenseFieldErrors;
    }>;

const maxAmount = 2_147_483_647;
const maxTextLength = 50;
// APIの`isExpenseText`と同じ集合。制御文字、行・段落区切り、対になっていないサロゲート。
const forbiddenCharacter = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;
const tokyoOffset = 9 * 60 * 60 * 1000;

/** 割合の選択肢。10%刻みで、0%も明示して選ぶ。 */
export const percentageOptions: readonly string[] = Array.from(
  { length: 11 },
  (_, n) => String(n * 10),
);

/**
 * @param instant 現在時刻。
 * @returns Asia/Tokyo（夏時間なし、UTC+9）の暦日の`YYYY-MM-DD`。
 */
export const tokyoDateOf = (instant: Date): string =>
  new Date(instant.getTime() + tokyoOffset).toISOString().slice(0, 10);

/**
 * 割合の初期値。割り切れる1人・2人だけ均等に入れ、3人・4人は全員分を選んでもらう。
 * @param participants 割合の対象のActive参加者。
 * @returns 参加者ごとの選択肢の値。
 */
export const initialPercentages = (
  participants: readonly ActiveParticipant[],
): ExpenseFormValues['percentages'] => {
  const share =
    participants.length <= 2 ? String(100 / participants.length) : '';
  return Object.fromEntries(
    participants.map(({ participantId }) => [participantId, share]),
  );
};

/**
 * @param participants Active参加者。本人をちょうど1人含む。
 * @param today Asia/Tokyoの今日。
 * @returns 発生日は今日、支払った人は本人にした入力。
 */
export const initialExpenseValues = (
  participants: readonly ActiveParticipant[],
  today: string,
): ExpenseFormValues => ({
  amount: '',
  occurredOn: today,
  description: '',
  payerParticipantId:
    participants.find(({ isMe }) => isMe)?.participantId ?? '',
  percentages: initialPercentages(participants),
});

/**
 * 支出の「内容」と、訂正・取消の「理由」に共通の条件で読む（ADR `manual-expense-correction-and-cancellation` §4）。正本はAPIの検査。
 * @param value 入力欄の値。
 * @returns 前後の空白を除いた文字列（空なら`null`）と、その誤り。誤りがあるときは送らない。
 */
export const readOptionalText = (
  value: string,
): Readonly<{
  /** 送る値。なしなら`null`。 */ text: string | null;
  /** 誤り。なければundefined。 */ error: OptionalTextError | undefined;
}> => {
  const text = value.trim();
  const error = forbiddenCharacter.test(text)
    ? 'forbidden'
    : [...text].length > maxTextLength
      ? 'too-long'
      : undefined;
  return { text: text === '' ? null : text, error };
};

/**
 * @param value 金額の入力欄の値。
 * @returns 前後の空白を除き、全角数字を半角にした文字列。数字かどうかは検査しない。
 */
export const normalizeAmount = (value: string): string =>
  value.trim().normalize('NFKC');

const occurredOnError = (
  occurredOn: string,
  today: string,
): ExpenseFieldErrors['occurredOn'] => {
  if (!isCalendarDate(occurredOn)) return 'invalid';
  // どちらも`YYYY-MM-DD`なので、文字列の順が暦日の順になる。
  return occurredOn > today ? 'future' : undefined;
};

/**
 * 入力をAPIと同じ条件（ADR `manual-expense-public-contract` §3・§4）で検査し、送る内容にする。正本はAPIの検査。
 * 金額の全角数字は半角として読み、内容は前後の空白を除いて、空なら`null`（内容なし）にする。
 * @param values 入力欄の値。
 * @param participants 割合の対象の全員。支払った人もこの中から選ぶ。登録では現在のActive参加者、訂正では登録時の参加者。
 * @param today Asia/Tokyoの今日。
 * @returns 送れる内容、またはすべての誤り。
 */
export const validateExpenseInput = (
  values: ExpenseFormValues,
  participants: readonly ExpenseParticipant[],
  today: string,
): ExpenseInputResult => {
  const amountText = normalizeAmount(values.amount);
  const amount = Number(amountText);
  const description = readOptionalText(values.description);
  const selected = participants.map(
    ({ participantId }) => values.percentages[participantId],
  );
  const allocations = participants.map(({ participantId }, index) => ({
    participantId,
    percentage: Number(selected[index]),
  }));
  const total = allocations.reduce((sum, item) => sum + item.percentage, 0);
  const dateError = occurredOnError(values.occurredOn, today);
  const errors: ExpenseFieldErrors = {
    ...(/^[1-9]\d{0,9}$/.test(amountText) && amount <= maxAmount
      ? {}
      : { amount: 'invalid' }),
    ...(dateError && { occurredOn: dateError }),
    ...(description.error && { description: description.error }),
    ...(participants.some(
      ({ participantId }) => participantId === values.payerParticipantId,
    )
      ? {}
      : { payer: 'empty' }),
    ...(selected.every((value) => percentageOptions.includes(value))
      ? total === 100
        ? {}
        : { allocations: 'total' }
      : { allocations: 'incomplete' }),
  };
  return Object.keys(errors).length > 0
    ? { status: 'invalid', errors }
    : {
        status: 'ok',
        content: {
          amount,
          occurredOn: values.occurredOn,
          description: description.text,
          payerParticipantId: values.payerParticipantId,
          allocations,
        },
      };
};
