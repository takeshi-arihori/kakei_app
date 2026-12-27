import {
  validateRecipientCodeInput,
  type RecipientCodeInputResult,
} from './schemas/recipient-code-input';
import type { NotSentReason } from '../authentication/session-mutation';

/** 送る内容。操作の最初の送信で固定し、結果不明の再試行でも変えない（#331 §9の1）。 */
export interface CodeEntryTarget {
  /** 前後の空白を除いた正規形のコード。 */
  readonly code: string;
  /** 招待するGroup。 */
  readonly groupId: string;
  /** 最初の送信の時点の概要の`version`。 */
  readonly expectedVersion: number;
}

/** 実行されずに確定した送信の結果。理由を区別しない`not-found`は項目へ割り当てない。 */
export type CodeEntryRefusal =
  'conflict' | 'not-found' | 'rejected' | 'invalid-input';

/** dialog上部の要約に出す案内。`invalid-input`だけが入力項目に対応する（#342 §5）。 */
export type CodeEntryProblem =
  'none' | 'unknown' | 'maybe-invited' | CodeEntryRefusal | NotSentReason;

/** コード入力のForm。`code`は秘密なので、dialogを開いている間だけ持つ。 */
export interface CodeEntryForm {
  /** `retry`は、結果不明のまま入力を固定し、同じ操作としてもう一度送れる状態。 */
  readonly phase: 'editing' | 'submitting' | 'retry';
  /** 入力欄の値。 */
  readonly code: string;
  /** 一度でも送ろうとしたか。それまでは入力の途中を誤りとして示さない。 */
  readonly touched: boolean;
  /** 入力項目のError。 */
  readonly fieldError:
    'none' | Exclude<RecipientCodeInputResult['status'], 'ok'>;
  /** 要約に出す案内。 */
  readonly problem: CodeEntryProblem;
  /** 進行中の操作の内容。編集中はnull。 */
  readonly request: CodeEntryTarget | null;
  /** 進行中の操作を一度でも送り、結果が分からないままか。 */
  readonly uncertain: boolean;
  /** 結果が分からないまま終えた操作があるか。閉じた後の案内を決める。 */
  readonly abandoned: boolean;
}

/** dialogの状態。成功後は、照合番号に使う招待のIDだけを持つ。 */
export type CodeEntryDialogState =
  | CodeEntryForm
  | Readonly<{
      /** 招待できた。 */ phase: 'done';
      /** 作成した招待。 */ invitationId: string;
    }>;

/** コード入力の表示状態。操作IDとCSRF Tokenは持たない。 */
export interface CodeEntryViewState {
  /** 開いているdialog。なければnull。 */
  readonly dialog: CodeEntryDialogState | null;
  /** 閉じた後の案内。`maybe-invited`は、結果を確かめずに終えた操作がある。 */
  readonly notice: 'none' | 'maybe-invited' | 'not-invitable';
}

/** 状態遷移の入力。Controllerが利用者の操作と通信の結果から作る。 */
export type CodeEntryEvent =
  | Readonly<{ /** 「招待コードを入力」の押下。 */ type: 'opened' }>
  | Readonly<{
      /** 入力の変更。 */ type: 'changed';
      /** 入力欄の値。 */ code: string;
    }>
  | (Readonly<{
      /** 送信または再試行の押下。 */ type: 'submitted';
    }> &
      Pick<CodeEntryTarget, 'groupId' | 'expectedVersion'>)
  | Readonly<{
      /** 実行されずに止まった（Session確認の障害、`RATE_LIMITED`）。 */ type: 'not-sent';
      /** 止まった理由。 */ reason: NotSentReason;
    }>
  | Readonly<{
      /** 送ったが結果が分からない（`SERVICE_UNAVAILABLE`・通信断）。 */ type: 'result-unknown';
    }>
  | Readonly<{
      /** 確定Error。 */ type: 'refused';
      /** 確定した理由。 */ problem: CodeEntryRefusal;
    }>
  | Readonly<{
      /** 成功。 */ type: 'invited';
      /** 作成した招待。 */ invitationId: string;
    }>
  | Readonly<{ /** Cancel、または成功後に閉じる操作。 */ type: 'dismissed' }>
  | Readonly<{
      /** 画面離脱・ログイン画面への移動・Groupの非表示。コードを消す。 */ type: 'concealed';
    }>
  | Readonly<{
      /** 取り直した概要で、現在OwnerでないかActiveでないと分かった。 */ type: 'not-invitable';
    }>
  | Readonly<{
      /** 別の操作を始めたので、前の案内を消す。 */ type: 'notice-cleared';
    }>;

/** 画面の最初の状態。SSRとHydrationでも同じ値になる。 */
export const initialCodeEntryState: CodeEntryViewState = {
  dialog: null,
  notice: 'none',
};

