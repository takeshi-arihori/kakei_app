import { useLayoutEffect, type ReactNode, type RefObject } from 'react';

/**
 * 招待の取消・コード入力・受諾と、支出の取消で共有する、Browser標準のmodal `<dialog>`。Focusの閉じ込めと背面の操作の無効化を任せる。
 * 表示している間は開いたままにし、閉じるかどうかは呼出し元の状態で決める。閉じた後のFocusの戻し先も呼出し元が決める。
 * @param props 見出し・説明のID、処理中か、Escapeでの終了の処理、中身。
 * @returns 開いた`<dialog>`。
 */
export function ModalDialog(
  props: Readonly<{
    /** `<dialog>`自体へFocusを置くための参照。 */ ref: RefObject<HTMLDialogElement | null>;
    /** 見出しの要素のID。 */ labelledBy: string;
    /** 説明の要素のID。 */ describedBy: string;
    /** 送信中。この間はEscapeで終えない。 */ busy: boolean;
    /** 終える操作（Cancel）。送信中に無視するのは呼出し元が行う。 */ onDismiss: () => void;
    /** 見出しを含む中身。 */ children: ReactNode;
  }>,
) {
  const { ref, busy, onDismiss } = props;
  useLayoutEffect(() => {
    // 中身がFocusを置く前に開く。Browserに閉じられても、呼出し元がまだ表示しているなら開き直す。
    if (!ref.current?.open) ref.current?.showModal();
  });
  return (
    <dialog
      ref={ref}
      className="confirm-dialog"
      tabIndex={-1}
      aria-labelledby={props.labelledBy}
      aria-describedby={props.describedBy}
      aria-busy={busy}
      onCancel={(event) => {
        // Escape。閉じるかどうかは状態で決める。送信中は閉じない。
        // Browserは、続けて押されたEscapeを止めさせずに閉じることがある。その場合は続く`close`だけで1回扱う。
        if (!event.cancelable) return;
        event.preventDefault();
        onDismiss();
      }}
      onClose={() => {
        // 止められないEscapeで閉じられた。送信中なら開き直す。
        if (busy) ref.current?.showModal();
        else onDismiss();
      }}
    >
      {props.children}
    </dialog>
  );
}
