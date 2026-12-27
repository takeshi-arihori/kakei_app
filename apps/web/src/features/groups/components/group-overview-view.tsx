import { useEffect, useRef } from 'react';
import type { CodeEntryViewState } from '../code-entry-state';
import type {
  GroupOverview,
  GroupPendingInvitation,
} from '../graphql/group-overview-response';
import { invitationReferenceNumber } from '../../../shared/lib/invitation-reference-number';
import type { OwnerInvitationViewState } from '../owner-invitation-state';
import { CancelInvitationDialog } from './cancel-invitation-dialog';
import {
  CodeEntryDialog,
  type CodeEntryDialogProps,
} from './code-entry-dialog';
import { Time } from '../../../shared/ui/primitives/time';
import { GroupSummaryItems } from './group-summary-items';

const messages: Readonly<Record<OwnerInvitationViewState['notice'], string>> = {
  none: '',
  canceled: '招待を取り消しました。',
  conflict:
    'グループの状態が変わったため、取り消しませんでした。最新の一覧を確かめて、必要ならもう一度取り消してください。',
  'not-found':
    'この招待は取り消せませんでした。すでに参加済み・取り消し済みか、期限が切れた可能性があります。',
  rejected:
    '取り消しを受け付けられませんでした。ページを再読み込みしてから、もう一度お試しください。',
  'maybe-canceled':
    'この招待は、すでに取り消されている可能性があります。一覧で確かめてください。',
};
const entryMessages: Readonly<Record<CodeEntryViewState['notice'], string>> = {
  none: '',
  'maybe-invited':
    '招待がすでに作成されている可能性があります。返事待ちの招待の一覧で確かめてください。',
  'not-invitable': 'このグループでは、いま招待できません。',
};
const entryOpenerId = 'open-code-entry';
const openerId = (invitationId: string) => `cancel-${invitationId}`;

function InvitationItem(
  props: Readonly<{
    invitation: GroupPendingInvitation;
    disabled: boolean;
    onOpen: (invitationId: string) => void;
  }>,
) {
  const { invitationId, invitedAt, expiresAt } = props.invitation;
  const headingId = `invitation-${invitationId}`;
  return (
    <li className="group-item">
      <h3 id={headingId}>
        照合番号{' '}
        <span translate="no">{invitationReferenceNumber(invitationId)}</span>
      </h3>
      <dl>
        <div>
          <dt>招待した日時</dt>
          <dd>
            <Time value={invitedAt} />
          </dd>
        </div>
        <div>
          <dt>有効期限</dt>
          <dd>
            <Time value={expiresAt} />
          </dd>
        </div>
      </dl>
      <button
        type="button"
        id={openerId(invitationId)}
        aria-describedby={headingId}
        disabled={props.disabled}
        onClick={() => props.onOpen(invitationId)}
      >
        招待を取り消す
      </button>
    </li>
  );
}

/**
 * Group概要と、Owner向けの返事待ちの招待を表示する（#331 §1・§2・§7）。通信と操作IDの管理は呼出し元のControllerが行う。
 * 一覧を出すかどうかはAPIが返した`pendingInvitations`だけで決め、役割から推測しない。
 * @param props 概要を取得できている表示状態と、操作の処理。
 * @returns 要約、操作の結果の通知領域、コード入力の入口、招待の一覧、開いていればdialog。
 */
