import type { NotSentReason } from '../authentication/session-mutation';
import type {
  MyPendingInvitationList,
  PendingInvitationFailure,
  PendingInvitationResult,
} from './graphql/pending-invitation-response';

/** 受諾の対象。確認を開いた時点の値に固定し、一覧を取り直しても変えない（#246 §9）。 */
export interface AcceptTarget {
  /** 参加するGroup。 */
  readonly groupId: string;
  /** 受諾する招待。照合番号の表示にも使う。 */
  readonly invitationId: string;
  /** 確認を開いた時点の一覧の`groupVersion`。 */
  readonly expectedVersion: number;
}

/** 確認dialogの状態。 */
export interface AcceptDialogState {
  /** 受諾の対象。 */
  readonly target: AcceptTarget;
  /** `retry`は、同じ操作としてもう一度送れる状態。 */
  readonly phase: 'confirming' | 'submitting' | 'retry';
  /** 直前の送信が確定しなかった理由。`unknown`は送ったが結果が分からない。 */
  readonly problem: 'none' | 'unknown' | NotSentReason;
  /** この操作を一度でも送り、結果が分からないままか。閉じるときの案内を決める。 */
  readonly uncertain: boolean;
}

/** 確定した受諾の結果。`rejected`は実行されなかった確定Error。 */
export type AcceptOutcome = 'accepted' | 'conflict' | 'not-found' | 'rejected';

/** 一覧を取得できなかった理由。どちらも、表示中の一覧が古い可能性があることを表す。 */
export type RefreshFailure = 'failed' | 'rate-limited';

/** 「届いている招待」の表示状態。操作IDとCSRF Tokenは持たない。 */
export interface PendingInvitationViewState {
  /** 最後に取得できた一覧。一度も取得できていなければnull（0件とは区別する）。 */
  readonly list: MyPendingInvitationList | null;
  /** 開いている確認。なければnull。 */
  readonly dialog: AcceptDialogState | null;
  /** 一覧の取り直し。 */
  readonly refresh: 'idle' | 'running' | RefreshFailure;
  /** ログイン画面への移動中。 */
  readonly redirecting: boolean;
  /** 直前の操作の案内。`maybe-accepted`は、結果を確かめずに受諾を終えた。 */
  readonly notice:
    'none' | AcceptOutcome | 'maybe-accepted' | 'updating' | 'updated';
}

/** 状態遷移の入力。Controllerが利用者の操作と通信の結果から作る。 */
export type PendingInvitationEvent =
  | Readonly<{
      /** 一覧の「参加する」の押下。 */ type: 'accept-opened';
      /** 押した行の招待。 */ invitationId: string;
    }>
  | Readonly<{ /** 確認または再試行の押下。 */ type: 'submitted' }>
  | Readonly<{
      /** 実行されずに止まった。 */ type: 'not-sent';
      /** 止まった理由。 */ reason: NotSentReason;
    }>
  | Readonly<{
      /** 送ったが結果が分からない（`SERVICE_UNAVAILABLE`・通信断）。 */ type: 'result-unknown';
    }>
  | Readonly<{
      /** 結果の確定。 */ type: 'settled';
      /** 確定した結果。 */ outcome: AcceptOutcome;
    }>
  | Readonly<{ /** 確認を閉じる操作（Cancel）。 */ type: 'dismissed' }>
  | Readonly<{ /** 「一覧を更新」の押下。 */ type: 'reload-requested' }>
  | Readonly<{ /** 一覧の取り直しの開始。 */ type: 'refresh-started' }>
  | Readonly<{
      /** 取り直しの成功。 */ type: 'refreshed';
      /** 新しい一覧。 */ list: MyPendingInvitationList;
    }>
  | Readonly<{
      /** 取り直しの失敗。 */ type: 'refresh-failed';
      /** 失敗の理由。 */ reason: RefreshFailure;
    }>
  | Readonly<{
      /** 未認証。ログイン画面へ移す。 */ type: 'authentication-required';
    }>;

/**
 * 一覧の取得の失敗を、案内の種類へ分ける。
 * @param status 失敗の分類。未認証は、Server ComponentとControllerが先に`/login`へ移す。
 * @returns 待てば戻る上限超過か、それ以外か。
 */
export const refreshFailure = (
  status: PendingInvitationFailure,
): RefreshFailure => (status === 'rate-limited' ? 'rate-limited' : 'failed');

/**
 * Serverの取得結果から、画面の最初の表示状態を作る。SSRとHydrationでも同じ値になる。
 * @param initial Server Componentの取得結果。
 * @returns 操作も案内もない状態。
 */
export const initialPendingInvitationState = (
  initial: PendingInvitationResult<MyPendingInvitationList>,
): PendingInvitationViewState => ({
  list: initial.status === 'ok' ? initial.value : null,
  dialog: null,
  refresh: initial.status === 'ok' ? 'idle' : refreshFailure(initial.status),
  redirecting: false,
  notice: 'none',
});

/**
 * 届いている招待と受諾の状態遷移（#246 §9、#342 §2）。通信・乱数を持たない純関数。
 * @param state 現在の状態。
 * @param event 起きた出来事。
 * @returns 次の状態。受け付けない出来事では同じ参照を返す。
 */
export const transition = (
  state: PendingInvitationViewState,
  event: PendingInvitationEvent,
): PendingInvitationViewState => {
  const { list, dialog } = state;
  switch (event.type) {
    case 'accept-opened': {
      const invitation = list?.items.find(
        (item) => item.invitationId === event.invitationId,
      );
      // 取り直しの間は、古い版で新しい受諾を始めない。
      if (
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
            groupId: invitation.groupId,
            invitationId: invitation.invitationId,
            expectedVersion: invitation.groupVersion,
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
        // 参加したGroupの招待は、取り直しに失敗しても残さない。
        list:
          event.outcome === 'accepted' && list !== null
            ? {
                ...list,
                items: list.items.filter(
                  (item) => item.groupId !== dialog?.target.groupId,
                ),
              }
            : list,
        dialog: null,
        // 拒否は今回の送信が実行されなかったことだけを示す。前の送信の結果は分からないまま残る。
        notice:
          event.outcome === 'rejected' && dialog?.uncertain
            ? 'maybe-accepted'
            : event.outcome,
      };
    case 'dismissed':
      return dialog === null || dialog.phase === 'submitting'
        ? state
        : {
            ...state,
            dialog: null,
            notice: dialog.uncertain ? 'maybe-accepted' : 'none',
          };
    case 'reload-requested':
      return { ...state, notice: 'updating' };
    case 'refresh-started':
      return { ...state, refresh: 'running' };
    case 'refreshed':
      return {
        ...state,
        list: event.list,
        refresh: 'idle',
        notice: state.notice === 'updating' ? 'updated' : state.notice,
      };
    case 'refresh-failed':
      return {
        ...state,
        refresh: event.reason,
        notice: state.notice === 'updating' ? 'none' : state.notice,
      };
    case 'authentication-required':
      return {
        ...state,
        dialog: null,
        refresh: 'idle',
        redirecting: true,
        notice: 'none',
      };
  }
};
