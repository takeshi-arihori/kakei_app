import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  ExpenseCancellationDialogState,
  ExpenseCancellationViewState,
} from '../expense-cancellation-state';
import { ExpenseCancellationView } from './expense-cancellation';

type Props = ComponentProps<typeof ExpenseCancellationView>;
const idle: ExpenseCancellationViewState = {
  dialog: null,
  redirecting: false,
  notice: 'none',
};
const confirming: ExpenseCancellationDialogState = {
  expectedVersion: 1,
  reason: '',
  reasonError: undefined,
  phase: 'confirming',
  problem: 'none',
  uncertain: false,
};
const render = (override: Partial<Props> = {}) =>
  renderToStaticMarkup(
    createElement(ExpenseCancellationView, {
      expense: {
        description: '<b>合成の買い物</b>',
        amount: 2000,
        occurredOn: '2026-12-01',
      },
      canCancel: true,
      includesLeftParticipant: false,
      ready: true,
      refreshing: false,
      state: idle,
      onOpen: () => {},
      onChange: () => {},
      onSubmit: () => {},
      onDismiss: () => {},
      ...override,
    }),
  );
const renderDialog = (
  dialog: Partial<ExpenseCancellationDialogState> = {},
  override: Partial<Props> = {},
) =>
  render({
    state: { ...idle, dialog: { ...confirming, ...dialog } },
    ...override,
  });
const text = (html: string) => html.replace(/<[^>]*>/g, '');
const warning = '同じ対象者で登録し直すことはできません。';

describe('支出の取消の表示', () => {
  it('取り消せる人にだけボタンを出し、取り消せない人には何も出さない', () => {
    expect(render()).toContain('>支出を取り消す</button>');
    expect(render()).not.toContain('<dialog');
    expect(text(render({ canCancel: false }))).toBe('');
    expect(render({ canCancel: false })).not.toContain('<button');
  });

  it('確認に、対象と元に戻せないことを示し、理由は任意で参加者に見えると伝える', () => {
    const html = renderDialog();
    expect(html).toContain('<h2 id="cancel-expense-heading">');
    expect(html).toContain('<bdi>&lt;b&gt;合成の買い物&lt;/b&gt;</bdi>');
    expect(text(html)).toContain('2,000円');
    expect(text(html)).toContain('2026/12/01');
    expect(text(html)).toContain('元には戻せません。');
    expect(text(html)).toContain('「取消済み」として一覧に残ります。');
    expect(html).toContain('<summary>理由を書く（任意）</summary>');
    expect(text(html)).toContain('グループの参加者に表示されます。');
    expect(html).toContain('>支出を取り消す</button>');
    expect(html).toContain('>やめる</button>');
    expect(text(html)).not.toMatch(/登録した人|登録者|オーナー/);
  });

  it('退出した人を含むときだけ、同じ対象者で登録し直せないと警告する', () => {
    const html = renderDialog({}, { includesLeftParticipant: true });
    expect(text(html)).toContain('退出した人が含まれています。');
    expect(text(html)).toContain(warning);
    expect(text(renderDialog())).not.toContain(warning);
  });

  it('理由を書いた後に欄を閉じても、送る理由があると分かる', () => {
    expect(renderDialog({ reason: '合成の理由' })).toContain(
      '<summary>理由（入力済み）</summary>',
    );
    expect(renderDialog({ reason: ' 　' })).toContain(
      '<summary>理由を書く（任意）</summary>',
    );
  });

  it.each([
    ['too-long', '50文字以内で入力してください。'],
    ['forbidden', '使えない文字が含まれています。'],
  ] as const)('理由の誤り%sを欄に結び付けて示す', (reasonError, message) => {
    const html = renderDialog({ reasonError });
    expect(html).toMatch(/<input[^>]*aria-invalid="true"/);
    expect(html).toMatch(
      /<input[^>]*aria-describedby="[^"]*cancel-reason-error/,
    );
    expect(text(html)).toContain(message);
  });

  it('送信中は、理由の欄とボタンを使えなくして状態を伝える', () => {
    const html = renderDialog({ phase: 'submitting' });
    expect(html).toContain('<p role="status">支出を取り消しています。</p>');
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    expect(html).toMatch(/<input[^>]*readOnly=""/);
    expect(html).toContain('aria-busy="true"');
  });

  it('結果不明なら「取り消していない」と言わず、再試行と最新の確認だけを選べる', () => {
    const html = renderDialog({
      phase: 'retry',
      problem: 'unknown',
      uncertain: true,
    });
    expect(html).toMatch(/role="alert">取り消せたか確認できませんでした。/);
    expect(text(html)).not.toContain('まだ取り消していません。');
    expect(html).toContain('>もう一度試す</button>');
    expect(html).toContain('>やめて最新を確認する</button>');
    expect(html).toMatch(/<input[^>]*readOnly=""/);
  });

  it.each(['rate-limited', 'session-unavailable'] as const)(
    '送る前に%sで止まったら、前の送信の結果が分かるかで案内を分ける',
    (problem) => {
      const fresh = renderDialog({ phase: 'retry', problem });
      expect(text(fresh)).toContain('まだ取り消していません。');
      expect(fresh).not.toMatch(/<input[^>]*readOnly/);
      expect(fresh).toContain('>やめる</button>');
      const uncertain = renderDialog({
        phase: 'retry',
        problem,
        uncertain: true,
      });
      expect(text(uncertain)).toContain('取り消せたか確認できていません。');
      expect(text(uncertain)).not.toContain('まだ取り消していません。');
    },
  );

  it.each([
    ['cancelled', 'status', '支出を取り消しました。'],
    ['conflict', 'alert', 'この支出は先に変更されていたため、'],
    ['not-found', 'alert', 'この支出を取り消せませんでした。'],
    ['rejected', 'alert', '取り消しを受け付けられませんでした。'],
    ['maybe-cancelled', 'alert', 'すでに取り消されている可能性があります。'],
  ] as const)('結果%sを%sで伝える', (notice, role, message) => {
    const html = render({ state: { ...idle, notice } });
    expect(html).toMatch(new RegExp(`role="${role}"[^>]*>[^<]*${message}`));
    // 取消の後はボタンが消えても、結果の案内は残す。
    const gone = render({ state: { ...idle, notice }, canCancel: false });
    expect(gone).toContain(message);
    expect(gone).not.toContain('<button');
    expect(text(html)).not.toMatch(/登録した人|登録者|オーナー|権限/);
  });

  it('画面の準備が終わるまで、読み直している間、ログイン画面へ移る間は、新しい取消を始められない', () => {
    expect(render()).not.toContain('disabled');
    expect(render({ ready: false })).toMatch(/<button[^>]*disabled=""/);
    const refreshing = render({ refreshing: true });
    expect(refreshing).toMatch(/<button[^>]*disabled=""/);
    expect(text(refreshing)).toContain('最新の状態を読み込んでいます。');
    expect(render({ state: { ...idle, redirecting: true } })).toMatch(
      /<button[^>]*disabled=""/,
    );
  });
});
