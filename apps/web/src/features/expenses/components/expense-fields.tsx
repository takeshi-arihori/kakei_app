import type { ReactNode } from 'react';
import type {
  ActiveParticipant,
  ExpenseParticipant,
} from '../graphql/group-expenses-response';
import { participantLabel } from '../participant-label';
import {
  percentageOptions,
  type ExpenseFieldErrors,
  type ExpenseFormValues,
} from '../schemas/expense-input';
import { optionalTextErrors } from './expense-content';

// 支出の登録と訂正のFormが同じにする入力欄。送る操作と結果の案内は、それぞれのFormが持つ。

const errorTexts = {
  amount: {
    invalid:
      '1〜2,147,483,647の整数で入力してください。カンマや小数点は使えません。',
  },
  occurredOn: {
    invalid: '日付を入力してください。',
    future: '今日までの日付を入力してください。',
  },
  description: optionalTextErrors,
  payer: { empty: '支払った人を選んでください。' },
  allocations: {
    incomplete: '全員の割合を選んでください。負担しない人は0%を選びます。',
    total: '合計を100%にしてください。',
  },
} as const;

/**
 * Labelと誤りの案内を付けた、支出の入力欄1つ。
 * @param props `children`の入力欄は、`id`と、`${id}-note`・`${id}-error`への参照を持つ。
 * @returns Label、補足、入力欄、誤りの案内。
 */
export function ExpenseField(
  props: Readonly<{
    /** 入力欄のid。 */ id: string;
    /** 見えるLabel。 */ label: string;
    /** 補足。 */ note?: string;
    /** 誤りの案内。なければundefined。 */ error: string | undefined;
    /** 入力欄。 */ children: ReactNode;
  }>,
) {
  const { id, note } = props;
  return (
    <div className="expense-field">
      <label htmlFor={id}>{props.label}</label>
      {note !== undefined && (
        <p id={`${id}-note`} className="field-note">
          {note}
        </p>
      )}
      {props.children}
      <p id={`${id}-error`} className="field-error">
        {props.error}
      </p>
    </div>
  );
}

/**
 * 金額・発生日・内容・支払った人・割合の入力欄。
 * @param props 入力値、誤り、選べる参加者、変更の通知。
 * @returns まとめて無効にできる入力欄。
 */
export function ExpenseFields(
  props: Readonly<{
    /** 入力を受け付けない間。 */ disabled: boolean;
    /** 入力欄の値。 */ values: ExpenseFormValues;
    /** 項目ごとの誤り。 */ errors: ExpenseFieldErrors;
    /** Asia/Tokyoの今日。発生日の上限に使う。 */ today: string;
    /** 支払った人の候補で、割合の対象の全員。 */
    participants: readonly ExpenseParticipant[];
    /** 参加者を見分けるための、現在のActive参加者。 */
    active: readonly ActiveParticipant[];
    /** 変わった入力欄の値を伝える。 */
    onChange: (patch: Partial<ExpenseFormValues>) => void;
  }>,
) {
  const { values, participants, active, onChange } = props;
  const { amount, occurredOn, description, payer, allocations } = props.errors;
  const total = Object.values(values.percentages).reduce(
    (sum, value) => sum + Number(value),
    0,
  );
  // どの入力欄にも`name`を付けず、Formの値としてURLや履歴へ出ないようにする。
  return (
    <fieldset className="expense-fields" disabled={props.disabled}>
      <ExpenseField
        id="expense-amount"
        label="金額（円）"
        error={amount && errorTexts.amount[amount]}
      >
        <input
          id="expense-amount"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          aria-required
          aria-invalid={amount !== undefined}
          aria-describedby="expense-amount-error"
          value={values.amount}
          onChange={(event) => onChange({ amount: event.target.value })}
        />
      </ExpenseField>
      <ExpenseField
        id="expense-date"
        label="発生日"
        error={occurredOn && errorTexts.occurredOn[occurredOn]}
      >
        <input
          id="expense-date"
          type="date"
          max={props.today}
          aria-required
          aria-invalid={occurredOn !== undefined}
          aria-describedby="expense-date-error"
          value={values.occurredOn}
          onChange={(event) => onChange({ occurredOn: event.target.value })}
        />
      </ExpenseField>
      <ExpenseField
        id="expense-description"
        label="内容（任意）"
        note="50文字まで。グループの参加者に表示されます。"
        error={description && errorTexts.description[description]}
      >
        <input
          id="expense-description"
          type="text"
          autoComplete="off"
          aria-invalid={description !== undefined}
          aria-describedby="expense-description-note expense-description-error"
          value={values.description}
          onChange={(event) => onChange({ description: event.target.value })}
        />
      </ExpenseField>
      <ExpenseField
        id="expense-payer"
        label="支払った人"
        error={payer && errorTexts.payer[payer]}
      >
        <select
          id="expense-payer"
          aria-required
          aria-invalid={payer !== undefined}
          aria-describedby="expense-payer-error"
          value={values.payerParticipantId}
          onChange={(event) =>
            onChange({ payerParticipantId: event.target.value })
          }
        >
          <option value="">選んでください</option>
          {participants.map((participant) => (
            <option
              key={participant.participantId}
              value={participant.participantId}
            >
              {participantLabel(participant, active)}
            </option>
          ))}
        </select>
      </ExpenseField>
      <fieldset>
        <legend>負担する割合</legend>
        <p id="expense-allocations-note" className="field-note">
          合計が100%になるように、全員の割合を選んでください。
        </p>
        {participants.map((participant) => {
          const { participantId } = participant;
          const value = values.percentages[participantId];
          const id = `expense-percentage-${participantId}`;
          return (
            <div key={participantId}>
              <label htmlFor={id}>
                {participantLabel(participant, active)}
              </label>
              <select
                id={id}
                aria-required
                aria-invalid={
                  allocations === 'total' ||
                  (allocations === 'incomplete' && value === '')
                }
                aria-describedby="expense-allocations-note expense-allocations-error"
                value={value}
                onChange={(event) =>
                  onChange({
                    percentages: {
                      ...values.percentages,
                      [participantId]: event.target.value,
                    },
                  })
                }
              >
                <option value="">選んでください</option>
                {percentageOptions.map((option) => (
                  <option key={option} value={option}>
                    {`${option}%`}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
        <p aria-live="polite">{`合計 ${total}%`}</p>
        <p id="expense-allocations-error" className="field-error">
          {allocations && errorTexts.allocations[allocations]}
        </p>
      </fieldset>
    </fieldset>
  );
}
