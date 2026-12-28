'use client';
import Link from 'next/link';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createAuthenticationClient } from '../../../src/features/authentication/authentication-client';
import { expenseListPath } from '../../../src/features/expenses/expense-list-path';
import { CodeEntryController } from '../../../src/features/groups/code-entry-controller';
import { GroupOverviewView } from '../../../src/features/groups/components/group-overview-view';
import { createInvitationClient } from '../../../src/features/groups/graphql/create-invitation-client';
import { createGroupOverviewClient } from '../../../src/features/groups/graphql/group-overview-client';
import type { GroupOverview } from '../../../src/features/groups/graphql/group-overview-response';
import { OwnerInvitationController } from '../../../src/features/groups/owner-invitation-controller';
import { openLoginDocument } from '../../../src/shared/lib/login-navigation';
import { GroupNotVisible } from './group-not-visible';

/**
 * このTabで取消やコード入力を行い、Server Componentの概要が古くなったGroup。
 * Next.jsは「戻る」で前の画面の値をそのまま使うので、変更前の一覧が再び出ないよう、表示し直すときに取り直す。
 */
const outdated = new Set<string>();

/**
 * Group概要・招待取消・コード入力を、Browserの能力（`/auth/session`のCSRF、同一Origin`/graphql`、乱数）へ接続する。
 * Server Actionsは使わない（#304 §4）。
 * @param props Server Componentが取得した概要。
 * @returns 概要の画面。取り直しで見られなくなったら、概要を消して案内に替える。
 */
export function GroupOverviewSection(
  props: Readonly<{ /** `group`の検査済みの値。 */ initial: GroupOverview }>,
) {
  const [{ controller, codeEntry }] = useState(() => {
    const authentication = createAuthenticationClient();
    const inspectSession = () => authentication.inspect();
    const newOperationId = () => crypto.randomUUID();
    const controller = new OwnerInvitationController(props.initial, {
      inspectSession,
      client: createGroupOverviewClient(),
      newOperationId,
      onOutdated: () => outdated.add(props.initial.groupId),
      onAuthenticationRequired: openLoginDocument,
    });
    return {
      controller,
      codeEntry: new CodeEntryController({
        inspectSession,
        client: createInvitationClient(),
        newOperationId,
        overview: controller,
      }),
    };
  });
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getServerSnapshot,
  );
  const codeEntryState = useSyncExternalStore(
    codeEntry.subscribe,
    codeEntry.getSnapshot,
    codeEntry.getServerSnapshot,
  );
  useEffect(() => {
    // 画面を離れるときとbfcacheへ入る前に、入力された招待コードを消す（#246 §9）。
    const hide = () => codeEntry.detach();
    window.addEventListener('pagehide', hide);
    return () => {
      window.removeEventListener('pagehide', hide);
      codeEntry.detach();
    };
  }, [codeEntry]);
  useEffect(() => {
    const revalidate = () => {
      if (outdated.has(props.initial.groupId)) void controller.revalidate();
    };
    // 送信中に離れると結果を捨てるので、bfcacheから戻ったときも一覧を取り直す。
    const show = (event: PageTransitionEvent) => {
      if (event.persisted) revalidate();
    };
    revalidate();
    window.addEventListener('pageshow', show);
    return () => window.removeEventListener('pageshow', show);
  }, [controller, props.initial.groupId]);
  const { overview } = state;
  const gone = overview === null;
  useEffect(() => {
    // 操作していた画面ごと消えるので、案内を読めるよう本文へFocusを移す。
    if (gone) document.getElementById('main')?.focus();
  }, [gone]);
  if (overview === null) return <GroupNotVisible />;
  return (
    <>
      <h1 className="auth-title">グループの概要</h1>
      <div className="page-links">
        <Link className="home-link" href="/groups">
          自分のグループへ戻る
        </Link>
        <Link className="home-link" href={expenseListPath(overview.groupId)}>
          支出の一覧を見る
        </Link>
      </div>
      <GroupOverviewView
        state={{ ...state, overview }}
        onOpen={(invitationId) => {
          codeEntry.clearNotice();
          controller.open(invitationId);
        }}
        onSubmit={() => void controller.submit()}
        onDismiss={() => void controller.dismiss()}
        codeEntry={{
          state: codeEntryState,
          onOpen: () => void codeEntry.open(),
          onChange: (code) => codeEntry.change(code),
          onSubmit: () => void codeEntry.submit(),
          onDismiss: () => void codeEntry.dismiss(),
          onReload: () => void codeEntry.reload(),
        }}
      />
    </>
  );
}
