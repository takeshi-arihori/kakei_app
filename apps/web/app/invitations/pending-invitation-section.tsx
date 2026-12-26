'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createAuthenticationClient } from '../../src/features/authentication/authentication-client';
import { PendingInvitationPanel } from '../../src/features/invitations/components/pending-invitation-panel';
import { createPendingInvitationClient } from '../../src/features/invitations/graphql/pending-invitation-client';
import { PendingInvitationController } from '../../src/features/invitations/pending-invitation-controller';
import type {
  MyPendingInvitationList,
  PendingInvitationResult,
} from '../../src/features/invitations/graphql/pending-invitation-response';
import { openLoginDocument } from '../../src/shared/lib/login-navigation';

/**
 * このTabで受諾や更新を行い、Server Componentの一覧が古くなったか。
 * Next.jsは「戻る」で前の画面の値をそのまま使うので、参加済みの招待が再び出ないよう、表示し直すときに取り直す。
 */
let outdated = false;

/**
 * 届いている招待と受諾を、Browserの能力（`/auth/session`のCSRF、同一Origin`/graphql`、乱数）へ接続する。
 * Server Actionsは使わない（#304 §4）。
 * @param props Server Componentの取得結果。
 * @returns 届いている招待の節。
 */
export function PendingInvitationSection(
  props: Readonly<{
    /** `myPendingInvitations`の取得結果。失敗でも、節の中で更新できる。 */ initial: PendingInvitationResult<MyPendingInvitationList>;
  }>,
) {
  const [controller] = useState(() => {
    const authentication = createAuthenticationClient();
    return new PendingInvitationController(props.initial, {
      inspectSession: () => authentication.inspect(),
      client: createPendingInvitationClient(),
      newOperationId: () => crypto.randomUUID(),
      onOutdated: () => {
        outdated = true;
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
    const revalidate = () => {
      if (outdated) void controller.revalidate();
    };
    // 送信中に離れると結果を捨てるので、bfcacheから戻ったときも一覧を取り直す。
    const show = (event: PageTransitionEvent) => {
      if (event.persisted) revalidate();
    };
    revalidate();
    window.addEventListener('pageshow', show);
    return () => window.removeEventListener('pageshow', show);
  }, [controller]);
  return (
    <PendingInvitationPanel
      state={state}
      onReload={() => void controller.reload()}
      onOpen={(invitationId) => controller.open(invitationId)}
      onSubmit={() => void controller.submit()}
      onDismiss={() => void controller.dismiss()}
    />
  );
}
