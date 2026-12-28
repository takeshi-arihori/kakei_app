import { useEffect, useRef, type ReactNode } from 'react';
import { expenseListPath } from '../expense-list-path';
import type {
  ExpenseProblem,
  ExpenseRegistrationViewState,
} from '../expense-registration-state';
import { participantLabel } from '../participant-label';
import {
  percentageOptions,
  type ExpenseFieldErrors,
  type ExpenseFormValues,
} from '../schemas/expense-input';

/** 登録Formの表示状態と操作。 */
export type ExpenseRegistrationFormProps = Readonly<{
  /** 登録先のGroup。一覧へのLinkにだけ使う。 */ groupId: string;
  /** 入力をControllerへ伝えられるか。ServerのHTMLとHydration中はfalse。 */ ready: boolean;
  /** Controllerの表示状態。 */ state: ExpenseRegistrationViewState;
  /** 変わった入力欄の値を伝える。 */ onChange: (
    patch: Partial<ExpenseFormValues>,
  ) => void;
  /** 登録、または同じ操作の再試行を1回要求する。 */ onSubmit: () => void;
  /** 失敗した参加者の取り直しをもう一度要求する。 */ onReload: () => void;
  /** 完了の後に、新しい入力を始める。 */ onRestart: () => void;
}>;

const errorTexts = {
  amount: {
    invalid:
      '1〜2,147,483,647の整数で入力してください。カンマや小数点は使えません。',
  },
  occurredOn: {
    invalid: '日付を入力してください。',
    future: '今日までの日付を入力してください。',
  },
  description: {
    'too-long': '50文字以内で入力してください。',
    forbidden:
      '改行や制御文字など、使えない文字が含まれています。入力し直してください。',
  },
  payer: { empty: '支払った人を選んでください。' },
  allocations: {
    incomplete: '全員の割合を選んでください。負担しない人は0%を選びます。',
    total: '合計を100%にしてください。',
  },
} as const;

const refusals: Readonly<
  Partial<Record<ExpenseProblem, string>> & Record<'unknown', string>
> = {
  'invalid-form': '入力内容に誤りがあります。各項目の説明を確かめてください。',
  unknown:
    '登録できたか確認できませんでした。すでに登録されている可能性があります。「もう一度試す」で、同じ支出を送り直します。すでに登録されていても、二重には登録されません。',
  conflict:
    '参加者が変わったため、登録しませんでした。支払った人と割合を確かめて、もう一度「登録する」を押してください。',
  'not-found':
    '登録できませんでした。グループの状態が変わり、今は登録できない可能性があります。支出の一覧へ戻って確かめてください。',
  'operation-mismatch':
    '登録を受け付けられませんでした。支出の一覧で、登録されていないことを確かめてから、もう一度お試しください。',
  'invalid-input':
    '入力内容を受け付けられませんでした。各項目を確かめて、もう一度お試しください。',
};

const waits: Readonly<Partial<Record<ExpenseProblem, string>>> = {
  'rate-limited':
    '操作の回数が上限に達しました。60秒ほど待ってから、もう一度お試しください。',
  'session-unavailable':
    '現在、操作を受け付けられません。時間をおいて、もう一度お試しください。',
  rejected:
    '送信を受け付けられませんでした。時間をおいて、もう一度お試しください。',
  'signed-out':
    'ログインの有効期限が切れています。この画面を開いたまま、別のタブで同じアカウントにログインしてから、「もう一度試す」を押してください。',
  'actor-changed':
    'ログイン中の利用者が変わりました。この画面を開いたまま、別のタブで元のアカウントにログインし直してから、「もう一度試す」を押してください。',
  'not-visible':
    'このグループを確認できません。時間をおいて、「もう一度試す」を押してください。',
};

/** 要約の案内。結果が分からない操作が残っていれば「登録していない」とは言わない。入力値は含めない。 */
const problemText = ({
  problem,
  uncertain,
}: ExpenseRegistrationViewState): string => {
  const wait = waits[problem];
  if (wait === undefined) return refusals[problem] ?? '';
  return `${uncertain ? '登録できたか確認できていません。' : 'まだ登録していません。'}${wait}`;
};

