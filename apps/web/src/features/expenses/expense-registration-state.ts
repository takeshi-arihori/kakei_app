import type { NotSentReason } from '../authentication/session-mutation';
import type { ActiveParticipant } from './graphql/group-expenses-response';
import {
  initialExpenseValues,
  initialPercentages,
  validateExpenseInput,
  type ExpenseContent,
  type ExpenseFieldErrors,
  type ExpenseFormValues,
} from './schemas/expense-input';

/** この画面では登録できないと分かった理由。Formを消して案内に替える。 */
export type ClosedReason = 'not-visible' | 'not-active' | 'actor-changed';

/** この送信を実行せずに止まった理由。前の送信の結果は示さない。 */
export type StopReason =
  NotSentReason | ClosedReason | 'rejected' | 'signed-out';

/** 登録しなかったと確定した理由。 */
export type ExpenseRefusal =
  'conflict' | 'not-found' | 'operation-mismatch' | 'invalid-input';

/** Form上部の要約に出す案内。`invalid-form`は送る前の検査、`invalid-input`はAPIの検査の誤り。 */
export type ExpenseProblem =
  'none' | 'invalid-form' | 'unknown' | StopReason | ExpenseRefusal;

/** 登録画面の表示状態。操作IDとCSRF Tokenは持たない。 */
export interface ExpenseRegistrationViewState {
  /** `retry`は、結果不明のまま入力を固定し、同じ操作としてだけ送れる状態。 */
  readonly phase:
    'editing' | 'submitting' | 'retry' | 'done' | 'redirecting' | ClosedReason;
  /** 割合の対象のActive参加者。 */
  readonly participants: readonly ActiveParticipant[];
  /** 入力欄の値。 */
  readonly values: ExpenseFormValues;
  /** Asia/Tokyoの今日。発生日の上限に使う。 */
  readonly today: string;
  /** 一度でも送ろうとしたか。それまでは入力の途中を誤りとして示さない。 */
  readonly touched: boolean;
  /** 項目ごとの誤り。 */
  readonly errors: ExpenseFieldErrors;
  /** 要約に出す案内。 */
  readonly problem: ExpenseProblem;
  /** 参加者の取り直し。`idle`以外では新しい登録を送らない。 */
  readonly refresh: 'idle' | 'running' | 'failed';
  /** 進行中の操作で送る内容。最初の送信で固定する。編集中はnull。 */
  readonly request: ExpenseContent | null;
  /** 進行中の操作を一度でも送り、結果が分からないままか。 */
  readonly uncertain: boolean;
}

/** 状態遷移の入力。Controllerが利用者の操作と通信の結果から作る。 */
export type ExpenseRegistrationEvent =
  | Readonly<{
      /** 入力の変更。 */ type: 'changed';
      /** 変わった項目。 */ patch: Partial<ExpenseFormValues>;
    }>
  | Readonly<{
      /** 登録または再試行の押下。 */ type: 'submitted';
      /** 押した時点の今日。 */ today: string;
    }>
  | Readonly<{
      /** 実行されずに止まった。 */ type: 'stopped';
      /** 止まった理由。 */ reason: StopReason;
    }>
  | Readonly<{
      /** 送ったが結果が分からない（`SERVICE_UNAVAILABLE`・通信断）。 */ type: 'result-unknown';
    }>
  | Readonly<{
      /** 確定Error。 */ type: 'refused';
      /** 確定した理由。 */ problem: ExpenseRefusal;
    }>
  | Readonly<{ /** 成功。 */ type: 'registered' }>
  | Readonly<{
      /** 完了の後の「続けて登録する」。 */ type: 'restarted';
      /** 押した時点の今日。 */ today: string;
    }>
  | Readonly<{ /** 参加者の取り直しの開始。 */ type: 'refreshing' }>
  | Readonly<{ /** 参加者を取り直せなかった。 */ type: 'refresh-failed' }>
  | Readonly<{
      /** 参加者を取り直した。 */ type: 'refreshed';
      /** 最新のActive参加者。 */ participants: readonly ActiveParticipant[];
    }>;

/**
 * @param participants Server Componentが取得したActive参加者。
 * @param today Asia/Tokyoの今日。
 * @returns 画面の最初の状態。SSRとHydrationでも同じ値になる。
 */
export const initialRegistrationState = (
  participants: readonly ActiveParticipant[],
  today: string,
): ExpenseRegistrationViewState => ({
  phase: 'editing',
  participants,
  values: initialExpenseValues(participants, today),
  today,
  touched: false,
  errors: {},
  problem: 'none',
  refresh: 'idle',
  request: null,
  uncertain: false,
});

