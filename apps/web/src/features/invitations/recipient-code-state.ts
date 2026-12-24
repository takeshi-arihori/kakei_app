import type {
  IssuedRecipientCode,
  RecipientCodeStatus,
  RevokeRecipientCodeStatus,
} from './graphql/recipient-code-response';

/**
 * 招待コードの表示内容。原値を持つのは`shown`だけで、この画面のmemoryの外へ出さない（#246 §9）。
 * - `none`: 本人のRecordがない。
 * - `shown`: この画面で発行し、まだ有効と考えている原値を表示中。
 * - `issued`: `ISSUED`だが原値はない（再表示しない、R1）。再発行と取消を案内する。
 * - `consumed`: Ownerが入力済み。相手は表示しない。
 * - `inactive`: 置換・取消・期限切れで使えない。
 * - `unknown`: 発行の結果も状態も確認できなかった。
 */
export type RecipientCodeDisplay =
  | Readonly<{ /** 本人のRecordがない。 */ kind: 'none' }>
  | Readonly<{
      /** 原値を表示中。 */ kind: 'shown';
      /** 発行応答の原値。URL・Storage・console・例外の報告へ出さない。 */ code: string;
      /** 取消と状態確認の照合に使う。 */ codeId: string;
      /** RFC 3339 UTCの期限。到達で原値を消す。 */ expiresAt: string;
    }>
  | Readonly<{
      /** 原値なしの`ISSUED`。 */ kind: 'issued';
      /** 取消に使う。 */ codeId: string;
      /** RFC 3339 UTCの期限。到達で使えない表示にする。 */ expiresAt: string;
    }>
  | Readonly<{ /** Ownerが入力済み。 */ kind: 'consumed' }>
  | Readonly<{ /** 置換・取消・期限切れ。 */ kind: 'inactive' }>
  | Readonly<{ /** 状態を確認できない。 */ kind: 'unknown' }>;

/** 操作の段階。`idle`以外では発行・取消・状態確認を始めない。`confirming`は発行の結果不明の後の1回だけの状態確認。 */
export type RecipientCodePhase =
  'idle' | 'issuing' | 'confirming' | 'revoking' | 'redirecting';

/**
 * 利用者へ知らせる案内の種類。文言と通知の強さはViewが決める。
 * 段階と同名の4つは進行中、それ以外は直前の操作または状態確認の結果。
 */
export type RecipientCodeNotice =
  | 'none'
  | 'issuing'
  | 'confirming'
  | 'revoking'
  | 'redirecting'
  | 'issued'
  | 'issue-kept'
  | 'issue-hidden'
  | 'issue-not-issued'
  | 'issue-unconfirmed'
  | 'revoked'
  | 'already-inactive'
  | 'revoke-unknown'
  | 'expired'
  | 'stale'
  | 'copied'
  | 'copy-failed'
  | 'session-unavailable'
  | 'rejected'
  | 'rate-limited';

/** 招待コード画面の表示状態。CSRF Tokenは持たない。 */
export interface RecipientCodeViewState {
  /** 表示内容。`shown`だけが原値を持つ。 */
  readonly display: RecipientCodeDisplay;
  /** 操作の段階。 */
  readonly phase: RecipientCodePhase;
  /** 直前の案内。 */
  readonly notice: RecipientCodeNotice;
}

/** 操作の前に止まった失敗。いずれもServerで業務を実行していないので、表示中のコードは有効なまま。 */
export type RecipientCodeRefusal =
  'session-unavailable' | 'rejected' | 'rate-limited';

/** 状態遷移の入力。Controllerが通信・Timer・Browserの出来事から作る。 */
export type RecipientCodeEvent =
  | Readonly<{ /** 発行・再発行の押下。 */ type: 'issue-requested' }>
  | Readonly<{
      /** 発行の成功。 */ type: 'issue-succeeded';
      /** 原値を含む発行結果。 */ issued: IssuedRecipientCode;
    }>
  | Readonly<{
      /** 発行の結果不明（`SERVICE_UNAVAILABLE`・通信断）。自動で再送しない。 */ type: 'issue-unknown';
    }>
  | Readonly<{
      /** 結果不明の後の状態確認の結果。 */ type: 'issue-confirmed';
      /** 最新の状態。Recordがなければnull。 */ status: RecipientCodeStatus | null;
    }>
  | Readonly<{
      /** 結果不明の後の状態確認も失敗した。 */ type: 'issue-unconfirmed';
    }>
  | Readonly<{ /** 取消の押下。 */ type: 'revoke-requested' }>
  | Readonly<{
      /** 取消の結果。 */ type: 'revoke-succeeded';
      /** `REVOKED`または`ALREADY_INACTIVE`。 */ status: RevokeRecipientCodeStatus;
    }>
  | Readonly<{
      /** 取消の結果不明（`unavailable-to-actor`の写像を含む）。同じ`codeId`で再試行できる。 */ type: 'revoke-unknown';
    }>
  | Readonly<{
      /** 実行されなかった発行・取消。 */ type: 'failed';
      /** 止まった理由。 */ reason: RecipientCodeRefusal;
    }>
  | Readonly<{
      /** 未認証。ログイン画面へ移す。 */ type: 'authentication-required';
    }>
  | Readonly<{
      /** focus・visibilitychange・bfcacheからの復帰の状態確認の結果。 */ type: 'refreshed';
      /** 最新の状態。Recordがなければnull。 */ status: RecipientCodeStatus | null;
    }>
  | Readonly<{
      /** 期限のTimerの到達。 */ type: 'expired';
      /** Timerを置いたときのコード。 */ codeId: string;
    }>
  | Readonly<{ /** Clipboardへの書込みの成功。 */ type: 'copied' }>
  | Readonly<{ /** Clipboardへの書込みの失敗。 */ type: 'copy-failed' }>
  | Readonly<{ /** 画面離脱・unmount。原値だけを消す。 */ type: 'concealed' }>;