export function GroupOverviewView(
  props: Readonly<{
    /** 表示状態。概要が消えた場合の表示は呼出し元が行う。 */
    state: OwnerInvitationViewState & Readonly<{ overview: GroupOverview }>;
    /** 行の招待の取消の確認を求める。 */ onOpen: (
      invitationId: string,
    ) => void;
    /** 確定、または同じ操作の再試行を1回要求する。 */ onSubmit: () => void;
    /** 確認を終える（Cancel）。 */ onDismiss: () => void;
    /** コード入力の状態と操作。 */
    codeEntry: Readonly<{
      /** 表示状態。入力中だけコードを含む。 */ state: CodeEntryViewState;
      /** dialogを開く。 */ onOpen: () => void;
    }> &
      Omit<CodeEntryDialogProps, 'dialog' | 'refresh'>;
  }>,
) {
  const { codeEntry } = props;
  const entryOpen = codeEntry.state.dialog !== null;
  const entryNotice = codeEntry.state.notice;
  const { overview, dialog, refresh, redirecting, notice } = props.state;
  const invitations = overview.pendingInvitations;
  const busy = refresh === 'running' || redirecting;
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = useRef<string>(undefined);
  const target = dialog?.target.invitationId;
  useEffect(() => {
    if (target !== undefined) {
      opened.current = target;
      return;
    }
    if (opened.current === undefined) return;
    // 何も起きなければ押したボタンへ戻す。結果があれば、行が消えたり無効になったりするので節の見出しへ移す。
    if (notice === 'none')
      document.getElementById(openerId(opened.current))?.focus();
    else heading.current?.focus();
    opened.current = undefined;
  }, [target, notice]);
  const entryOpened = useRef(false);
  useEffect(() => {
    if (entryOpen) {
      entryOpened.current = true;
      return;
    }
    if (!entryOpened.current) return;
    entryOpened.current = false;
    // 確かめる一覧があるときは節の見出しへ、招待できなくなって節ごと消えたときは本文へ移す。
    const opener = document.getElementById(entryOpenerId);
    if (opener === null) document.getElementById('main')?.focus();
    else if (entryNotice === 'none') opener.focus();
    else heading.current?.focus();
  }, [entryOpen, entryNotice]);
  return (
    <div className="group-overview" aria-busy={busy}>
      <dl className="group-item">
        <div>
          <dt>作成した日時</dt>
          <dd>
            <Time value={overview.createdAt} />
          </dd>
        </div>
        <GroupSummaryItems group={overview} />
      </dl>
      <p
        role={
          entryNotice === 'none' && (notice === 'none' || notice === 'canceled')
            ? 'status'
            : 'alert'
        }
        aria-live="polite"
        aria-atomic="true"
      >
        {entryNotice === 'none' ? messages[notice] : entryMessages[entryNotice]}
      </p>
      {refresh === 'failed' && (
        <p role="alert">
          最新の状態を取得できませんでした。ページを再読み込みしてください。
        </p>
      )}
      {invitations !== null && (
        <section
          className="group-list"
          aria-labelledby="pending-invitations-heading"
        >
          <h2 id="pending-invitations-heading" ref={heading} tabIndex={-1}>
            返事待ちの招待
          </h2>
          <button type="button" id={entryOpenerId} onClick={codeEntry.onOpen}>
            招待コードを入力
          </button>
          {invitations.items.length === 0 ? (
            <p>返事待ちの招待はありません。</p>
          ) : (
            <ol>
              {invitations.items.map((invitation) => (
                <InvitationItem
                  key={invitation.invitationId}
                  invitation={invitation}
                  disabled={busy}
                  onOpen={props.onOpen}
                />
              ))}
            </ol>
          )}
          {invitations.hasMore && (
            <p>
              新しい順に20件まで表示しています。それより前の招待は、表示中の招待が減ると表示されます。
            </p>
          )}
        </section>
      )}
      {dialog !== null && (
        <CancelInvitationDialog
          dialog={dialog}
          onSubmit={props.onSubmit}
          onDismiss={props.onDismiss}
        />
      )}
      {codeEntry.state.dialog !== null && (
        <CodeEntryDialog
          dialog={codeEntry.state.dialog}
          refresh={refresh}
          onChange={codeEntry.onChange}
          onSubmit={codeEntry.onSubmit}
          onDismiss={codeEntry.onDismiss}
          onReload={codeEntry.onReload}
        />
      )}
    </div>
  );
}
