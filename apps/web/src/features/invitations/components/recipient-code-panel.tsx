import type {
  RecipientCodeDisplay,
  RecipientCodeNotice,
  RecipientCodeViewState,
} from '../recipient-code-state';

// 内部TimestampはUTC、表示はAsia/Tokyoへ明示変換する（coding-standards）。
const dateTime = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const formatTime = (value: string) => dateTime.format(new Date(value));

function Time(
  props: Readonly<{ /** 検査済みのRFC 3339 UTC。 */ value: string }>,
) {
  return <time dateTime={props.value}>{formatTime(props.value)}</time>;
}

// 実行されなかった操作・結果不明・コピー失敗は、利用者の次の行動が要るのでalertにする。
const alerts: ReadonlySet<RecipientCodeNotice> = new Set([
  'issue-kept',
  'issue-hidden',
  'issue-not-issued',
  'issue-unconfirmed',
  'revoke-unknown',
  'copy-failed',
  'session-unavailable',
  'rejected',
  'rate-limited',
]);
const messages: Readonly<
  Record<Exclude<RecipientCodeNotice, 'revoke-unknown'>, string>
> = {
  none: '',
  issuing: 'コードを発行しています。',
  confirming: 'コードを発行できたか確認しています。',
  revoking: 'コードを取り消しています。',
  redirecting: 'ログイン画面へ移動します。',
  issued: 'コードを発行しました。オーナーに伝えてください。',
  'issue-kept': '再発行は行われませんでした。表示中のコードは、まだ使えます。',
  'issue-hidden':
    'コードが発行された可能性がありますが、この画面では表示できません。使う場合は「コードを再発行」を押してください。',
  'issue-not-issued': 'コードを発行できませんでした。もう一度お試しください。',
  'issue-unconfirmed':
    'コードを発行できたか確認できませんでした。使う場合は、もう一度発行してください。',
  revoked: 'コードを取り消しました。このコードはもう使えません。',
  'already-inactive': 'このコードは、すでに使えない状態でした。',
  expired:
    'コードの有効期限が切れました。必要なら、新しいコードを発行してください。',
  stale: '表示していたコードは使えなくなったため、表示を消しました。',
  copied: 'コピーしました。',
  'copy-failed':
    'コピーできませんでした。コードを選択して、手動でコピーしてください。',
  'session-unavailable':
    '現在、操作を受け付けられません。時間をおいて、もう一度お試しください。',
  rejected:
    '操作を受け付けられませんでした。ページを再読み込みしてから、もう一度お試しください。',
  // APIは待ち時間を返さない。予約の窓が1分なので、目安を60秒と案内する（#246 §7）。
  'rate-limited':
    '操作の回数が上限に達しました。60秒ほど待ってから、もう一度お試しください。',
};

/**
 * 案内の文言を作る。取消の結果不明は`unavailable-to-actor`の写像も含むので、「一時的」とは言わず期限を示す（#339 Decision Check）。
 * @param notice 案内の種類。
 * @param display 期限を示すための現在の表示。
 * @returns 原値を含まない文言。
 */
const noticeText = (
  notice: RecipientCodeNotice,
  display: RecipientCodeDisplay,
): string => {
  if (notice !== 'revoke-unknown') return messages[notice];
  const expiry =
    display.kind === 'issued' || display.kind === 'shown'
      ? `このコードは${formatTime(display.expiresAt)}を過ぎると使えなくなります。`
      : '';
  return `取り消せたか確認できませんでした。もう一度「コードを取り消す」を押してください。続く場合は、時間をおいてお試しください。${expiry}`;
};

const descriptions: Readonly<
  Record<'none' | 'consumed' | 'inactive' | 'unknown', string>
> = {
  none: 'まだ発行したコードはありません。',
  consumed:
    'オーナーがこのコードを入力しました。ほかのオーナーにも伝える場合は、新しいコードを発行してください。',
  inactive:
    '使えるコードはありません。必要なら、新しいコードを発行してください。',
  unknown:
    'コードの状態を確認できませんでした。必要なら、新しいコードを発行してください。',
};

/**
 * 招待コードの発行・表示・コピー・取消を表示する（#246 §9）。通信・Timer・Clipboardは呼出し元のControllerが行う。
 * 原値は`<code>`にだけ出し、通知領域・属性・URLへ入れない。
 * @param props 現在の表示状態と押下時の処理。
 * @returns 見出し、使い方、コードの状態、操作ボタン（処理中は無効）、通知領域。
 */
export function RecipientCodePanel(
  props: Readonly<{
    /** 表示状態。`shown`のときだけ原値を含む。 */ state: RecipientCodeViewState;
    /** 発行・明示の再発行を1回要求する。 */ onIssue: () => void;
    /** 表示中・発行済みのコードの取消を要求する。 */ onRevoke: () => void;
    /** 表示中の原値のコピーを要求する。 */ onCopy: () => void;
  }>,
) {
  const { display, phase, notice } = props.state;
  const busy = phase !== 'idle';
  const active = display.kind === 'shown' || display.kind === 'issued';
  return (
    <section
      className="recipient-code"
      aria-labelledby="recipient-code-heading"
      aria-busy={busy}
    >
      <h2 id="recipient-code-heading">招待コード</h2>
      <p>
        グループのオーナーに招待してもらうためのコードです。発行したら、オーナーに、このコードを伝えてください。
      </p>
      {display.kind === 'shown' && (
        <>
          <p className="recipient-code-label">あなたの招待コード</p>
          <code className="recipient-code-value" translate="no">
            {display.code}
          </code>
          <p>
            有効期限: <Time value={display.expiresAt} />
          </p>
          <p>この画面を離れると、もう一度表示することはできません。</p>
          <button
            type="button"
            disabled={busy}
            onClick={props.onCopy}
            aria-describedby="recipient-code-copy-note"
          >
            コピー
          </button>
          <p id="recipient-code-copy-note" className="recipient-code-note">
            コピーしたコードは、クリップボードの履歴に残ることがあります。オーナーに伝えた後は、履歴から削除してください。
          </p>
        </>
      )}
      {display.kind === 'issued' && (
        <>
          <p>
            発行済みのコードがあります。コードは発行した画面でだけ表示するため、ここでは表示できません。使う場合は「コードを再発行」を押してください。
          </p>
          <p>
            有効期限: <Time value={display.expiresAt} />
          </p>
        </>
      )}
      {!active && <p>{descriptions[display.kind]}</p>}
      {active ? (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={props.onIssue}
            aria-describedby="recipient-code-reissue-note"
          >
            コードを再発行
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={props.onRevoke}
            aria-describedby="recipient-code-revoke-note"
          >
            コードを取り消す
          </button>
          <p id="recipient-code-reissue-note" className="recipient-code-note">
            再発行すると、今のコードは使えなくなります。
          </p>
          <p id="recipient-code-revoke-note" className="recipient-code-note">
            取り消すと、このコードは使えなくなります。新しいコードは、いつでも発行できます。
          </p>
        </>
      ) : (
        <button type="button" disabled={busy} onClick={props.onIssue}>
          コードを発行
        </button>
      )}
      <p
        role={alerts.has(notice) ? 'alert' : 'status'}
        aria-live="polite"
        aria-atomic="true"
      >
        {noticeText(notice, display)}
      </p>
    </section>
  );
}
