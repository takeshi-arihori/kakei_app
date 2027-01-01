import { useEffect, useRef } from 'react';
import { ModalDialog } from '../../../shared/ui/primitives/modal-dialog';
import type {
  ExpenseCancellationDialogState,
  ExpenseCancellationViewState,
} from '../expense-cancellation-state';
import type { GroupExpenseItem } from '../graphql/group-expenses-response';
import { readOptionalText } from '../schemas/expense-input';
import {
  ExpenseDescription,
  formatYen,
  OccurredOn,
  optionalTextErrors,
} from './expense-content';

/** 取消の表示状態と操作。 */
export type ExpenseCancellationProps = Readonly<{
  /** 確認に示す、取り消す支出の見分け。 */
  expense: Pick<GroupExpenseItem, 'description' | 'amount' | 'occurredOn'>;
  /** APIが返した可否。理由は示さない。 */ canCancel: boolean;
  /** 支出の対象に、退出した人がいるか。 */ includesLeftParticipant: boolean;
  /** 操作をControllerへ伝えられるか。ServerのHTMLとHydration中はfalse。 */ ready: boolean;
  /** 詳細を読み直している間。 */ refreshing: boolean;
  /** Controllerの表示状態。 */ state: ExpenseCancellationViewState;
  /** 確認を開く。 */ onOpen: () => void;
  /** 理由の入力欄の値を伝える。 */ onChange: (reason: string) => void;
  /** 確定、または同じ操作の再試行を1回要求する。 */ onSubmit: () => void;
  /** 確認を終える（Cancel）。 */ onDismiss: () => void;
}>;

const messages: Readonly<
  Record<ExpenseCancellationViewState['notice'], string>
> = {
  none: '',
  cancelled: '支出を取り消しました。',
  conflict:
    'この支出は先に変更されていたため、取り消しませんでした。最新の内容と変更の履歴を確かめてください。',
  'not-found':
    'この支出を取り消せませんでした。グループか支出の状態が変わった可能性があります。最新の状態を確かめてください。',
  rejected:
    '取り消しを受け付けられませんでした。ページを再読み込みしてから、もう一度お試しください。',
  'maybe-cancelled':
    '取り消せたか確認できないまま終えました。すでに取り消されている可能性があります。最新の状態と変更の履歴を確かめてください。',
};

/** 送信が確定しなかった理由の案内。一度でも送っていれば「取り消していない」とは言わない。 */
const problemText = ({
  problem,
  uncertain,
}: ExpenseCancellationDialogState): string => {
  if (problem === 'none') return '';
  if (problem === 'unknown')
    return '取り消せたか確認できませんでした。「もう一度試す」で、同じ取り消しを送り直します。';
  const state = uncertain
    ? '取り消せたか確認できていません。'
    : 'まだ取り消していません。';
  return problem === 'rate-limited'
    ? `${state}操作の回数が上限に達しました。60秒ほど待ってから、「もう一度試す」を押してください。`
    : `${state}現在、操作を受け付けられません。時間をおいて、「もう一度試す」を押してください。`;
};

