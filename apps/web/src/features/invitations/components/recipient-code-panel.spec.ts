import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  RecipientCodeDisplay,
  RecipientCodeNotice,
  RecipientCodeViewState,
} from '../recipient-code-state';
import { RecipientCodePanel } from './recipient-code-panel';

const code = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const codeId = '0f8e2d4c-6b1a-4c3e-8d2f-1a2b3c4d5e6f';
const expiresAt = '2026-12-18T01:10:00.000Z';
const shown: RecipientCodeDisplay = { kind: 'shown', code, codeId, expiresAt };
const hidden: RecipientCodeDisplay = { kind: 'issued', codeId, expiresAt };
const render = (
  display: RecipientCodeDisplay,
  notice: RecipientCodeNotice = 'none',
  phase: RecipientCodeViewState['phase'] = 'idle',
) =>
  renderToStaticMarkup(
    createElement(RecipientCodePanel, {
      state: { display, phase, notice },
      onIssue: () => {},
      onRevoke: () => {},
      onCopy: () => {},
    }),
  );
const text = (html: string) => html.replace(/<[^>]*>/g, '');
const button = (html: string, label: string) =>
  html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0];

describe('招待コードの表示', () => {
  it('コードがなければ、使い方と発行ボタンだけを示す', () => {
    const html = render({ kind: 'none' });
    expect(html).toContain('<h2 id="recipient-code-heading">招待コード</h2>');
    expect(text(html)).toContain('まだ発行したコードはありません。');
    expect(text(html)).toContain('オーナーに、このコードを伝えてください');
    expect(button(html, 'コードを発行')).toBeDefined();
    expect(html).not.toContain('コードを取り消す');
    expect(html).not.toContain('コピー</button>');
  });

  it('発行した原値を区切りなしで表示し、期限をAsia/Tokyoで示し、コピー前にClipboard履歴を注意する', () => {
    const html = render(shown, 'issued');
    expect(html).toMatch(new RegExp(`<code[^>]*>${code}</code>`));
    expect(html).toContain(
      '<time dateTime="2026-12-18T01:10:00.000Z">2026/12/18 10:10</time>',
    );
    expect(button(html, 'コピー')).toContain(
      'aria-describedby="recipient-code-copy-note"',
    );
    expect(html).toMatch(
      /id="recipient-code-copy-note"[^>]*>[^<]*クリップボードの履歴/,
    );
    expect(text(html)).toContain(
      'この画面を離れると、もう一度表示することはできません。',
    );
  });

  it('原値を通知領域へ入れず、読み上げで知らせない', () => {
    const html = render(shown, 'issued');
    const live = html.match(
      /<p role="status" aria-live="polite" aria-atomic="true">([^<]*)<\/p>/,
    );
    expect(live?.[1]).toBe('コードを発行しました。オーナーに伝えてください。');
    expect(live?.[1]).not.toContain(code);
  });

  it.each([
    ['表示中', shown],
    ['原値なしの発行済み', hidden],
  ] as const)(
    '%sのコードは、再発行と取消の影響を押す前に示す',
    (_, display) => {
      const html = render(display);
      expect(button(html, 'コードを再発行')).toContain(
        'aria-describedby="recipient-code-reissue-note"',
      );
      expect(button(html, 'コードを取り消す')).toContain(
        'aria-describedby="recipient-code-revoke-note"',
      );
      expect(html).toMatch(
        /id="recipient-code-reissue-note"[^>]*>再発行すると、今のコードは使えなくなります。/,
      );
      expect(html).toMatch(
        /id="recipient-code-revoke-note"[^>]*>取り消すと、このコードは使えなくなります。新しいコードは、いつでも発行できます。/,
      );
    },
  );

  it('原値のない発行済みは、再表示できないことと期限を示し、原値を出さない', () => {
    const html = render(hidden);
    expect(text(html)).toContain('ここでは表示できません');
    expect(html).toContain('2026/12/18 10:10');
    expect(html).not.toContain(code);
    expect(html).not.toContain('コピー</button>');
  });

  it.each([
    [{ kind: 'consumed' }, 'オーナーがこのコードを入力しました。'],
    [{ kind: 'inactive' }, '使えるコードはありません。'],
    [{ kind: 'unknown' }, 'コードの状態を確認できませんでした。'],
  ] as const)('%jでは状態を説明し、発行だけを示す', (display, message) => {
    const html = render(display);
    expect(text(html)).toContain(message);
    expect(button(html, 'コードを発行')).toBeDefined();
    expect(html).not.toContain('コードを取り消す');
  });

  it.each(['issuing', 'confirming', 'revoking', 'redirecting'] as const)(
    '%sの間はボタンを無効にしてbusyを示す',
    (phase) => {
      const html = render(hidden, phase, phase);
      expect(html).toContain('aria-busy="true"');
      expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    },
  );

  it.each([
    [
      'issue-kept',
      '再発行は行われませんでした。表示中のコードは、まだ使えます。',
    ],
    [
      'issue-hidden',
      'コードが発行された可能性がありますが、この画面では表示できません。使う場合は「コードを再発行」を押してください。',
    ],
    [
      'issue-not-issued',
      'コードを発行できませんでした。もう一度お試しください。',
    ],
    [
      'issue-unconfirmed',
      'コードを発行できたか確認できませんでした。使う場合は、もう一度発行してください。',
    ],
    [
      'copy-failed',
      'コピーできませんでした。コードを選択して、手動でコピーしてください。',
    ],
    [
      'session-unavailable',
      '現在、操作を受け付けられません。時間をおいて、もう一度お試しください。',
    ],
    [
      'rejected',
      '操作を受け付けられませんでした。ページを再読み込みしてから、もう一度お試しください。',
    ],
    [
      'rate-limited',
      '操作の回数が上限に達しました。60秒ほど待ってから、もう一度お試しください。',
    ],
  ] as const)('%sを警告として控えめに通知する', (notice, message) => {
    const html = render(hidden, notice);
    expect(html).toContain(
      `<p role="alert" aria-live="polite" aria-atomic="true">${message}</p>`,
    );
  });

  it('取消の結果不明は「一時的」と言わず、再試行と期限の時刻を示す', () => {
    const html = render(hidden, 'revoke-unknown');
    const message = html.match(/<p role="alert"[^>]*>([^<]*)<\/p>/)?.[1];
    expect(message).toBe(
      '取り消せたか確認できませんでした。もう一度「コードを取り消す」を押してください。続く場合は、時間をおいてお試しください。このコードは2026/12/18 10:10を過ぎると使えなくなります。',
    );
    expect(message).not.toContain('一時的');
  });

  it.each([
    [
      'revoked',
      { kind: 'inactive' },
      'コードを取り消しました。このコードはもう使えません。',
    ],
    [
      'already-inactive',
      { kind: 'inactive' },
      'このコードは、すでに使えない状態でした。',
    ],
    [
      'expired',
      { kind: 'inactive' },
      'コードの有効期限が切れました。必要なら、新しいコードを発行してください。',
    ],
    [
      'stale',
      { kind: 'consumed' },
      '表示していたコードは使えなくなったため、表示を消しました。',
    ],
    ['copied', shown, 'コピーしました。'],
  ] as const)('%sを状態として通知する', (notice, display, message) => {
    expect(render(display, notice)).toContain(
      `<p role="status" aria-live="polite" aria-atomic="true">${message}</p>`,
    );
  });
});
