import { useEffect, useRef } from 'react';
import { invitationReferenceNumber } from '../../../shared/lib/invitation-reference-number';
import { ModalDialog } from '../../../shared/ui/primitives/modal-dialog';
import type { AcceptDialogState } from '../pending-invitation-state';

/**
 * 送信が確定しなかった理由の案内を作る。一度でも結果不明なら「参加していない」とは言わない。
 * @param dialog 確認dialogの状態。
 * @returns 次にできる操作を含む文言。問題がなければundefined。
 */
const problemText = ({
  problem,
  uncertain,
}: AcceptDialogState): string | undefined => {
  if (problem === 'none') return undefined;
  if (problem === 'unknown')
    return '参加できたか確認できませんでした。「もう一度試す」で、同じ参加の操作を送り直します。';
  const state = uncertain
    ? '参加できたか確認できていません。'
    : 'まだ参加していません。';
  return problem === 'rate-limited'
    ? `${state}操作の回数が上限に達しました。60秒ほど待ってから、「もう一度試す」を押してください。`
    : `${state}現在、操作を受け付けられません。時間をおいて、「もう一度試す」を押してください。`;
};

/**
 * 受諾の確認dialog。別の招待と取り違えないよう、照合番号をOwnerと確かめてもらう（#246 §6・§9）。
 * 閉じた後のFocusの戻し先は、結果によって変わるので呼出し元が決める。
 * @param props 対象と段階、確定・Cancelの処理。
 * @returns 照合番号と確かめ方、確定（再試行）・「やめる」のボタン。
 */
export function AcceptInvitationDialog(
  props: Readonly<{
    /** 確認の状態。 */ dialog: AcceptDialogState;
    /** 確定、または同じ操作の再試行を1回要求する。 */ onSubmit: () => void;
    /** 確認を終える（Cancel）。 */ onDismiss: () => void;
  }>,
) {
  const { target, phase } = props.dialog;
  const busy = phase === 'submitting';
  const problem = problemText(props.dialog);
  const element = useRef<HTMLDialogElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // 押したボタンは送信中に無効になりFocusを失うので、段階ごとに置き直す。最初は参加しない側に置く。
    if (phase === 'confirming') dismiss.current?.focus();
    else if (phase === 'retry') submit.current?.focus();
    else element.current?.focus();
  }, [phase]);
  return (
    <ModalDialog
      ref={element}
      labelledBy="accept-invitation-heading"
      describedBy="accept-invitation-reference accept-invitation-note"
      busy={busy}
      onDismiss={props.onDismiss}
    >
      <h2 id="accept-invitation-heading">このグループに参加しますか？</h2>
      <p id="accept-invitation-reference">
        照合番号{' '}
        <span className="invitation-reference" translate="no">
          {invitationReferenceNumber(target.invitationId)}
        </span>
      </p>
      <p id="accept-invitation-note">
        オーナーから伝えられた照合番号と見比べて、同じ場合だけ「参加する」を押してください。違う場合や分からない場合は「やめる」を押して、オーナーに確かめてください。
      </p>
      {problem === undefined ? (
        <p role="status">{busy ? 'グループに参加しています。' : ''}</p>
      ) : (
        <p role="alert">{problem}</p>
      )}
      <button
        ref={submit}
        type="button"
        disabled={busy}
        onClick={props.onSubmit}
      >
        {phase === 'retry' ? 'もう一度試す' : '参加する'}
      </button>
      <button
        ref={dismiss}
        type="button"
        className="secondary"
        disabled={busy}
        onClick={props.onDismiss}
      >
        やめる
      </button>
    </ModalDialog>
  );
}
