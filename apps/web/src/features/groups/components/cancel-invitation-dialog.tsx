import { useEffect, useRef } from 'react';
import { invitationReferenceNumber } from '../invitation-reference-number';
import type { CancelDialogState } from '../owner-invitation-state';
import { Time } from './group-summary-items';

/**
 * 送信が確定しなかった理由の案内を作る。一度でも送っていれば「取り消していない」とは言わない。
 * @param dialog 確認dialogの状態。
 * @returns 次にできる操作を含む文言。問題がなければundefined。
 */
const problemText = ({
  problem,
  uncertain,
}: CancelDialogState): string | undefined => {
  if (problem === 'none') return undefined;
  if (problem === 'unknown')
    return '取り消せたか確認できませんでした。「もう一度試す」で、同じ取り消しを送り直します。';
  const state = uncertain
    ? '取り消せたか確認できていません。'
    : 'まだ取り消していません。';
  return problem === 'rate-limited'
    ? `${state}操作の回数が上限に達しました。60秒ほど待ってから、「もう一度試す」を押してください。`
    : `${state}現在、操作を受け付けられません。時間をおいて、「もう一度試す」を押してください。`;
};

/**
 * 招待取消の確認dialog。Browser標準のmodal `<dialog>`で、Focusの閉じ込めと背面の操作の無効化を任せる。
 * 閉じた後のFocusの戻し先は、結果によって変わるので呼出し元が決める。
 * @param props 対象と段階、確定・Cancelの処理。
 * @returns 照合番号・期限・影響と、確定（再試行）・「やめる」のボタン。
 */
export function CancelInvitationDialog(
  props: Readonly<{
    /** 確認の状態。 */ dialog: CancelDialogState;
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
    // 押したボタンは送信中に無効になりFocusを失うので、段階ごとに置き直す。最初は取り消さない側に置く。
    if (!element.current?.open) element.current?.showModal();
    if (phase === 'confirming') dismiss.current?.focus();
    else if (phase === 'retry') submit.current?.focus();
    else element.current?.focus();
  }, [phase]);
  return (
    <dialog
      ref={element}
      className="confirm-dialog"
      tabIndex={-1}
      aria-labelledby="cancel-invitation-heading"
      aria-describedby="cancel-invitation-note"
      aria-busy={busy}
      onCancel={(event) => {
        // Escape。閉じるかどうかは状態で決める。送信中は閉じない。
        event.preventDefault();
        props.onDismiss();
      }}
      onClose={() => {
        // Browserは、続けて押されたEscapeを止めさせずに閉じることがある。送信中なら開き直す。
        if (busy) element.current?.showModal();
        else props.onDismiss();
      }}
    >
      <h2 id="cancel-invitation-heading">招待を取り消しますか？</h2>
      <dl>
        <div>
          <dt>照合番号</dt>
          <dd translate="no">
            {invitationReferenceNumber(target.invitationId)}
          </dd>
        </div>
        <div>
          <dt>有効期限</dt>
          <dd>
            <Time value={target.expiresAt} />
          </dd>
        </div>
      </dl>
      <p id="cancel-invitation-note">
        取り消すと、相手はこの招待で参加できなくなります。元には戻せません。もう一度招待するには、相手に新しい招待コードを発行してもらってください。
      </p>
      {problem === undefined ? (
        <p role="status">{busy ? '招待を取り消しています。' : ''}</p>
      ) : (
        <p role="alert">{problem}</p>
      )}
      <button
        ref={submit}
        type="button"
        disabled={busy}
        onClick={props.onSubmit}
      >
        {phase === 'retry' ? 'もう一度試す' : '招待を取り消す'}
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
    </dialog>
  );
}