function CancelExpenseDialog(
  props: Pick<
    ExpenseCancellationProps,
    | 'expense'
    | 'includesLeftParticipant'
    | 'onChange'
    | 'onSubmit'
    | 'onDismiss'
  > &
    Readonly<{ dialog: ExpenseCancellationDialogState }>,
) {
  const { expense, dialog } = props;
  const { phase, reason, reasonError, uncertain } = dialog;
  const busy = phase === 'submitting';
  const problem = problemText(dialog);
  const element = useRef<HTMLDialogElement>(null);
  const details = useRef<HTMLDetailsElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // 押したボタンは送信中に無効になりFocusを失うので、段階ごとに置き直す。最初は取り消さない側に置く。
    if (phase === 'confirming') dismiss.current?.focus();
    else if (phase === 'retry') submit.current?.focus();
    else element.current?.focus();
  }, [phase]);
  useEffect(() => {
    // 誤りは送ろうとしたときだけ付く。欄を閉じていても、直す所を開いて示す。
    if (reasonError === undefined || details.current === null) return;
    details.current.open = true;
    input.current?.focus();
  }, [dialog, reasonError]);
  return (
    <ModalDialog
      ref={element}
      labelledBy="cancel-expense-heading"
      describedBy="cancel-expense-note"
      busy={busy}
      onDismiss={props.onDismiss}
    >
      <h2 id="cancel-expense-heading">支出を取り消しますか？</h2>
      <dl>
        <div>
          <dt>内容</dt>
          <dd>
            <ExpenseDescription value={expense.description} />
          </dd>
        </div>
        <div>
          <dt>金額</dt>
          <dd>{formatYen(expense.amount)}</dd>
        </div>
        <div>
          <dt>発生日</dt>
          <dd>
            <OccurredOn value={expense.occurredOn} />
          </dd>
        </div>
      </dl>
      <div id="cancel-expense-note">
        <p>
          取り消すと、元には戻せません。支出は「取消済み」として一覧に残ります。
        </p>
        {props.includesLeftParticipant && (
          <p>
            <strong>
              この支出には、退出した人が含まれています。取り消すと、同じ対象者で登録し直すことはできません。
            </strong>
          </p>
        )}
      </div>
      <details ref={details}>
        {/* 閉じた欄に書いた理由が、気付かれないまま送られないようにする。 */}
        <summary>
          {readOptionalText(reason).text === null
            ? '理由を書く（任意）'
            : '理由（入力済み）'}
        </summary>
        <label htmlFor="cancel-reason">理由（任意）</label>
        <p id="cancel-reason-note" className="field-note">
          50文字まで。グループの参加者に表示されます。
        </p>
        {/* `name`を付けず、Formにも入れない。EnterでURLへ出たり、取り消せない操作を送ったりしない。 */}
        <input
          ref={input}
          id="cancel-reason"
          type="text"
          autoComplete="off"
          aria-invalid={reasonError !== undefined}
          aria-describedby="cancel-reason-note cancel-reason-error"
          readOnly={busy || uncertain}
          value={reason}
          onChange={(event) => props.onChange(event.target.value)}
        />
        <p id="cancel-reason-error" className="field-error">
          {reasonError && optionalTextErrors[reasonError]}
        </p>
      </details>
      {problem === '' ? (
        <p role="status">{busy ? '支出を取り消しています。' : ''}</p>
      ) : (
        <p role="alert">{problem}</p>
      )}
      <button
        ref={submit}
        type="button"
        disabled={busy}
        onClick={props.onSubmit}
      >
        {phase === 'retry' ? 'もう一度試す' : '支出を取り消す'}
      </button>
      <button
        ref={dismiss}
        type="button"
        className="secondary"
        disabled={busy}
        onClick={props.onDismiss}
      >
        {uncertain ? 'やめて最新を確認する' : 'やめる'}
      </button>
    </ModalDialog>
  );
}

/**
 * 支出の取消の操作（ADR `manual-expense-correction-and-cancellation` §3・§5・§8）。通信と操作IDの管理は呼出し元のControllerが行う。
 * 出すかどうかはAPIが返した可否だけで決め、操作できる理由もできない理由も説明しない（登録者を推測させないため）。
 * @param props 可否、表示状態、操作の処理。
 * @returns 操作の結果の通知領域、確認を開くボタン、開いていれば確認dialog。取り消せず案内もなければ、空の通知領域だけ。
 */
export function ExpenseCancellationView(props: ExpenseCancellationProps) {
  const { canCancel, refreshing, state } = props;
  const { dialog, notice } = state;
  const open = dialog !== null;
  const opened = useRef(false);
  const opener = useRef<HTMLButtonElement>(null);
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (open) {
      opened.current = true;
      return;
    }
    if (!opened.current) return;
    opened.current = false;
    // 何も起きなければ押したボタンへ戻す。結果があれば、ボタンが無効になったり消えたりするので案内へ移す。
    if (notice === 'none') opener.current?.focus();
    else result.current?.focus();
  }, [open, notice]);
  return (
    <div className="expense-cancellation" aria-busy={refreshing}>
      <p
        ref={result}
        tabIndex={-1}
        role={notice === 'none' || notice === 'cancelled' ? 'status' : 'alert'}
        aria-live="polite"
        aria-atomic="true"
      >
        {messages[notice]}
      </p>
      {refreshing && <p>最新の状態を読み込んでいます。</p>}
      {canCancel && (
        <button
          ref={opener}
          type="button"
          disabled={!props.ready || refreshing || state.redirecting}
          onClick={props.onOpen}
        >
          支出を取り消す
        </button>
      )}
      {dialog !== null && (
        <CancelExpenseDialog
          expense={props.expense}
          includesLeftParticipant={props.includesLeftParticipant}
          dialog={dialog}
          onChange={props.onChange}
          onSubmit={props.onSubmit}
          onDismiss={props.onDismiss}
        />
      )}
    </div>
  );
}
