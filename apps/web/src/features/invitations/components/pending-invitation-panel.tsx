import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { invitationReferenceNumber } from '../../../shared/lib/invitation-reference-number';
import { Time } from '../../../shared/ui/primitives/time';
import type { MyPendingInvitation } from '../graphql/pending-invitation-response';
import type { PendingInvitationViewState } from '../pending-invitation-state';
import { AcceptInvitationDialog } from './accept-invitation-dialog';

type Notice = PendingInvitationViewState['notice'];
const messages: Readonly<Record<Notice, string>> = {
  none: '',
  updating: '一覧を更新しています。',
  updated: '一覧を更新しました。',
  accepted: 'グループに参加しました。',
  conflict:
    'グループの状態が変わったため、参加しませんでした。最新の一覧に同じ照合番号の招待が残っていれば、もう一度「参加する」を押してください。',
  'not-found':
    'この招待では参加できませんでした。すでに参加済み・取り消し済みか、期限が切れた可能性があります。オーナーに確かめてください。',
  rejected:
    '参加を受け付けられませんでした。ページを再読み込みしてから、もう一度お試しください。',
  'maybe-accepted':
    'すでに参加している可能性があります。自分のグループで確かめてください。',
};
// 利用者の次の行動が要らない案内だけをstatusにする。
const statuses: ReadonlySet<Notice> = new Set([
  'none',
  'updating',
  'updated',
  'accepted',
]);
const openerId = (invitationId: string) => `accept-${invitationId}`;

/**
 * 一覧を取得できなかったときの案内を作る。
 * @param state 表示状態。
 * @returns 次にできる操作を含む文言。失敗していなければundefined。
 */
const refreshProblem = ({
  list,
  refresh,
}: PendingInvitationViewState): string | undefined => {
  if (refresh !== 'failed' && refresh !== 'rate-limited') return undefined;
  const state =
    list === null
      ? '届いている招待を取得できませんでした。'
      : '最新の一覧を取得できませんでした。';
  return refresh === 'rate-limited'
    ? `${state}操作の回数が上限に達しました。60秒ほど待ってから、「一覧を更新」を押してください。`
    : `${state}時間をおいて、「一覧を更新」を押してください。`;
};

function PendingInvitationItem(
  props: Readonly<{
    invitation: MyPendingInvitation;
    disabled: boolean;
    onOpen: (invitationId: string) => void;
  }>,
) {
  const { invitationId, invitedAt, expiresAt, activeParticipantCount } =
    props.invitation;
  const headingId = `arrived-${invitationId}`;
  return (
    <li className="group-item">
      <h3 id={headingId}>
        照合番号{' '}
        <span translate="no">{invitationReferenceNumber(invitationId)}</span>
      </h3>
      <dl>
        <div>
          <dt>招待された日時</dt>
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
        <div>
          <dt>参加人数</dt>
          <dd>{activeParticipantCount}人</dd>
        </div>
      </dl>
      <button
        type="button"
        id={openerId(invitationId)}
        aria-describedby={headingId}
        disabled={props.disabled}
        onClick={() => props.onOpen(invitationId)}
      >
        参加する
      </button>
    </li>
  );
}

/**
 * 自分に届いた返事待ちの招待と、受諾の確認を表示する（#246 §5・§6・§9）。通信と操作IDの管理は呼出し元のControllerが行う。
 * APIはGroup名とOwnerを返さないので、推測せず、照合番号で確かめるよう案内する。
 * @param props 表示状態と操作の処理。
 * @returns 見出し、確かめ方、更新ボタン、結果の通知領域、一覧、開いていれば確認dialog。
 */
export function PendingInvitationPanel(
  props: Readonly<{
    /** 表示状態。 */ state: PendingInvitationViewState;
    /** 一覧の更新を1回要求する。 */ onReload: () => void;
    /** 行の招待の受諾の確認を求める。 */ onOpen: (
      invitationId: string,
    ) => void;
    /** 確定、または同じ操作の再試行を1回要求する。 */ onSubmit: () => void;
    /** 確認を終える（Cancel）。 */ onDismiss: () => void;
  }>,
) {
  const { list, dialog, refresh, redirecting, notice } = props.state;
  const busy = refresh === 'running' || redirecting;
  const problem = refreshProblem(props.state);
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
  return (
    <section
      className="group-list pending-invitations"
      aria-labelledby="arrived-invitations-heading"
      aria-busy={busy}
    >
      <h2 id="arrived-invitations-heading" ref={heading} tabIndex={-1}>
        届いている招待
      </h2>
      <p>
        グループの名前は表示されません。オーナーから伝えられた照合番号と同じ招待かを確かめてから、参加してください。
      </p>
      <button type="button" className="secondary" onClick={props.onReload}>
        一覧を更新
      </button>
      <p
        role={statuses.has(notice) ? 'status' : 'alert'}
        aria-live="polite"
        aria-atomic="true"
      >
        {messages[notice]}
      </p>
      {(notice === 'accepted' || notice === 'maybe-accepted') && (
        <Link className="home-link" href="/groups">
          自分のグループを見る
        </Link>
      )}
      {problem !== undefined && <p role="alert">{problem}</p>}
      {list?.items.length === 0 && <p>届いている招待はありません。</p>}
      {list !== null && list.items.length > 0 && (
        <ol>
          {list.items.map((invitation) => (
            <PendingInvitationItem
              key={invitation.invitationId}
              invitation={invitation}
              disabled={busy}
              onOpen={props.onOpen}
            />
          ))}
        </ol>
      )}
      {list?.hasMore && (
        <p>
          新しい順に20件まで表示しています。それより前の招待は、表示中の招待が減ると表示されます。
        </p>
      )}
      {dialog !== null && (
        <AcceptInvitationDialog
          dialog={dialog}
          onSubmit={props.onSubmit}
          onDismiss={props.onDismiss}
        />
      )}
    </section>
  );
}
