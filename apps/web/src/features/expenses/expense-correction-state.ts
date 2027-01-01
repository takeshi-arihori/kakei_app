import type { NotSentReason } from '../authentication/session-mutation';
import type {
  ActiveParticipant,
  ExpenseContent,
  GroupExpensePageData,
} from './graphql/group-expenses-response';
import {
  correctionValues,
  validateCorrection,
  type CorrectionFieldErrors,
  type CorrectionFormValues,
} from './schemas/correction-input';
import type { ExpenseContent as ExpenseInputContent } from './schemas/expense-input';

/** この送信を実行せずに止まった理由。前の送信の結果は示さない。 */
export type CorrectionStopReason = NotSentReason | 'rejected';

/** 画面の支出が古い可能性があり、読み直す理由。`maybe-corrected`は、結果を確かめずに操作をやめた。 */
export type CorrectionOutdatedReason =
  'conflict' | 'not-found' | 'maybe-corrected';

/** この画面では訂正できないと分かった状態。Formを消して案内に替える。 */
export type CorrectionClosedPhase = 'not-correctable' | 'not-visible';

/** 要約に出す案内。`invalid-form`は送る前の検査、`invalid-input`はAPIの検査の誤り。 */
export type CorrectionProblem =
  | 'none'
  | 'invalid-form'
  | 'unchanged'
  | 'invalid-input'
  | 'unknown'
  | CorrectionStopReason
  | CorrectionOutdatedReason;

/** 送る訂正。対象と操作IDはControllerが足す。 */
export type CorrectionRequest = ExpenseInputContent &
  Readonly<{
    /** 画面が読んだ版。 */ expectedVersion: number;
    /** 理由。なしなら`null`。 */ reason: string | null;
  }>;

/** 訂正画面の表示状態。操作IDとCSRF Tokenは持たない。 */
export interface ExpenseCorrectionViewState {
  /** `retry`は、結果不明のまま入力を固定し、同じ操作としてだけ送れる状態。 */
  readonly phase:
    | 'editing'
    | 'submitting'
    | 'retry'
    | 'done'
    | 'redirecting'
    | CorrectionClosedPhase;
  /** 画面が読んだ支出の内容。割合の対象と、変更の有無の基準。 */
  readonly expense: ExpenseContent;
  /** 画面が読んだ版。 */
  readonly version: number;
  /** 参加者を見分けるための、現在のActive参加者。 */
  readonly active: readonly ActiveParticipant[];
  /** 入力欄の値。 */
  readonly values: CorrectionFormValues;
  /** Asia/Tokyoの今日。発生日の上限に使う。 */
  readonly today: string;
  /** 一度でも送ろうとしたか。それまでは入力の途中を誤りとして示さない。 */
  readonly touched: boolean;
  /** 項目ごとの誤り。 */
  readonly errors: CorrectionFieldErrors;
  /** 要約に出す案内。 */
  readonly problem: CorrectionProblem;
  /** 最新の読み直し。`idle`以外では、入力も送信も受け付けない。 */
  readonly refresh: 'idle' | 'running' | 'failed';
  /** 最新に入れ替える前に送った内容。入力し直すための控えで、送らない。 */
  readonly previous: ExpenseInputContent | null;
  /** 進行中の操作で送る内容。最初の送信で固定する。編集中はnull。 */
  readonly request: CorrectionRequest | null;
  /** 進行中の操作を一度でも送り、結果が分からないままか。 */
  readonly uncertain: boolean;
}

/** 状態遷移の入力。Controllerが利用者の操作と通信の結果から作る。 */
export type ExpenseCorrectionEvent =
  | Readonly<{
      /** 入力の変更。 */ type: 'changed';
      /** 変わった項目。 */ patch: Partial<CorrectionFormValues>;
    }>
  | Readonly<{
      /** 訂正または再試行の押下。 */ type: 'submitted';
      /** 押した時点の今日。 */ today: string;
    }>
  | Readonly<{
      /** 実行されずに止まった。 */ type: 'stopped';
      /** 止まった理由。 */ reason: CorrectionStopReason;
    }>
  | Readonly<{
      /** 送ったが結果が分からない（`SERVICE_UNAVAILABLE`・通信断）。 */ type: 'result-unknown';
    }>
  | Readonly<{ /** APIが入力を拒んだ。 */ type: 'invalid-input' }>
  | Readonly<{
      /** 操作を終え、最新の読み直しを始めた。 */ type: 'outdated';
      /** 読み直す理由。 */ reason: CorrectionOutdatedReason;
    }>
  | Readonly<{ /** 読み直しのやり直しの開始。 */ type: 'refreshing' }>
  | Readonly<{ /** 読み直せなかった。 */ type: 'refresh-failed' }>
  | Readonly<{
      /** 読み直した。 */ type: 'refreshed';
      /** 最新の支出と参加者。 */ data: GroupExpensePageData;
    }>
  | Readonly<{
      /** 読み直したら、見られなくなっていた。 */ type: 'not-visible';
    }>
  | Readonly<{ /** 成功。 */ type: 'corrected' }>
  | Readonly<{
      /** 未認証。ログイン画面へ移す。 */ type: 'authentication-required';
    }>;

const readExpense = ({ detail, group }: GroupExpensePageData) => ({
  expense: detail.expense,
  version: detail.version,
  active: group.activeParticipants,
});

