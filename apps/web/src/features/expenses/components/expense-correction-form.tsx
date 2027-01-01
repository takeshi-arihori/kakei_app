import { useEffect, useRef } from 'react';
import {
  changedItems,
  expenseItemNames,
  toExpenseInput,
} from '../expense-difference';
import type {
  CorrectionProblem,
  CorrectionStopReason,
  ExpenseCorrectionViewState,
} from '../expense-correction-state';
import { participantLabel } from '../participant-label';
import {
  burdensAtRisk,
  type CorrectionFormValues,
} from '../schemas/correction-input';
import type { ExpenseContent as ExpenseInputContent } from '../schemas/expense-input';
import {
  ExpenseDescription,
  formatYen,
  OccurredOn,
  optionalTextErrors,
  RejoinNote,
} from './expense-content';
import { ExpenseField, ExpenseFields } from './expense-fields';

/** 訂正Formの表示状態と操作。 */
export type ExpenseCorrectionFormProps = Readonly<{
  /** この支出の詳細。来た一覧の位置を持つ。 */ detailPath: string;
  /** 来た一覧のページ。 */ listPath: string;
  /** 入力をControllerへ伝えられるか。ServerのHTMLとHydration中はfalse。 */ ready: boolean;
  /** Controllerの表示状態。 */ state: ExpenseCorrectionViewState;
  /** 変わった入力欄の値を伝える。 */ onChange: (
    patch: Partial<CorrectionFormValues>,
  ) => void;
  /** 訂正、または同じ操作の再試行を1回要求する。 */ onSubmit: () => void;
  /** 結果不明のまま操作をやめ、最新を読み直す（Cancel）。 */ onAbandon: () => void;
  /** 失敗した最新の読み直しをもう一度要求する。 */ onReload: () => void;
}>;

const stops: Readonly<Record<CorrectionStopReason, string>> = {
  'rate-limited':
    '操作の回数が上限に達しました。60秒ほど待ってから、もう一度お試しください。',
  'session-unavailable':
    '現在、操作を受け付けられません。時間をおいて、もう一度お試しください。',
  rejected:
    '送信を受け付けられませんでした。時間をおいて、もう一度お試しください。',
};

const messages: Readonly<
  Record<Exclude<CorrectionProblem, CorrectionStopReason>, string>
> = {
  none: '',
  'invalid-form': '入力内容に誤りがあります。各項目の説明を確かめてください。',
  unchanged:
    'どの項目も変わっていないので、訂正していません。直す項目を変えてから、もう一度「訂正する」を押してください。',
  'invalid-input':
    '入力内容を受け付けられませんでした。各項目を確かめて、もう一度お試しください。',
  unknown:
    '訂正できたか確認できませんでした。すでに訂正されている可能性があります。「もう一度試す」で、同じ訂正を送り直します。すでに訂正されていても、二重には適用されません。',
  conflict: 'この支出は先に変更されていたため、訂正しませんでした。',
  'not-found':
    '訂正できませんでした。グループか支出の状態が変わった可能性があります。',
  'maybe-corrected':
    '訂正できたか確認できないまま終えました。すでに訂正されている可能性があります。',
};

/** 要約の案内。結果が分からない操作が残っていれば「訂正していない」とは言わない。入力値は含めない。 */
const problemText = ({
  problem,
  refresh,
  uncertain,
}: ExpenseCorrectionViewState): string => {
  switch (problem) {
    case 'rate-limited':
    case 'session-unavailable':
    case 'rejected':
      return `${uncertain ? '訂正できたか確認できていません。' : 'まだ訂正していません。'}${stops[problem]}`;
    case 'conflict':
    case 'not-found':
    case 'maybe-corrected':
      return `${messages[problem]}${refresh === 'idle' ? '入力欄を、最新の内容に入れ替えました。' : ''}`;
    default:
      return messages[problem];
  }
};

/** 最新に入れ替える前に送った内容。見ながら直せるよう、最新と違う項目だけを読むだけの形で残す。 */
function PreviousInput(
  props: Readonly<{
    state: ExpenseCorrectionViewState;
    previous: ExpenseInputContent;
    detailPath: string;
  }>,
) {
  const { previous, state } = props;
  const { allocations } = state.expense;
  const labelOf = (id: string | number) =>
    allocations
      .filter(({ participant }) => participant.participantId === id)
      .map(({ participant }) => participantLabel(participant, state.active));
  const items = changedItems(toExpenseInput(state.expense), previous);
  const values = {
    amount: formatYen(previous.amount),
    occurredOn: <OccurredOn value={previous.occurredOn} />,
    description: <ExpenseDescription value={previous.description ?? null} />,
    payer: labelOf(previous.payerParticipantId),
    allocations: (
      <ul>
        {previous.allocations.map(({ participantId, percentage }) => (
          <li key={participantId}>
            {`${labelOf(participantId).join('')} ${percentage}%`}
          </li>
        ))}
      </ul>
    ),
  };
  return (
    <section
      className="group-item expense-previous"
      aria-labelledby="previous-heading"
    >
      <h2 id="previous-heading">入力していた内容</h2>
      <p>
        {items.length === 0
          ? '入力していた内容は、最新の内容と同じです。'
          : '最新の内容と違う項目です。必要なら、見ながら入力し直してください。'}
      </p>
      {items.length > 0 && (
        <dl>
          {items.map((item) => (
            <div key={item}>
              <dt>{expenseItemNames[item]}</dt>
              <dd>{values[item]}</dd>
            </div>
          ))}
        </dl>
      )}
      <a className="home-link" href={props.detailPath}>
        支出の詳細で変更の履歴を確かめる
      </a>
    </section>
  );
}

