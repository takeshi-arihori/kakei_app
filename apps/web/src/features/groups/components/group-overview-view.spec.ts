import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  initialCodeEntryState,
  type CodeEntryForm,
  type CodeEntryViewState,
} from '../code-entry-state';
import type { GroupOverview } from '../graphql/group-overview-response';
import type {
  CancelDialogState,
  OwnerInvitationViewState,
} from '../owner-invitation-state';
import { GroupOverviewView } from './group-overview-view';

type ShownState = OwnerInvitationViewState & { overview: GroupOverview };
const invitation = {
  invitationId: 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  invitedAt: '2026-12-20T01:02:03.004Z',
  expiresAt: '2026-12-27T01:02:03.004Z',
};
const overview: GroupOverview = {
  groupId: '11111111-1111-4111-8111-111111111111',
  version: 3,
  lifecycle: 'ACTIVE',
  myRole: 'OWNER',
  activeParticipantCount: 2,
  createdAt: '2026-11-20T01:02:03.004Z',
  joinedAt: '2026-11-21T00:30:00.000Z',
  deleteEligibleAt: null,
  pendingInvitations: {
    items: [
      invitation,
      { ...invitation, invitationId: 'cd34ab12-5e6f-4a7b-8c9d-0e1f2a3b4c5d' },
    ],
    hasMore: false,
  },
};
const render = (
  state: Partial<ShownState> = {},
  codeEntry: CodeEntryViewState = initialCodeEntryState,
) => {
  const html = renderToStaticMarkup(
    createElement(GroupOverviewView, {
      state: {
        overview,
        dialog: null,
        refresh: 'idle',
        redirecting: false,
        notice: 'none',
        ...state,
      },
      onOpen: () => {},
      onSubmit: () => {},
      onDismiss: () => {},
      codeEntry: {
        state: codeEntry,
        onOpen: () => {},
        onChange: () => {},
        onSubmit: () => {},
        onDismiss: () => {},
        onReload: () => {},
      },
    }),
  );
  return { html, text: html.replace(/<[^>]*>/g, '') };
};
const dialog = (state: Partial<CancelDialogState> = {}): CancelDialogState => ({
  target: {
    groupId: overview.groupId,
    invitationId: invitation.invitationId,
    expiresAt: invitation.expiresAt,
    expectedVersion: 3,
  },
  phase: 'confirming',
  problem: 'none',
  uncertain: false,
  ...state,
});

describe('Group概要の表示', () => {
  it('要約を一覧と同じ文言・書式で示す', () => {
    const { html } = render();
    expect(html).toContain('<dt>状態</dt><dd>利用中</dd>');
    expect(html).toContain('<dt>あなたの役割</dt><dd>オーナー</dd>');
    expect(html).toContain('<dt>参加人数</dt><dd>2人</dd>');
    expect(html).toContain(
      '<dt>作成した日時</dt><dd><time dateTime="2026-11-20T01:02:03.004Z">2026/11/20 10:02</time></dd>',
    );
    expect(html).toContain('>2026/11/21 09:30</time>');
    expect(html).not.toContain('削除できる日時');
  });

  it('Archivedでは削除できる日時を示す', () => {
    expect(
      render({
        overview: {
          ...overview,
          lifecycle: 'ARCHIVED',
          deleteEligibleAt: '2027-11-20T00:00:00.000Z',
          pendingInvitations: null,
        },
      }).html,
    ).toContain(
      '<dt>削除できる日時</dt><dd><time dateTime="2027-11-20T00:00:00.000Z">2027/11/20 09:00</time></dd>',
    );
  });

  it('招待ごとに照合番号・招待日時・期限と、どの招待かが分かる取消ボタンを示す', () => {
    const { html, text } = render();
    expect(html.match(/<li/g)).toHaveLength(2);
    expect(text.indexOf('AB12-CD34')).toBeLessThan(text.indexOf('CD34-AB12'));
    expect(html).toContain('>2026/12/20 10:02</time>');
    expect(html).toContain('>2026/12/27 10:02</time>');
    expect(html).toMatch(
      /<button type="button"[^>]*aria-describedby="invitation-ab12cd34[^"]*">招待を取り消す<\/button>/,
    );
    expect(html).toMatch(/id="invitation-ab12cd34[^"]*"[^>]*>[^<]*照合番号/);
    // 全体のIDは文字として見せない。
    expect(text).not.toContain(invitation.invitationId);
    expect(html).not.toContain('<dialog');
  });

  it('一覧がnull（Owner以外・Active以外）なら、節も取消も出さない', () => {
    const { html, text } = render({
      overview: {
        ...overview,
        myRole: 'PARTICIPANT',
        pendingInvitations: null,
      },
    });
    expect(text).toContain('参加者');
    expect(text).not.toContain('返事待ちの招待');
    expect(html).not.toContain('<button');
  });

  it('空の一覧と、20件を超える一覧を案内する', () => {
    const list = (items: (typeof invitation)[], hasMore: boolean) =>
      render({
        overview: { ...overview, pendingInvitations: { items, hasMore } },
      });
    const empty = list([], false);
    expect(empty.text).toContain('返事待ちの招待はありません。');
    expect(empty.html).not.toContain('<ol');
    expect(empty.text).not.toContain('20件まで');
    expect(list([invitation], true).text).toContain(
      '新しい順に20件まで表示しています。',
    );
  });

  it('取り直し中と移動中は、新しい取消を押せない', () => {
    for (const state of [
      { refresh: 'running' },
      { redirecting: true },
    ] as const) {
      const { html } = render(state);
      expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
      expect(html).toContain('aria-busy="true"');
    }
  });
});