function Field(
  props: Readonly<{
    id: string;
    label: string;
    note?: string;
    error: string | undefined;
    children: ReactNode;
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

function ExpenseFields(
  props: Pick<ExpenseRegistrationFormProps, 'ready' | 'state' | 'onChange'>,
) {
  const { ready, state, onChange } = props;
  const { values, participants } = state;
  const errors: ExpenseFieldErrors = state.errors;
  const { amount, occurredOn, description, payer, allocations } = errors;
  const total = Object.values(values.percentages).reduce(
    (sum, value) => sum + Number(value),
    0,
  );
  // どの入力欄にも`name`を付けず、Formの値としてURLや履歴へ出ないようにする。
  return (
    <fieldset
      className="expense-fields"
      disabled={
        !ready || state.phase !== 'editing' || state.refresh === 'running'
      }
    >
      <Field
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
      </Field>
      <Field
        id="expense-date"
        label="発生日"
        error={occurredOn && errorTexts.occurredOn[occurredOn]}
      >
        <input
          id="expense-date"
          type="date"
          max={state.today}
          aria-required
          aria-invalid={occurredOn !== undefined}
          aria-describedby="expense-date-error"
          value={values.occurredOn}
          onChange={(event) => onChange({ occurredOn: event.target.value })}
        />
      </Field>
      <Field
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
      </Field>
      <Field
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
              {participantLabel(participant, participants)}
            </option>
          ))}
        </select>
      </Field>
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
                {participantLabel(participant, participants)}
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

function RetryLinks(
  props: Pick<ExpenseRegistrationFormProps, 'groupId' | 'state'>,
) {
  const { phase, problem } = props.state;
  if (phase !== 'retry' && problem !== 'operation-mismatch') return null;
  return (
    <div className="page-links">
      {(problem === 'signed-out' || problem === 'actor-changed') && (
        // 別のTabで開き、この画面だけが持つ操作IDを失わせない。
        <a
          className="home-link"
          href="/login"
          target="_blank"
          rel="noopener noreferrer"
        >
          ログイン画面を新しいタブで開く
        </a>
      )}
      <a
        className="home-link"
        href={expenseListPath(props.groupId)}
        target="_blank"
        rel="noopener noreferrer"
      >
        支出の一覧を新しいタブで開く
      </a>
    </div>
  );
}

/**
 * 支出の登録Form（ADR `manual-expense-public-contract` §6）。検証・通信・操作IDの管理は呼出し元のControllerが行う。
 * 結果不明の間は入力を固定して再試行だけを出し、Cancelは出さない。
 * @param props 表示状態と操作の処理。
 * @returns 入力のForm、または完了と次の操作。
 */
export function ExpenseRegistrationForm(props: ExpenseRegistrationFormProps) {
  const { groupId, ready, state } = props;
  const { phase, refresh } = state;
  const root = useRef<HTMLDivElement>(null);
  /** 押した操作の結果がまだ出ていないか。入力中の表示の更新ではFocusを動かさない。 */
  const acted = useRef(false);
  const problem = problemText(state);
  const waiting = phase === 'submitting' || refresh === 'running';
  useEffect(() => {
    if (!acted.current) return;
    // 送信中はボタンが無効になりFocusを失うので、いったんFormへ置き、結果が出たら次に操作する所へ移す。
    const target = waiting
      ? 'form'
      : phase === 'done'
        ? 'h2'
        : phase === 'retry'
          ? 'button[type="submit"]'
          : refresh === 'failed'
            ? 'button[type="button"]'
            : state.problem === 'invalid-form'
              ? '[aria-invalid="true"]'
              : state.problem === 'none'
                ? 'input'
                : '[role="alert"]';
    root.current?.querySelector<HTMLElement>(target)?.focus();
    acted.current = waiting;
  }, [state, phase, refresh, waiting]);
  const act = (operation: () => void) => () => {
    acted.current = true;
    operation();
  };
  if (phase === 'done')
    return (
      <div ref={root} className="expense-form">
        <h2 tabIndex={-1}>支出を登録しました</h2>
        <div className="page-links">
          <a className="home-link" href={expenseListPath(groupId)}>
            支出の一覧を見る
          </a>
        </div>
        <button type="button" onClick={act(props.onRestart)}>
          続けて登録する
        </button>
      </div>
    );
  const summary = (
    <>
      {problem !== '' && (
        <p role="alert" tabIndex={-1}>
          {problem}
        </p>
      )}
      <RetryLinks groupId={groupId} state={state} />
    </>
  );
  return (
    <div ref={root} className="expense-form">
      {phase !== 'retry' && summary}
      {refresh === 'failed' && (
        <>
          <p role="alert">
            最新の参加者を確認できませんでした。「もう一度確認する」を押してください。
          </p>
          <button type="button" onClick={act(props.onReload)}>
            もう一度確認する
          </button>
        </>
      )}
      <form
        noValidate
        autoComplete="off"
        tabIndex={-1}
        aria-label="支出の登録"
        onSubmit={(event) => {
          event.preventDefault();
          act(props.onSubmit)();
        }}
      >
        <ExpenseFields ready={ready} state={state} onChange={props.onChange} />
        <p role="status">
          {phase === 'submitting'
            ? '登録しています。'
            : refresh === 'running'
              ? '最新の参加者を確認しています。'
              : ready
                ? ''
                : '入力の準備をしています。'}
        </p>
        {/* Focusは再試行のボタンへ移るので、説明が画面の外へ出ないよう、すぐ上に置く。 */}
        {phase === 'retry' && summary}
        <button
          type="submit"
          disabled={!ready || phase === 'submitting' || refresh !== 'idle'}
        >
          {phase === 'retry' ? 'もう一度試す' : '登録する'}
        </button>
      </form>
    </div>
  );
}
