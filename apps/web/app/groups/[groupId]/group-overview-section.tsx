'use client';
import Link from 'next/link';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createAuthenticationClient } from '../../../src/features/authentication/authentication-client';
import { GroupOverviewView } from '../../../src/features/groups/components/group-overview-view';
import { createGroupOverviewClient } from '../../../src/features/groups/graphql/group-overview-client';
import type { GroupOverview } from '../../../src/features/groups/graphql/group-overview-response';
import { OwnerInvitationController } from '../../../src/features/groups/owner-invitation-controller';
import { GroupNotVisible } from './group-not-visible';

/**
 * このTabで取消を送り、Server Componentの概要が古くなったGroup。
 * Next.jsは「戻る」で前の画面の値をそのまま使うので、取り消した招待が再び出ないよう、表示し直すときに取り直す。
 */
const outdated = new Set<string>();

/**
 * Group概要と招待取消を、Browserの能力（`/auth/session`のCSRF、同一Origin`/graphql`、乱数）へ接続する。
 * Server Actionsは使わない（#304 §4）。
 * @param props Server Componentが取得した概要。
 * @returns 概要の画面。取り直しで見られなくなったら、概要を消して案内に替える。
 */
export function GroupOverviewSection(
  props: Readonly<{ /** `group`の検査済みの値。 */ initial: GroupOverview }>,
) {
  const [controller] = useState(() => {
    const authentication = createAuthenticationClient();
    return new OwnerInvitationController(props.initial, {
      inspectSession: () => authentication.inspect(),
      client: createGroupOverviewClient(),
      newOperationId: () => crypto.randomUUID(),
      onOutdated: () => outdated.add(props.initial.groupId),
      onAuthenticationRequired: () => window.location.assign('/login'),
    });
  });
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getServerSnapshot,
  );
  useEffect(() => {
    if (outdated.has(props.initial.groupId)) void controller.revalidate();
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
      <Link className="home-link" href="/groups">
        自分のグループへ戻る
      </Link>
      <GroupOverviewView
        state={{ ...state, overview }}
        onOpen={(invitationId) => controller.open(invitationId)}
        onSubmit={() => void controller.submit()}
        onDismiss={() => void controller.dismiss()}
      />
    </>
  );
}
