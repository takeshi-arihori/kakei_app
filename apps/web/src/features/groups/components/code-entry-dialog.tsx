import { useEffect, useRef } from 'react';
import type { CodeEntryDialogState, CodeEntryForm } from '../code-entry-state';
import { invitationReferenceNumber } from '../../../shared/lib/invitation-reference-number';
import type { OwnerInvitationViewState } from '../owner-invitation-state';
import { ModalDialog } from '../../../shared/ui/primitives/modal-dialog';

/** コード入力dialogの表示状態と操作。 */
export type CodeEntryDialogProps = Readonly<{
  /** 入力中、または成功後の状態。 */ dialog: CodeEntryDialogState;
  /** 期待版に使う概要の取り直しの状態。 */ refresh: OwnerInvitationViewState['refresh'];
  /** 入力欄の値を伝える。 */ onChange: (code: string) => void;
  /** 送信、または同じ操作の再試行を1回要求する。 */ onSubmit: () => void;
  /** 終える（Cancel）、または成功後に閉じる。 */ onDismiss: () => void;
  /** 失敗した概要の取り直しをもう一度要求する。 */ onReload: () => void;
}>;

const problems: Readonly<
  Record<
    Exclude<
      CodeEntryForm['problem'],
      'none' | 'rate-limited' | 'session-unavailable'
    >,
    string
  >
> = {
  'invalid-input': '入力内容を確かめてください。',
  conflict:
    'グループの状態が変わったため、招待しませんでした。コードはまだ使われていません。最新の状態を確かめて、もう一度「招待する」を押してください。',
  'not-found':
    '招待できませんでした。コードの期限が切れている、すでに使われた、または今のグループや相手の状態では招待できない可能性があります。返事待ちの招待と参加人数（4人まで）を確かめ、必要なら相手に新しいコードを発行してもらってください。',
  rejected:
    '招待を受け付けられませんでした。ページを再読み込みしてから、もう一度お試しください。',
  unknown:
    '招待できたか確認できませんでした。「もう一度試す」で、同じ招待を送り直します。',
  'maybe-invited':
    '招待がすでに作成されている可能性があります。この画面を閉じて、返事待ちの招待の一覧で確かめてください。',
};
const fieldErrors: Readonly<Record<CodeEntryForm['fieldError'], string>> = {
  none: '',
  empty: '招待コードを入力してください。',
  malformed:
    '招待コードの形式が正しくありません。43文字のコードを、そのまま貼り付けてください。',
};

/**
 * 要約の案内を作る。結果が分からない操作が残っていれば「招待していない」とは言わない。入力値は含めない。
 * @param form Formの状態。
 * @returns 次にできる操作を含む文言。問題がなければ空文字。
 */
const problemText = ({ problem, uncertain }: CodeEntryForm): string => {
  if (problem === 'none') return '';
  if (problem !== 'rate-limited' && problem !== 'session-unavailable')
    return problems[problem];
  const state = uncertain
    ? '招待できたか確認できていません。'
    : 'まだ招待していません。';
  return problem === 'rate-limited'
    ? `${state}操作の回数が上限に達しました。60秒ほど待ってから、もう一度お試しください。`
    : `${state}現在、操作を受け付けられません。時間をおいて、もう一度お試しください。`;
};

function CodeEntryFields(
  props: Omit<CodeEntryDialogProps, 'dialog'> &
    Readonly<{ form: CodeEntryForm }>,
) {
  const { form, refresh } = props;
  const { phase, fieldError } = form;
  const busy = phase === 'submitting';
  const editing = phase === 'editing';
  const problem = problemText(form);
  const input = useRef<HTMLInputElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // 送信中はボタンが無効になりFocusを失うので、結果に応じて次に操作する所へ置き直す。
    if (phase === 'editing') input.current?.focus();
    else if (phase === 'retry') submit.current?.focus();
    else input.current?.closest('dialog')?.focus();
  }, [phase]);
  return (
    <>
      <h2 id="code-entry-heading">招待コードを入力</h2>
      <p id="code-entry-note">
        招待する相手から受け取ったコードを貼り付けてください。コードは発行から10分で使えなくなります。
      </p>
      {problem !== '' && <p role="alert">{problem}</p>}
      {editing && refresh === 'failed' && (
        <>
          <p role="alert">
            最新の状態を確認できませんでした。「もう一度確認する」を押してください。
          </p>
          <button
            type="button"
            onClick={() => {
              // 取り直しの間このボタンは消えるので、先にFocusを入力欄へ移す。
              input.current?.focus();
              props.onReload();
            }}
          >
            もう一度確認する
          </button>
        </>
      )}
      <form
        noValidate
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          // 入力の誤りなら、そのまま直せるようにする。送れたときは送信中のFocusへ移る。
          if (editing) input.current?.focus();
          props.onSubmit();
        }}
      >
        <label htmlFor="recipient-code-input">招待コード</label>
        {/* `name`を付けず、Formの値としてURLや履歴へ出ないようにする。 */}
        <input
          ref={input}
          id="recipient-code-input"
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          translate="no"
          aria-required
          aria-invalid={fieldError !== 'none'}
          aria-describedby="recipient-code-error"
          readOnly={!editing}
          value={form.code}
          onChange={(event) => props.onChange(event.target.value)}
        />
        <p id="recipient-code-error" className="field-error">
          {fieldErrors[fieldError]}
        </p>
        <p role="status">
          {busy
            ? '招待しています。'
            : editing && refresh === 'running'
              ? 'グループの最新の状態を確認しています。'
              : ''}
        </p>
        <button
          ref={submit}
          type="submit"
          disabled={busy || (editing && refresh !== 'idle')}
        >
          {phase === 'retry' ? 'もう一度試す' : '招待する'}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={props.onDismiss}
        >
          やめる
        </button>
      </form>
    </>
  );
}

function InvitedResult(
  props: Readonly<{ invitationId: string; onDismiss: () => void }>,
) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <>
      <h2 id="code-entry-heading" ref={heading} tabIndex={-1}>
        招待しました
      </h2>
      <p>照合番号</p>
      <p className="invitation-reference" translate="no">
        {invitationReferenceNumber(props.invitationId)}
      </p>
      <p id="code-entry-note">
        この番号を相手に伝えてください。相手は、届いた招待の番号が同じことを確かめてから参加します。
      </p>
      <button type="button" onClick={props.onDismiss}>
        閉じる
      </button>
    </>
  );
}

/**
 * Ownerが招待コードを入力するdialog（#246 §6・§9、#331 §7）。検証・通信・操作IDの管理は呼出し元のControllerが行う。
 * コードは入力欄にだけ出し、案内・Error・URLへ入れない。
 * @param props 表示状態と操作の処理。
 * @returns 入力のForm、または成功後の照合番号と伝え方。
 */
export function CodeEntryDialog(props: CodeEntryDialogProps) {
  const { dialog, ...actions } = props;
  const element = useRef<HTMLDialogElement>(null);
  return (
    <ModalDialog
      ref={element}
      labelledBy="code-entry-heading"
      describedBy="code-entry-note"
      busy={dialog.phase === 'submitting'}
      onDismiss={props.onDismiss}
    >
      {dialog.phase === 'done' ? (
        <InvitedResult
          invitationId={dialog.invitationId}
          onDismiss={props.onDismiss}
        />
      ) : (
        <CodeEntryFields form={dialog} {...actions} />
      )}
    </ModalDialog>
  );
}