const emptyForm: CodeEntryForm = {
  phase: 'editing',
  code: '',
  touched: false,
  fieldError: 'none',
  problem: 'none',
  request: null,
  uncertain: false,
  abandoned: false,
};

const fieldErrorOf = (code: string): CodeEntryForm['fieldError'] => {
  const { status } = validateRecipientCodeInput(code);
  return status === 'ok' ? 'none' : status;
};

const changed = (form: CodeEntryForm, code: string): CodeEntryForm => {
  const fieldError = form.touched ? fieldErrorOf(code) : 'none';
  const kept =
    form.problem === 'maybe-invited' ||
    (form.problem === 'invalid-input' && fieldError !== 'none');
  return { ...form, code, fieldError, problem: kept ? form.problem : 'none' };
};

const submitted = (
  form: CodeEntryForm,
  target: Pick<CodeEntryTarget, 'groupId' | 'expectedVersion'>,
): CodeEntryForm => {
  if (form.request !== null)
    return { ...form, phase: 'submitting', problem: 'none' };
  const input = validateRecipientCodeInput(form.code);
  if (input.status !== 'ok')
    return {
      ...form,
      touched: true,
      fieldError: input.status,
      problem: 'invalid-input',
    };
  return {
    ...form,
    phase: 'submitting',
    touched: true,
    fieldError: 'none',
    problem: 'none',
    request: {
      code: input.code,
      groupId: target.groupId,
      expectedVersion: target.expectedVersion,
    },
  };
};

/** 進行中の操作を終え、入力を残して編集へ戻す。 */
const editAgain = (
  form: CodeEntryForm,
  problem: CodeEntryProblem,
): CodeEntryForm => ({
  ...form,
  phase: 'editing',
  problem,
  request: null,
  uncertain: false,
});

const refused = (
  form: CodeEntryForm,
  problem: CodeEntryRefusal,
): CodeEntryForm => {
  // APIは成功再送を先に照合するので、再試行の競合・対象なしは、前の送信も成立していないことを示す。
  // 受付と形式の拒否は今回の送信だけの結果で、前の送信の結果は分からないまま残る。
  if (form.uncertain && (problem === 'rejected' || problem === 'invalid-input'))
    return { ...editAgain(form, 'maybe-invited'), abandoned: true };
  return {
    ...editAgain(form, problem),
    fieldError: problem === 'invalid-input' ? 'malformed' : form.fieldError,
  };
};

const closed = (form: CodeEntryForm): CodeEntryViewState => ({
  dialog: null,
  notice: form.abandoned ? 'maybe-invited' : 'none',
});

/**
 * Ownerのコード入力の状態遷移（#331 §9、#342 §2・§4・§5）。通信・乱数を持たない純関数。
 * @param state 現在の状態。
 * @param event 起きた出来事。
 * @returns 次の状態。受け付けない出来事では同じ参照を返す。
 */
export const transition = (
  state: CodeEntryViewState,
  event: CodeEntryEvent,
): CodeEntryViewState => {
  if (event.type === 'opened')
    return state.dialog === null
      ? { dialog: emptyForm, notice: 'none' }
      : state;
  if (event.type === 'notice-cleared')
    return state.notice === 'none' ? state : { ...state, notice: 'none' };
  const { dialog } = state;
  if (dialog === null) return state;
  if (dialog.phase === 'done')
    return event.type === 'dismissed' || event.type === 'concealed'
      ? initialCodeEntryState
      : state;
  const { phase } = dialog;
  switch (event.type) {
    case 'changed':
      return phase === 'editing'
        ? { ...state, dialog: changed(dialog, event.code) }
        : state;
    case 'submitted':
      return phase === 'submitting'
        ? state
        : { ...state, dialog: submitted(dialog, event) };
    case 'not-sent':
      return {
        ...state,
        dialog: dialog.uncertain
          ? { ...dialog, phase: 'retry', problem: event.reason }
          : editAgain(dialog, event.reason),
      };
    case 'result-unknown':
      return {
        ...state,
        dialog: {
          ...dialog,
          phase: 'retry',
          problem: 'unknown',
          uncertain: true,
        },
      };
    case 'refused':
      return { ...state, dialog: refused(dialog, event.problem) };
    case 'invited':
      return {
        ...state,
        dialog: { phase: 'done', invitationId: event.invitationId },
      };
    case 'dismissed':
      if (phase === 'submitting') return state;
      if (phase === 'editing') return closed(dialog);
      return {
        ...state,
        dialog: { ...editAgain(dialog, 'maybe-invited'), abandoned: true },
      };
    case 'concealed':
      // 送信中は届いたか分からないので、結果不明と同じに扱う。
      return closed({
        ...dialog,
        abandoned: dialog.abandoned || dialog.request !== null,
      });
    case 'not-invitable':
      return phase === 'editing'
        ? { dialog: null, notice: 'not-invitable' }
        : state;
  }
};