describe('取消の結果の案内', () => {
  it.each([
    ['canceled', 'status', '招待を取り消しました。'],
    [
      'conflict',
      'alert',
      'グループの状態が変わったため、取り消しませんでした。',
    ],
    ['not-found', 'alert', 'この招待は取り消せませんでした。'],
    ['rejected', 'alert', '取り消しを受け付けられませんでした。'],
    [
      'maybe-canceled',
      'alert',
      'この招待は、すでに取り消されている可能性があります。',
    ],
  ] as const)('%sを%sとして伝える', (notice, role, message) => {
    const { html } = render({ notice });
    expect(html).toMatch(new RegExp(`<p role="${role}"[^>]*>${message}`));
  });

  it('取り直しの失敗を、取消の結果と区別して伝える', () => {
    const { text } = render({ notice: 'canceled', refresh: 'failed' });
    expect(text).toContain('招待を取り消しました。');
    expect(text).toContain('最新の状態を取得できませんでした。');
    expect(render({ notice: 'canceled' }).text).not.toContain(
      '最新の状態を取得できませんでした。',
    );
  });
});

describe('取消の確認dialog', () => {
  it('対象の照合番号と期限、影響、元に戻せないことを示す', () => {
    const { html, text } = render({ dialog: dialog() });
    expect(html).toMatch(
      /<dialog[^>]*aria-labelledby="cancel-invitation-heading"/,
    );
    const body = html.slice(html.indexOf('<dialog'));
    expect(body).toContain('AB12-CD34');
    expect(body).toContain('>2026/12/27 10:02</time>');
    expect(text).toContain('相手はこの招待で参加できなくなります');
    expect(text).toContain('元には戻せません');
    expect(body).toMatch(/<button type="button"[^>]*>招待を取り消す<\/button>/);
    expect(body).toMatch(/<button type="button"[^>]*>やめる<\/button>/);
  });

  it('送信中は2つのボタンを無効にして進行を伝える', () => {
    const { html } = render({ dialog: dialog({ phase: 'submitting' }) });
    const body = html.slice(html.indexOf('<dialog'));
    expect(body.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    expect(body).toContain('招待を取り消しています。');
  });

  it.each([
    ['unknown', '取り消せたか確認できませんでした。'],
    ['session-unavailable', 'まだ取り消していません。'],
    ['rate-limited', '60秒ほど待ってから'],
  ] as const)('%sでは警告と再試行を示す', (problem, message) => {
    const { html } = render({
      dialog: dialog({
        phase: 'retry',
        problem,
        uncertain: problem === 'unknown',
      }),
    });
    const body = html.slice(html.indexOf('<dialog'));
    expect(body).toMatch(
      new RegExp(`<p role="alert"[^>]*>[^<]*${message}[^<]*</p>`),
    );
    expect(body).toMatch(/<button type="button"[^>]*>もう一度試す<\/button>/);
  });

  it('結果不明の後に未送信で止まっても「まだ取り消していません」とは言わない', () => {
    const { text } = render({
      dialog: dialog({
        phase: 'retry',
        problem: 'session-unavailable',
        uncertain: true,
      }),
    });
    expect(text).not.toContain('まだ取り消していません');
    expect(text).toContain('取り消せたか確認できていません。');
  });
});

const code = `${'aB3-_'.repeat(8)}xyA`;
const entry = (
  state: Partial<CodeEntryForm> = {},
  shown: Partial<ShownState> = {},
) => {
  const { html } = render(shown, {
    notice: 'none',
    dialog: {
      phase: 'editing',
      code: '',
      touched: false,
      fieldError: 'none',
      problem: 'none',
      request: null,
      uncertain: false,
      abandoned: false,
      ...state,
    },
  });
  const body = html.slice(html.indexOf('<dialog'));
  return { body, text: body.replace(/<[^>]*>/g, '') };
};
const input = (body: string) => /<input[^>]*>/.exec(body)?.[0] ?? '';

describe('コード入力の入口', () => {
  it('一覧を見られるOwnerだけに出し、招待が空でも出す', () => {
    const items = { items: [], hasMore: false };
    expect(
      render({ overview: { ...overview, pendingInvitations: items } }).html,
    ).toMatch(/<button type="button"[^>]*>招待コードを入力<\/button>/);
    expect(
      render({ overview: { ...overview, pendingInvitations: null } }).text,
    ).not.toContain('招待コードを入力');
  });

  it.each([
    ['maybe-invited', '招待がすでに作成されている可能性があります。'],
    ['not-invitable', 'このグループでは、いま招待できません。'],
  ] as const)('閉じた後の%sを警告として伝える', (notice, message) => {
    expect(render({}, { dialog: null, notice }).html).toMatch(
      new RegExp(`<p role="alert"[^>]*>${message}`),
    );
  });
});

describe('コード入力のdialog', () => {
  it('可視LabelとURLへ出ない入力欄を示し、Browserの補完と補正を止める', () => {
    const { body } = entry();
    expect(body).toMatch(
      /<label for="recipient-code-input">招待コード<\/label>/,
    );
    expect(input(body)).toContain('id="recipient-code-input"');
    expect(input(body)).toContain('autoComplete="off"');
    expect(input(body)).toContain('autoCapitalize="none"');
    expect(input(body)).toContain('autoCorrect="off"');
    expect(input(body)).toContain('spellCheck="false"');
    expect(input(body)).not.toMatch(/ name=| aria-invalid="true"/);
    expect(body).toMatch(/<form noValidate=""/);
    expect(body).toMatch(/<button type="submit"[^>]*>招待する<\/button>/);
    expect(body).toMatch(/<button type="button"[^>]*>やめる<\/button>/);
  });

  it.each([
    ['empty', '招待コードを入力してください。'],
    ['malformed', '招待コードの形式が正しくありません。'],
  ] as const)(
    '%sを、項目の直下と上部の要約に示し、入力欄へ結び付ける',
    (fieldError, message) => {
      const { body, text } = entry({ fieldError, problem: 'invalid-input' });
      expect(text).toContain('入力内容を確かめてください。');
      expect(body).toMatch(
        new RegExp(`<p id="recipient-code-error"[^>]*>${message}`),
      );
      expect(input(body)).toContain('aria-invalid="true"');
      expect(input(body)).toMatch(
        /aria-describedby="[^"]*recipient-code-error[^"]*"/,
      );
    },
  );

  it.each([
    ['conflict', 'コードはまだ使われていません。'],
    ['not-found', '今のグループや相手の状態では招待できない可能性があります。'],
    ['rejected', '招待を受け付けられませんでした。'],
    ['rate-limited', '60秒ほど待ってから'],
    ['session-unavailable', 'まだ招待していません。'],
    ['maybe-invited', '招待がすでに作成されている可能性があります。'],
  ] as const)(
    '%sを要約に警告として示し、入力とコードを残す',
    (problem, message) => {
      const { body } = entry({ code, problem });
      const alert = /<p role="alert"[^>]*>([^<]*)<\/p>/.exec(body)?.[1];
      expect(alert).toContain(message);
      expect(alert).not.toContain(code);
      expect(input(body)).toContain(`value="${code}"`);
      expect(input(body)).not.toContain('readOnly');
    },
  );

  it('取り直しの間は送れず、失敗したら取り直すボタンを示す', () => {
    const running = entry({ code }, { refresh: 'running' });
    expect(running.body).toMatch(/<button type="submit" disabled=""/);
    expect(running.text).toContain('グループの最新の状態を確認しています。');
    expect(input(running.body)).not.toContain('readOnly');
    const failed = entry({ code }, { refresh: 'failed' });
    expect(failed.body).toMatch(/<button type="submit" disabled=""/);
    expect(failed.text).toContain('最新の状態を確認できませんでした。');
    expect(failed.body).toMatch(
      /<button type="button"[^>]*>もう一度確認する<\/button>/,
    );
  });

  it('送信中は入力とボタンを無効にして進行を伝える', () => {
    const { body, text } = entry({ code, phase: 'submitting' });
    expect(input(body)).toContain('readOnly=""');
    expect(body.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    expect(text).toContain('招待しています。');
  });

  it('結果不明では入力を固定し、概要の取り直し中でも再試行できる', () => {
    const { body, text } = entry(
      { code, phase: 'retry', problem: 'unknown', uncertain: true },
      { refresh: 'running' },
    );
    expect(input(body)).toContain('readOnly=""');
    expect(text).toContain('招待できたか確認できませんでした。');
    expect(body).toMatch(/<button type="submit">もう一度試す<\/button>/);
  });

  it.each(['rate-limited', 'session-unavailable'] as const)(
    '結果不明の後に%sで止まっても「まだ招待していません」とは言わない',
    (problem) => {
      const { text } = entry({ phase: 'retry', problem, uncertain: true });
      expect(text).not.toContain('まだ招待していません');
      expect(text).toContain('招待できたか確認できていません。');
    },
  );

  it('成功後は照合番号と伝え方だけを示し、入力欄を残さない', () => {
    const { html } = render(
      {},
      {
        notice: 'none',
        dialog: { phase: 'done', invitationId: invitation.invitationId },
      },
    );
    const body = html.slice(html.indexOf('<dialog'));
    expect(body).toMatch(/<h2[^>]*>招待しました<\/h2>/);
    expect(body).toContain('AB12-CD34');
    expect(body).not.toContain(invitation.invitationId);
    expect(body).toContain('この番号を相手に伝えてください。');
    expect(body).not.toContain('<input');
    expect(body).toMatch(/<button type="button"[^>]*>閉じる<\/button>/);
  });
});
