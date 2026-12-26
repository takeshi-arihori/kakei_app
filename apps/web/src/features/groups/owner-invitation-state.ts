import type { GroupOverview } from './graphql/group-overview-response';
import type { NotSentReason } from '../authentication/session-mutation';

/** 取消の対象。確認を開いた時点の値に固定し、概要を取り直しても変えない（#331 §9の1）。 */
export interface CancelTarget {
  /** 対象のGroup。 */
  readonly groupId: string;
  /** 対象の招待。照合番号の表示にも使う。 */
  readonly invitationId: string;
  /** RFC 3339 UTCの期限。確認の表示にだけ使う。 */
  readonly expiresAt: string;
  /** 確認を開いた時点の概要の`version`。 */
  readonly expectedVersion: number;
}

/** 確認dialogの状態。 */
export interface CancelDialogState {
  /** 取消の対象。 */
  readonly target: CancelTarget;
  /** `retry`は、同じ操作としてもう一度送れる状態。 */
  readonly phase: 'confirming' | 'submitting' | 'retry';
  /** 直前の送信が確定しなかった理由。`unknown`は送ったが結果が分からない。 */
  readonly problem: 'none' | 'unknown' | NotSentReason;
  /** この操作を一度でも送り、結果が分からないままか。閉じるときの案内を決める。 */
  readonly uncertain: boolean;
}

/** 確定した取消の結果。`rejected`は実行されなかった確定Error。 */
export type CancelOutcome = 'canceled' | 'conflict' | 'not-found' | 'rejected';

/** Group概要画面の表示状態。操作IDとCSRF Tokenは持たない。 */
export interface OwnerInvitationViewState {
  /** 最後に取得できた概要。見られなくなったらnull。 */
  readonly overview: GroupOverview | null;
  /** 開いている確認。なければnull。 */
  readonly dialog: CancelDialogState | null;
  /** 概要の取り直し。`failed`は、表示中の概要が古い可能性があることを表す。 */
  readonly refresh: 'idle' | 'running' | 'failed';
  /** ログイン画面への移動中。 */
  readonly redirecting: boolean;
  /** 直前の取消の結果。`maybe-canceled`は、結果を確かめずに操作を終えた。 */
  readonly notice: 'none' | CancelOutcome | 'maybe-canceled';
}

/** 状態遷移の入力。Controllerが利用者の操作と通信の結果から作る。 */
export type OwnerInvitationEvent =
  | Readonly<{
      /** 一覧の「招待を取り消す」の押下。 */ type: 'cancel-opened';
      /** 押した行の招待。 */ invitationId: string;
    }>
  | Readonly<{ /** 確認または再試行の押下。 */ type: 'submitted' }>
  | Readonly<{
      /** 送る前に止まった。 */ type: 'not-sent';
      /** 止まった理由。 */ reason: NotSentReason;
    }>
  | Readonly<{
      /** 送ったが結果が分からない（`SERVICE_UNAVAILABLE`・通信断）。 */ type: 'result-unknown';
    }>
  | Readonly<{
      /** 結果の確定。 */ type: 'settled';
      /** 確定した結果。 */ outcome: CancelOutcome;
    }>
  | Readonly<{ /** 確認を閉じる操作（Cancel）。 */ type: 'dismissed' }>
  | Readonly<{
      /** 別の操作を始めたので、前の案内を消す。 */ type: 'notice-cleared';
    }>
  | Readonly<{ /** 概要の取り直しの開始。 */ type: 'refresh-started' }>
  | Readonly<{
      /** 取り直しの成功。 */ type: 'refreshed';
      /** 新しい概要。 */ overview: GroupOverview;
    }>
  | Readonly<{ /** 取り直しの失敗。 */ type: 'refresh-failed' }>
  | Readonly<{
      /** 取り直しが`NOT_FOUND`。このGroupを見られない。 */ type: 'group-gone';
    }>
  | Readonly<{
      /** 未認証。ログイン画面へ移す。 */ type: 'authentication-required';
    }>;

/**
 * Serverが返した概要から、画面の最初の表示状態を作る。SSRとHydrationでも同じ値になる。
 * @param overview Server Componentが取得した概要。
 * @returns 操作も案内もない状態。
 */
export const initialOwnerInvitationState = (
  overview: GroupOverview,
): OwnerInvitationViewState => ({
  overview,
  dialog: null,
  refresh: 'idle',
  redirecting: false,
  notice: 'none',
});

/**
 * Group概要と招待取消の状態遷移（#331 §9、#342 §2）。通信・乱数を持たない純関数。
 * @param state 現在の状態。
 * @param event 起きた出来事。
 * @returns 次の状態。受け付けない出来事では同じ参照を返す。
 */
export const transition = (
  state: OwnerInvitationViewState,
  event: OwnerInvitationEvent,
): OwnerInvitationViewState => {
  const { overview, dialog } = state;
  switch (event.type) {
    case 'cancel-opened': {
      const invitation = overview?.pendingInvitations?.items.find(
        (item) => item.invitationId === event.invitationId,
      );
      // 取り直しの間は、古い版で新しい取消を始めない。
      if (
        overview === null ||
        invitation === undefined ||
        dialog !== null ||
        state.refresh === 'running' ||
        state.redirecting
      )
        return state;
      return {
        ...state,
        dialog: {
          target: {
            groupId: overview.groupId,
            invitationId: invitation.invitationId,
            expiresAt: invitation.expiresAt,
            expectedVersion: overview.version,
          },
          phase: 'confirming',
          problem: 'none',
          uncertain: false,
        },
        notice: 'none',
      };
    }
    case 'submitted':
      return dialog === null || dialog.phase === 'submitting'
        ? state
        : {
            ...state,
            dialog: { ...dialog, phase: 'submitting', problem: 'none' },
            // 送信より前に始めた取り直しの結果は、Controllerが捨てる。
            refresh: state.refresh === 'running' ? 'idle' : state.refresh,
          };
    case 'not-sent':
      return dialog === null
        ? state
        : {
            ...state,
            dialog: { ...dialog, phase: 'retry', problem: event.reason },
          };
    case 'result-unknown':
      return dialog === null
        ? state
        : {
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
          event.outcome === 'rejected' && dialog?.uncertain
            ? 'maybe-canceled'
            : event.outcome,
      };
    case 'dismissed':
      return dialog === null || dialog.phase === 'submitting'
        ? state
        : {
            ...state,
            dialog: null,
            notice: dialog.uncertain ? 'maybe-canceled' : 'none',
          };
    case 'notice-cleared':
      return state.notice === 'none' ? state : { ...state, notice: 'none' };
    case 'refresh-started':
      return { ...state, refresh: 'running' };
    case 'refreshed':
      return { ...state, overview: event.overview, refresh: 'idle' };
    case 'refresh-failed':
      return { ...state, refresh: 'failed' };
    case 'group-gone':
      return {
        overview: null,
        dialog: null,
        refresh: 'idle',
        redirecting: false,
        notice: 'none',
      };
    case 'authentication-required':
      return { ...state, dialog: null, refresh: 'idle', redirecting: true };
  }
};