/**
 * @param state 現在の状態。
 * @returns 登録できたか分からず、画面を離れると確かめられなくなる間はtrue。
 */
export const isUnsettled = ({ phase }: ExpenseRegistrationViewState): boolean =>
  phase === 'submitting' || phase === 'retry';

const changed = (
  state: ExpenseRegistrationViewState,
  patch: Partial<ExpenseFormValues>,
): ExpenseRegistrationViewState => {
  const values = { ...state.values, ...patch };
  const checked = validateExpenseInput(values, state.participants, state.today);
  const errors =
    state.touched && checked.status === 'invalid' ? checked.errors : {};
  const kept =
    state.problem === 'invalid-form' && Object.keys(errors).length > 0;
  return { ...state, values, errors, problem: kept ? 'invalid-form' : 'none' };
};

const submitted = (
  state: ExpenseRegistrationViewState,
  today: string,
): ExpenseRegistrationViewState => {
  if (state.request !== null)
    return { ...state, phase: 'submitting', problem: 'none' };
  const checked = validateExpenseInput(state.values, state.participants, today);
  const next = { ...state, today, touched: true };
  return checked.status === 'ok'
    ? {
        ...next,
        phase: 'submitting',
        errors: {},
        problem: 'none',
        request: checked.content,
      }
    : { ...next, errors: checked.errors, problem: 'invalid-form' };
};

/** 進行中の操作を終え、入力を残して編集へ戻す。 */
const editAgain = (
  state: ExpenseRegistrationViewState,
  problem: ExpenseProblem,
): ExpenseRegistrationViewState => ({
  ...state,
  phase: 'editing',
  problem,
  request: null,
  uncertain: false,
});

const stopped = (
  state: ExpenseRegistrationViewState,
  reason: StopReason,
): ExpenseRegistrationViewState => {
  // 今回の送信を実行しなかっただけで、前の送信が成立したかは分からないまま残る。
  if (state.uncertain) return { ...state, phase: 'retry', problem: reason };
  switch (reason) {
    case 'signed-out':
      return { ...state, phase: 'redirecting' };
    case 'not-visible':
    case 'not-active':
    case 'actor-changed':
      return { ...state, phase: reason };
    default:
      return editAgain(state, reason);
  }
};

const refreshed = (
  state: ExpenseRegistrationViewState,
  participants: readonly ActiveParticipant[],
): ExpenseRegistrationViewState => {
  const { payerParticipantId } = state.values;
  const remains = participants.some(
    ({ participantId }) => participantId === payerParticipantId,
  );
  return {
    ...state,
    participants,
    // 取り直しに失敗した後の編集で案内が消えていても、割合を戻したことを必ず知らせる。
    problem: 'conflict',
    refresh: 'idle',
    touched: false,
    errors: {},
    values: {
      ...state.values,
      payerParticipantId: remains ? payerParticipantId : '',
      percentages: initialPercentages(participants),
    },
  };
};

/**
 * 支出の登録の状態遷移（ADR `manual-expense-public-contract` §6、#342 §2・§4・§5）。通信・乱数・時計を持たない純関数。
 * 結果不明の間は編集へ戻す出来事がなく、確定した結果だけが固定を解く。
 * @param state 現在の状態。
 * @param event 起きた出来事。
 * @returns 次の状態。受け付けない出来事では同じ参照を返す。
 */
export const transition = (
  state: ExpenseRegistrationViewState,
  event: ExpenseRegistrationEvent,
): ExpenseRegistrationViewState => {
  const { phase } = state;
  if (event.type === 'restarted')
    return phase === 'done'
      ? initialRegistrationState(state.participants, event.today)
      : state;
  if (phase !== 'editing' && !isUnsettled(state)) return state;
  switch (event.type) {
    case 'changed':
      return phase === 'editing' && state.refresh !== 'running'
        ? changed(state, event.patch)
        : state;
    case 'submitted':
      return phase === 'submitting' || state.refresh !== 'idle'
        ? state
        : submitted(state, event.today);
    case 'stopped':
      return stopped(state, event.reason);
    case 'result-unknown':
      return { ...state, phase: 'retry', problem: 'unknown', uncertain: true };
    case 'refused':
      return editAgain(state, event.problem);
    case 'registered':
      return { ...state, phase: 'done', request: null, uncertain: false };
    case 'refreshing':
      return { ...state, refresh: 'running' };
    case 'refresh-failed':
      return { ...state, refresh: 'failed' };
    case 'refreshed':
      return refreshed(state, event.participants);
  }
};