/**
 * @param data Server Componentが取得した、訂正できる支出と参加者。
 * @param today Asia/Tokyoの今日。
 * @returns いまの内容を入れた最初の状態。SSRとHydrationでも同じ値になる。
 */
export const initialCorrectionState = (
  data: GroupExpensePageData,
  today: string,
): ExpenseCorrectionViewState => ({
  ...readExpense(data),
  phase: 'editing',
  values: correctionValues(data.detail.expense),
  today,
  touched: false,
  errors: {},
  problem: 'none',
  refresh: 'idle',
  previous: null,
  request: null,
  uncertain: false,
});

const changed = (
  state: ExpenseCorrectionViewState,
  patch: Partial<CorrectionFormValues>,
): ExpenseCorrectionViewState => {
  const values = { ...state.values, ...patch };
  const checked = validateCorrection(values, state.expense, state.today);
  const errors =
    state.touched && checked.status === 'invalid' ? checked.errors : {};
  const kept =
    state.problem === 'invalid-form' && Object.keys(errors).length > 0;
  return { ...state, values, errors, problem: kept ? 'invalid-form' : 'none' };
};

const submitted = (
  state: ExpenseCorrectionViewState,
  today: string,
): ExpenseCorrectionViewState => {
  if (state.request !== null)
    return { ...state, phase: 'submitting', problem: 'none' };
  const checked = validateCorrection(state.values, state.expense, today);
  const next = { ...state, today, touched: true, errors: {} };
  switch (checked.status) {
    case 'invalid':
      return { ...next, errors: checked.errors, problem: 'invalid-form' };
    case 'unchanged':
      return { ...next, problem: 'unchanged' };
    case 'ok':
      return {
        ...next,
        phase: 'submitting',
        problem: 'none',
        request: {
          ...checked.content,
          expectedVersion: state.version,
          reason: checked.reason,
        },
      };
  }
};

/** 進行中の操作を終え、入力を残して編集へ戻す。 */
const editAgain = (
  state: ExpenseCorrectionViewState,
  problem: CorrectionProblem,
): ExpenseCorrectionViewState => ({
  ...state,
  phase: 'editing',
  problem,
  request: null,
  uncertain: false,
});

const refreshed = (
  state: ExpenseCorrectionViewState,
  data: GroupExpensePageData,
): ExpenseCorrectionViewState => ({
  ...state,
  ...readExpense(data),
  phase: data.detail.viewerCanCorrect ? 'editing' : 'not-correctable',
  // 送った内容は`previous`に残る。最新の版へ古い入力を送らないよう、入力欄はすべて最新にする。
  values: correctionValues(data.detail.expense, state.values.reason),
  touched: false,
  errors: {},
  refresh: 'idle',
});

/** 送った操作の結果が届いたときの遷移。 */
const settled = (
  state: ExpenseCorrectionViewState,
  event: ExpenseCorrectionEvent,
): ExpenseCorrectionViewState => {
  switch (event.type) {
    case 'stopped':
      // 今回の送信を実行しなかっただけで、前の送信が成立したかは分からないまま残る。
      return state.uncertain
        ? { ...state, phase: 'retry', problem: event.reason }
        : editAgain(state, event.reason);
    case 'result-unknown':
      return { ...state, phase: 'retry', problem: 'unknown', uncertain: true };
    case 'invalid-input':
      return editAgain(state, 'invalid-input');
    case 'outdated':
      return {
        ...editAgain(state, event.reason),
        refresh: 'running',
        previous: state.request,
      };
    case 'corrected':
      return { ...state, phase: 'done', request: null, uncertain: false };
    default:
      return state;
  }
};

/**
 * 支出の訂正の状態遷移（ADR `manual-expense-correction-and-cancellation` §2・§5・§8、#342 §2）。通信・乱数・時計を持たない純関数。
 * 結果不明の間に編集へ戻れるのは、確定した結果が出たときか、利用者がやめて最新を読み直すときだけである。
 * @param state 現在の状態。
 * @param event 起きた出来事。
 * @returns 次の状態。受け付けない出来事では同じ参照を返す。
 */
export const transition = (
  state: ExpenseCorrectionViewState,
  event: ExpenseCorrectionEvent,
): ExpenseCorrectionViewState => {
  const { phase, refresh } = state;
  if (phase !== 'editing' && phase !== 'submitting' && phase !== 'retry')
    return state;
  if (event.type === 'authentication-required')
    return { ...state, phase: 'redirecting' };
  if (phase === 'submitting') return settled(state, event);
  if (phase === 'retry')
    return event.type === 'submitted'
      ? submitted(state, event.today)
      : event.type === 'outdated'
        ? settled(state, event)
        : state;
  switch (event.type) {
    case 'changed':
      return refresh === 'idle' ? changed(state, event.patch) : state;
    case 'submitted':
      return refresh === 'idle' ? submitted(state, event.today) : state;
    case 'refreshing':
      return refresh === 'failed' ? { ...state, refresh: 'running' } : state;
    case 'refresh-failed':
      return { ...state, refresh: 'failed' };
    case 'refreshed':
      return refreshed(state, event.data);
    case 'not-visible':
      return { ...state, phase: 'not-visible', refresh: 'idle' };
    default:
      return state;
  }
};
