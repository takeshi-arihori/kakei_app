import type { NotSentReason } from '../authentication/session-mutation';
import {
  readOptionalText,
  type OptionalTextError,
} from './schemas/expense-input';

/** 確認dialogの状態。 */
export interface ExpenseCancellationDialogState {
  /** 確認を開いたときに画面が見ていた版。 */
  readonly expectedVersion: number;
  /** 理由の入力欄の値。前後の空白を含みうる。 */
  readonly reason: string;
  /** 送ろうとして見つかった理由の誤り。 */
  readonly reasonError: OptionalTextError | undefined;
  /** `retry`は、同じ操作としてもう一度送れる状態。 */
  readonly phase: 'confirming' | 'submitting' | 'retry';
  /** 直前の送信が確定しなかった理由。`unknown`は送ったが結果が分からない。 */
  readonly problem: 'none' | 'unknown' | NotSentReason;
  /** この操作を一度でも送り、結果が分からないままか。その間は理由を固定する。 */
  readonly uncertain: boolean;
}

/** 確定した取消の結果。`rejected`は実行されなかった確定Error。 */
export type CancellationOutcome =
  'cancelled' | 'conflict' | 'not-found' | 'rejected';

/** 取消の操作の表示状態。操作IDとCSRF Tokenは持たない。 */
export interface ExpenseCancellationViewState {
  /** 開いている確認。なければnull。 */
  readonly dialog: ExpenseCancellationDialogState | null;
  /** ログイン画面への移動中。 */
  readonly redirecting: boolean;
  /** 直前の取消の結果。`maybe-cancelled`は、結果を確かめずに操作を終えた。 */
  readonly notice: 'none' | CancellationOutcome | 'maybe-cancelled';
}

/** 状態遷移の入力。Controllerが利用者の操作と通信の結果から作る。 */
export type ExpenseCancellationEvent =
  | Readonly<{
      /** 「支出を取り消す」の押下。 */ type: 'opened';
      /** 画面が見ている版。 */ expectedVersion: number;
    }>
  | Readonly<{
      /** 理由の入力。 */ type: 'reason-changed';
      /** 入力欄の値。 */ reason: string;
    }>
  | Readonly<{ /** 確定または再試行の押下。 */ type: 'submitted' }>
  | Readonly<{
      /** 送る前に止まった。 */ type: 'not-sent';
      /** 止まった理由。 */ reason: NotSentReason;
    }>
  | Readonly<{
      /** 送ったが結果が分からない（`SERVICE_UNAVAILABLE`・通信断）。 */ type: 'result-unknown';
    }>
  | Readonly<{
      /** 結果の確定。 */ type: 'settled';
      /** 確定した結果。 */ outcome: CancellationOutcome;
    }>
  | Readonly<{ /** 確認を閉じる操作（Cancel）。 */ type: 'dismissed' }>
  | Readonly<{
      /** 未認証。ログイン画面へ移す。 */ type: 'authentication-required';
    }>;

/** 操作も案内もない最初の状態。SSRとHydrationでも同じ値になる。 */
export const initialCancellationState: ExpenseCancellationViewState = {
  dialog: null,
  redirecting: false,
  notice: 'none',
};

/** 確認を開いている間の遷移。 */
const withDialog = (
  state: ExpenseCancellationViewState,
  dialog: ExpenseCancellationDialogState,
  event: ExpenseCancellationEvent,
): ExpenseCancellationViewState => {
  const submitting = dialog.phase === 'submitting';
  switch (event.type) {
    case 'opened':
      return state;
    case 'reason-changed':
      return submitting || dialog.uncertain
        ? state
        : {
            ...state,
            dialog: { ...dialog, reason: event.reason, reasonError: undefined },
          };
    case 'submitted': {
      if (submitting) return state;
      const { error } = readOptionalText(dialog.reason);
      return {
        ...state,
        dialog:
          error === undefined
            ? { ...dialog, phase: 'submitting', problem: 'none' }
            : { ...dialog, reasonError: error },
      };
    }
    case 'not-sent':
      return {
        ...state,
        dialog: { ...dialog, phase: 'retry', problem: event.reason },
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
    case 'settled':
      return {
        ...state,
        dialog: null,
        // 拒否は今回の送信が実行されなかったことだけを示す。前の送信の結果は分からないまま残る。
        notice:
          event.outcome === 'rejected' && dialog.uncertain
            ? 'maybe-cancelled'
            : event.outcome,
      };
    case 'dismissed':
      return submitting
        ? state
        : {
            ...state,
            dialog: null,
            notice: dialog.uncertain ? 'maybe-cancelled' : 'none',
          };
    case 'authentication-required':
      return { ...state, dialog: null, redirecting: true };
  }
};

/**
 * 支出の取消の状態遷移（ADR `manual-expense-correction-and-cancellation` §5・§8、#342 §2）。通信・乱数を持たない純関数。
 * @param state 現在の状態。
 * @param event 起きた出来事。
 * @returns 次の状態。受け付けない出来事では同じ参照を返す。
 */
export const transition = (
  state: ExpenseCancellationViewState,
  event: ExpenseCancellationEvent,
): ExpenseCancellationViewState => {
  if (state.dialog !== null) return withDialog(state, state.dialog, event);
  return event.type === 'opened' && !state.redirecting
    ? {
        ...state,
        notice: 'none',
        dialog: {
          expectedVersion: event.expectedVersion,
          reason: '',
          reasonError: undefined,
          phase: 'confirming',
          problem: 'none',
          uncertain: false,
        },
      }
    : state;
};
