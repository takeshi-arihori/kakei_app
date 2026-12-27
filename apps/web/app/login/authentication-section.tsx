'use client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createAuthenticationClient } from '../../src/features/authentication/authentication-client';
import { AuthenticationController } from '../../src/features/authentication/authentication-controller';
import {
  AuthenticationPanel,
  AuthenticationUnavailable,
  showsGoogleButton,
} from '../../src/features/authentication/authentication-panel';
import {
  disableGoogleAutoSelect,
  loadGoogleIdentity,
  mountGoogleButton,
  requiresGoogleReload,
} from '../../src/features/authentication/google-identity';
import { openLoginDocument } from '../../src/shared/lib/login-navigation';

/**
 * 認証操作を、Browserの能力（同一Originの認証API、Google公式Script、Timer、画面の出来事）へ接続する。
 * Sessionを独自発行/保存しない。
 * @param props Serverが選んだ公開設定。秘密値は受け取らない。
 * @returns 認証の操作領域。公開設定がなければ準備中の案内。
 */
export function AuthenticationSection(
  props: Readonly<{
    /** localhost開発だけの公開ID。未設定/Productionではundefined。 */ clientId?: string;
  }>,
) {
  const [controller] = useState(
    () => new AuthenticationController(createAuthenticationClient()),
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getServerSnapshot,
  );
  const [now, setNow] = useState(0);
  const button = useRef<HTMLDivElement>(null);
  const enabled =
    typeof props.clientId === 'string' &&
    /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(props.clientId);
  const showGoogle = showsGoogleButton(state);
  const cooling = (state.retryAt ?? 0) > now;
  useEffect(() => {
    if (!enabled) return;
    void controller.start();
    const refresh = () => {
      if (document.visibilityState === 'visible') void controller.refresh();
    };
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.stop();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [controller, enabled]);
  useEffect(() => {
    if (!showGoogle && !state.retryAt) return;
    const timer = setInterval(() => {
      controller.checkExpiry();
      setNow(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [controller, showGoogle, state.retryAt]);
  useEffect(() => {
    const clientId = props.clientId;
    if (!showGoogle || !clientId) return;
    let cancelled = false;
    let dispose: (() => void) | undefined;
    void loadGoogleIdentity()
      .then((google) => {
        if (cancelled || !button.current) return;
        const bindings = controller.googleBindings();
        if (!bindings) return;
        dispose = mountGoogleButton(google, button.current, clientId, bindings);
      })
      .catch(() => {
        if (!cancelled) controller.googleUnavailable();
      });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [controller, showGoogle, props.clientId]);
  if (!enabled) return <AuthenticationUnavailable />;
  return (
    <AuthenticationPanel
      state={state}
      cooling={cooling}
      googleButton={button}
      onPrepare={() => {
        if (requiresGoogleReload()) openLoginDocument();
        else void controller.begin();
      }}
      onCancel={() => controller.cancel()}
      onLogout={() =>
        void controller.logout().then(() => {
          if (controller.getSnapshot().message === 'ログアウトしました。')
            disableGoogleAutoSelect();
        })
      }
      onRefresh={() => void controller.refresh()}
      onRestart={openLoginDocument}
    />
  );
}