/** 負担額が変わりうる、退出した人の知らせ。本人は支出を見られないので、訂正する前に気付けるようにする。 */
function BurdenRisk(props: Readonly<{ state: ExpenseCorrectionViewState }>) {
  const { values, expense, active } = props.state;
  const affected = burdensAtRisk(values, expense, active);
  return (
    <div id="expense-risk" aria-live="polite">
      {affected.length > 0 && (
        <>
          <p>
            <strong>退出した人の負担額が変わることがあります。</strong>
            本人は、この支出を確認できません。変わった後の負担額は、支出の詳細で確かめられます。
          </p>
          <ul>
            {affected.map(({ participant, burden }) => (
              <li key={participant.participantId}>
                {`${participantLabel(participant, active)}: いまの負担額 ${formatYen(burden)}`}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * 支出の訂正Form（ADR `manual-expense-correction-and-cancellation` §2・§5・§8）。検証・通信・操作IDの管理は呼出し元のControllerが行う。
 * 支払った人と割合の対象は、登録時の参加者だけから選ばせる。
 * @param props 表示状態と操作の処理。
 * @returns 入力のForm、または完了と次の移動先。
 */
export function ExpenseCorrectionForm(props: ExpenseCorrectionFormProps) {
  const { ready, state } = props;
  const { phase, refresh, values, errors } = state;
  const root = useRef<HTMLDivElement>(null);
  /** 押した操作の結果がまだ出ていないか。入力中の表示の更新ではFocusを動かさない。 */
  const acted = useRef(false);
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
        <h2 tabIndex={-1}>支出を訂正しました</h2>
        <div className="page-links">
          <a className="home-link" href={props.detailPath}>
            支出の詳細を見る
          </a>
          <a className="home-link" href={props.listPath}>
            支出の一覧へ戻る
          </a>
        </div>
      </div>
    );
  const participants = state.expense.allocations.map(
    ({ participant }) => participant,
  );
  const problem = problemText(state);
  const summary = problem !== '' && (
    <p role="alert" tabIndex={-1}>
      {problem}
    </p>
  );
  const disabled = !ready || phase !== 'editing' || refresh !== 'idle';
  return (
    <div ref={root} className="expense-form">
      {phase !== 'retry' && summary}
      {refresh === 'failed' && (
        <>
          <p role="alert">
            最新の内容を確認できませんでした。「もう一度確認する」を押してください。
          </p>
          <button type="button" onClick={act(props.onReload)}>
            もう一度確認する
          </button>
        </>
      )}
      {state.previous !== null && refresh === 'idle' && (
        <PreviousInput
          state={state}
          previous={state.previous}
          detailPath={props.detailPath}
        />
      )}
      <form
        noValidate
        autoComplete="off"
        tabIndex={-1}
        aria-label="支出の訂正"
        onSubmit={(event) => {
          event.preventDefault();
          act(props.onSubmit)();
        }}
      >
        <div className="expense-correction-note">
          <p className="field-note">
            支払った人と割合は、登録したときの参加者から選びます。対象の人は変えられません。
          </p>
          <RejoinNote participants={participants} active={state.active} />
        </div>
        <ExpenseFields
          disabled={disabled}
          values={values}
          errors={errors}
          today={state.today}
          participants={participants}
          active={state.active}
          onChange={props.onChange}
        />
        <ExpenseField
          id="expense-reason"
          label="理由（任意）"
          note="50文字まで。変更の履歴に残り、グループの参加者に表示されます。"
          error={errors.reason && optionalTextErrors[errors.reason]}
        >
          <input
            id="expense-reason"
            type="text"
            autoComplete="off"
            aria-invalid={errors.reason !== undefined}
            aria-describedby="expense-reason-note expense-reason-error"
            disabled={disabled}
            value={values.reason}
            onChange={(event) => props.onChange({ reason: event.target.value })}
          />
        </ExpenseField>
        <BurdenRisk state={state} />
        <p role="status">
          {phase === 'submitting'
            ? '訂正しています。'
            : refresh === 'running'
              ? '最新の内容を確認しています。'
              : ready
                ? ''
                : '入力の準備をしています。'}
        </p>
        {/* Focusは再試行のボタンへ移るので、説明が画面の外へ出ないよう、すぐ上に置く。 */}
        {phase === 'retry' && summary}
        <button
          type="submit"
          aria-describedby="expense-risk"
          disabled={!ready || phase === 'submitting' || refresh !== 'idle'}
        >
          {phase === 'retry' ? 'もう一度試す' : '訂正する'}
        </button>
        {phase === 'retry' && (
          <button
            type="button"
            className="secondary"
            onClick={act(props.onAbandon)}
          >
            やめて最新を確認する
          </button>
        )}
      </form>
    </div>
  );
}
