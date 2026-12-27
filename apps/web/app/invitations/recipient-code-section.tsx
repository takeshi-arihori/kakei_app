'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createAuthenticationClient } from '../../src/features/authentication/authentication-client';
import { RecipientCodePanel } from '../../src/features/invitations/components/recipient-code-panel';
import { createRecipientCodeClient } from '../../src/features/invitations/graphql/recipient-code-client';
import type { RecipientCodeStatus } from '../../src/features/invitations/graphql/recipient-code-response';
import { RecipientCodeController } from '../../src/features/invitations/recipient-code-controller';
import { openLoginDocument } from '../../src/shared/lib/login-navigation';

/**
 * 招待コードの操作を、Browserの能力（`/auth/session`のCSRF、同一Origin`/graphql`、Clipboard、Timer、画面の出来事）へ接続する。
 * Server Actionsは使わない（#304 §4）。原値はControllerのmemoryにだけ置き、URL・Storageへ書かない（#246 §9）。
 * @param props Server Componentが取得した状態。
 * @returns 招待コードの操作領域。
 */
export function RecipientCodeSection(
  props: Readonly<{
    /** `myRecipientCode`の検査済みの値。Recordがなければnull。 */ initial: RecipientCodeStatus | null;
  }>,
) {
  const [controller] = useState(() => {
    const authentication = createAuthenticationClient();
    return new RecipientCodeController(props.initial, {
      inspectSession: () => authentication.inspect(),
      client: createRecipientCodeClient(),
      writeClipboard: (text) => navigator.clipboard.writeText(text),
      now: () => Date.now(),
      schedule: (delay, callback) => {
        const id = window.setTimeout(callback, delay);
        return () => window.clearTimeout(id);
      },
      onAuthenticationRequired: openLoginDocument,
    });
  });
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getServerSnapshot,
  );
  useEffect(() => {
    // 画面へ戻ったときだけ状態を確かめ、別の画面での再発行・入力・取消で古くなった原値を消す。Pollingはしない。
    const refresh = () => {
      if (document.visibilityState === 'visible') void controller.refresh();
    };
    // bfcacheへ入る前に外して原値を消し、「戻る」で原値が再び出ないようにする。通信中に届いた発行結果も原値なしで持つ。
    const hide = () => controller.detach();
    // bfcacheから戻ったら付け直し、離れていた間の変化を確かめる。
    const show = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      controller.attach();
      void controller.refresh();
    };
    controller.attach();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      controller.detach();
    };
  }, [controller]);
  return (
    <RecipientCodePanel
      state={state}
      onIssue={() => void controller.issue()}
      onRevoke={() => void controller.revoke()}
      onCopy={() => void controller.copy()}
    />
  );
}