const issuedFrom = (
  value: Readonly<{ codeId: string; expiresAt: string }>,
): RecipientCodeDisplay => ({
  kind: 'issued',
  codeId: value.codeId,
  expiresAt: value.expiresAt,
});

/**
 * Serverの状態を、原値を持たない表示にする。
 * @param status 最新Recordの状態。Recordがなければnull。
 * @returns `ISSUED`は再表示できない発行済み、`CONSUMED`は入力済み、置換・取消・期限切れは使えない表示。
 */
const fromStatus = (
  status: RecipientCodeStatus | null,
): RecipientCodeDisplay => {
  if (status === null) return { kind: 'none' };
  if (status.state === 'ISSUED') return issuedFrom(status);
  return status.state === 'CONSUMED'
    ? { kind: 'consumed' }
    : { kind: 'inactive' };
};

/**
 * 原値だけを消す。
 * @param display 現在の表示。
 * @returns `shown`なら同じコードの原値なしの`issued`、それ以外はそのまま。
 */
export const concealDisplay = (
  display: RecipientCodeDisplay,
): RecipientCodeDisplay =>
  display.kind === 'shown' ? issuedFrom(display) : display;

const sameDisplay = (
  a: RecipientCodeDisplay,
  b: RecipientCodeDisplay,
): boolean =>
  a.kind === b.kind &&
  (a.kind !== 'issued' ||
    b.kind !== 'issued' ||
    (a.codeId === b.codeId && a.expiresAt === b.expiresAt));

const codeIdOf = (display: RecipientCodeDisplay): string | undefined =>
  display.kind === 'shown' || display.kind === 'issued'
    ? display.codeId
    : undefined;

const settle = (
  display: RecipientCodeDisplay,
  notice: RecipientCodeNotice,
): RecipientCodeViewState => ({ display, phase: 'idle', notice });

/**
 * Serverが返した初期状態から、画面の最初の表示状態を作る。SSRとHydrationでも同じ値になる。
 * @param status Server Componentが取得した状態。Recordがなければnull。
 * @returns 原値を持たない、操作待ちの状態。
 */
export const initialRecipientCodeState = (
  status: RecipientCodeStatus | null,
): RecipientCodeViewState => settle(fromStatus(status), 'none');

/**
 * 招待コード画面の状態遷移（#246 §9、#342 §2）。通信・Timer・Clipboardを持たない純関数。
 * @param state 現在の状態。
 * @param event 起きた出来事。
 * @returns 次の状態。変化がなければ同じ参照を返す。
 */
export const transition = (
  state: RecipientCodeViewState,
  event: RecipientCodeEvent,
): RecipientCodeViewState => {
  const { display, phase } = state;
  switch (event.type) {
    case 'issue-requested':
      return phase === 'idle'
        ? { display, phase: 'issuing', notice: 'issuing' }
        : state;
    case 'issue-succeeded':
      return settle({ kind: 'shown', ...event.issued }, 'issued');
    case 'issue-unknown':
      // 原値は確認の結果で判断する。この画面の`codeId`と同じ`ISSUED`なら表示を保つため、ここでは消さない。
      return { display, phase: 'confirming', notice: 'confirming' };
    case 'issue-confirmed': {
      const { status } = event;
      if (status?.state === 'ISSUED') {
        if (status.codeId === codeIdOf(display))
          return settle(
            display,
            display.kind === 'shown' ? 'issue-kept' : 'issue-not-issued',
          );
        return settle(issuedFrom(status), 'issue-hidden');
      }
      return settle(fromStatus(status), 'issue-not-issued');
    }
    case 'issue-unconfirmed':
      return settle({ kind: 'unknown' }, 'issue-unconfirmed');
    case 'revoke-requested':
      // 取り消す意図が示されたので、送る前に原値を消す。結果不明でも同じ`codeId`で再試行できる。
      return phase === 'idle' &&
        (display.kind === 'shown' || display.kind === 'issued')
        ? {
            display: concealDisplay(display),
            phase: 'revoking',
            notice: 'revoking',
          }
        : state;
    case 'revoke-succeeded':
      return settle(
        { kind: 'inactive' },
        event.status === 'REVOKED' ? 'revoked' : 'already-inactive',
      );
    case 'revoke-unknown':
      // 取消の通信中に期限に達していれば、再試行を案内せず期限切れとして伝える。
      return settle(
        display,
        display.kind === 'issued' ? 'revoke-unknown' : 'expired',
      );
    case 'failed':
      return settle(display, event.reason);
    case 'authentication-required':
      return {
        display: concealDisplay(display),
        phase: 'redirecting',
        notice: 'redirecting',
      };
    case 'refreshed': {
      const next = fromStatus(event.status);
      if (display.kind === 'shown') {
        if (next.kind === 'issued' && next.codeId === display.codeId)
          return state;
        return { display: next, phase, notice: 'stale' };
      }
      return sameDisplay(display, next)
        ? state
        : { display: next, phase, notice: 'none' };
    }
    case 'expired':
      return codeIdOf(display) === event.codeId
        ? { display: { kind: 'inactive' }, phase, notice: 'expired' }
        : state;
    case 'copied':
    case 'copy-failed':
      return display.kind === 'shown'
        ? { display, phase, notice: event.type }
        : state;
    case 'concealed':
      return display.kind === 'shown'
        ? { display: concealDisplay(display), phase, notice: 'none' }
        : state;
  }
};
