import Link from 'next/link';
import type { RefObject } from 'react';
import type { AuthenticationViewState } from './authentication-controller';

/**
 * @param state 認証操作の状態。
 * @returns Google公式buttonの表示先を出す段階ならtrue。
 */
export const showsGoogleButton = (state: AuthenticationViewState): boolean =>
  state.phase === 'google' || state.phase === 'waiting';

/** @returns 認証能力が未設定の環境で示す固定案内。操作は置かない。 */
export function AuthenticationUnavailable() {
  return (
    <section className="auth-card" aria-labelledby="auth-heading">
      <h2 id="auth-heading">ログインは現在準備中です</h2>
      <p role="status">時間をおいて、もう一度お試しください。</p>
    </section>
  );
}

/**
 * Google認証と現在Sessionの操作を表示する。通信・Google Script・状態遷移は組立役とControllerが行う。
 * @param props 秘密値を含まない表示状態と、操作時の処理。
 * @returns 日本語の認証操作と、結果不明を含む状態案内。
 */
export function AuthenticationPanel(
  props: Readonly<{
    /** 秘密値を含まない認証操作の状態。 */ state: AuthenticationViewState;
    /** 再試行の待機中はtrue。 */ cooling: boolean;
    /** Google公式buttonの表示先。 */ googleButton: RefObject<HTMLDivElement | null>;
    /** Googleログインの準備を1回要求する。 */ onPrepare: () => void;
    /** 進行中のログインをUI上で取り消す。 */ onCancel: () => void;
    /** 現在Sessionのログアウトを要求する。 */ onLogout: () => void;
    /** 現在Sessionの再確認を要求する。 */ onRefresh: () => void;
    /** 新しいdocumentでログインをやり直す。 */ onRestart: () => void;
  }>,
) {
  const { state, cooling, googleButton, ...actions } = props;
  const showGoogle = showsGoogleButton(state);
  return (
    <section
      className="auth-card"
      aria-labelledby="auth-heading"
      aria-busy={['checking', 'preparing', 'completing', 'logout'].includes(
        state.phase,
      )}
    >
      <h2 id="auth-heading">Googleアカウントで利用する</h2>
      <p
        role={state.phase === 'error' ? 'alert' : 'status'}
        aria-live="polite"
        aria-atomic="true"
      >
        {state.message}
      </p>
      {state.phase === 'anonymous' && (
        <button type="button" onClick={actions.onPrepare}>
          Googleログインを準備
        </button>
      )}
      {showGoogle && (
        <div
          className="google-button"
          ref={googleButton}
          aria-label="Googleログイン"
        />
      )}
      {['preparing', 'google', 'waiting'].includes(state.phase) && (
        <button type="button" className="secondary" onClick={actions.onCancel}>
          ログインを中止
        </button>
      )}
      {state.phase === 'authenticated' && (
        <Link className="home-link" href="/groups">
          自分のグループを見る
        </Link>
      )}
      {state.phase === 'authenticated' && (
        <button type="button" onClick={actions.onLogout}>
          ログアウト
        </button>
      )}
      {state.phase === 'restart' && (
        <button type="button" onClick={actions.onRestart}>
          ログインをやり直す
        </button>
      )}
      {state.phase === 'error' && (
        <div className="auth-actions">
          <button type="button" disabled={cooling} onClick={actions.onRefresh}>
            状態を確認する
          </button>
          <button
            type="button"
            className="secondary"
            disabled={cooling}
            onClick={actions.onRestart}
          >
            ログインをやり直す
          </button>
        </div>
      )}
      {cooling && <p>再試行可能になるまでお待ちください。</p>}
      <p className="auth-note">
        {state.phase === 'authenticated'
          ? 'このアプリの現在のログインを終了できます。'
          : 'ログイン後も、この画面からログアウトできます。'}
      </p>
    </section>
  );
}
