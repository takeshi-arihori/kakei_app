import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  AcceptDialogState,
  PendingInvitationViewState,
} from '../pending-invitation-state';
import { PendingInvitationPanel } from './pending-invitation-panel';

const invitation = {
  invitationId: 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  groupId: '11111111-1111-4111-8111-111111111111',
  groupVersion: 7341,
  invitedAt: '2026-12-20T01:02:03.004Z',
  expiresAt: '2026-12-27T01:02:03.004Z',
  activeParticipantCount: 2,
};
const other = {
  ...invitation,
  invitationId: 'cd34ab12-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
};
const render = (state: Partial<PendingInvitationViewState> = {}) => {
  const html = renderToStaticMarkup(
    createElement(PendingInvitationPanel, {
      state: {
        list: { items: [invitation, other], hasMore: false },
        dialog: null,
        refresh: 'idle',
        redirecting: false,
        notice: 'none',
        ...state,
      },
      onReload: () => {},
      onOpen: () => {},
      onSubmit: () => {},
      onDismiss: () => {},
    }),
  );
  return { html, text: html.replace(/<[^>]*>/g, '') };
};
const dialog = (state: Partial<AcceptDialogState> = {}): AcceptDialogState => ({
  target: {
    groupId: invitation.groupId,
    invitationId: invitation.invitationId,
    expectedVersion: 7341,
  },
  phase: 'confirming',
  problem: 'none',
  uncertain: false,
  ...state,
});
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>/g)];

describe('届いている招待の表示', () => {
  it('照合番号・招待日時・期限・参加人数を、受け取った順に示す', () => {
    const { html, text } = render();
    expect(text.indexOf('AB12-CD34')).toBeGreaterThan(-1);
    expect(text.indexOf('AB12-CD34')).toBeLessThan(text.indexOf('CD34-AB12'));
    expect(text).toContain('招待された日時2026/12/20 10:02');
    expect(text).toContain('有効期限2026/12/27 10:02');
    expect(text).toContain('参加人数2人');
    expect(html.match(/>参加する</g)).toHaveLength(2);
    expect(html).toContain(
      `aria-describedby="arrived-${invitation.invitationId}"`,
    );
  });

  it('GroupのIDと版を画面に出さず、名前がないことを説明する', () => {
    const { html, text } = render();
    expect(html).not.toContain(invitation.groupId);
    expect(html).not.toContain('7341');
    expect(text).toContain('オーナーから伝えられた照合番号');
  });

  it('0件・未取得・20件超を区別して案内する', () => {
    const empty = render({ list: { items: [], hasMore: false } }).text;
    expect(empty).toContain('届いている招待はありません。');
    const missing = render({ list: null, refresh: 'failed' }).text;
    expect(missing).not.toContain('届いている招待はありません。');
    expect(missing).toContain('届いている招待を取得できませんでした。');
    expect(
      render({ list: { items: [invitation], hasMore: true } }).text,
    ).toContain('新しい順に20件まで表示しています。');
    expect(render().text).not.toContain('20件まで');
  });

  it('上限超過では、待ってから更新するよう案内する', () => {
    const { html, text } = render({ refresh: 'rate-limited' });
    expect(html).toContain('role="alert"');
    expect(text).toContain('60秒ほど待ってから、「一覧を更新」');
  });

  it('取り直し中と移動中は、参加するボタンを無効にする', () => {
    for (const state of [
      { refresh: 'running' },
      { redirecting: true },
    ] as const)
      expect(
        buttons(render(state).html).filter(([tag]) => tag.includes('disabled')),
      ).toHaveLength(2);
  });

  it.each([
    ['conflict', 'グループの状態が変わったため、参加しませんでした。'],
    // APIは満員等も区別しないので、理由を限定しない。
    [
      'not-found',
      'この招待では参加できませんでした。参加済み、取り消し、期限切れ、満員などの可能性があります。',
    ],
    ['rejected', '参加を受け付けられませんでした。'],
    ['maybe-accepted', 'すでに参加している可能性があります。'],
  ] as const)('%sをalertで案内する', (notice, message) => {
    const { html, text } = render({ notice });
    expect(html).toMatch(/<p role="alert" aria-live="polite"/);
    expect(text).toContain(message);
  });

  it('参加した後と、参加した可能性があるときだけ、自分のグループへのLinkを出す', () => {
    const accepted = render({ notice: 'accepted' });
    expect(accepted.html).toMatch(/<p role="status" aria-live="polite"/);
    expect(accepted.text).toContain('グループに参加しました。');
    const link = 'href="/groups"';
    expect(accepted.html).toContain(link);
    expect(render({ notice: 'maybe-accepted' }).html).toContain(link);
    for (const notice of ['none', 'conflict', 'rejected', 'updated'] as const)
      expect(render({ notice }).html).not.toContain(link);
  });
});

describe('受諾の確認dialog', () => {
  it('照合番号を示し、同じ場合だけ参加するよう案内する', () => {
    const { html } = render({ dialog: dialog() });
    const shown = html.slice(html.indexOf('<dialog'));
    expect(shown).toContain('このグループに参加しますか？');
    expect(shown).toContain('AB12-CD34');
    expect(shown).toContain('同じ場合だけ');
    expect(shown).toMatch(/>参加する<\/button>/);
    expect(shown).toMatch(/>やめる<\/button>/);
  });

  it('送信中は処理中を伝え、両方のボタンを無効にする', () => {
    const { html } = render({ dialog: dialog({ phase: 'submitting' }) });
    const shown = html.slice(html.indexOf('<dialog'));
    expect(shown).toContain('aria-busy="true"');
    expect(shown).toContain('グループに参加しています。');
    expect(shown.match(/disabled=""/g)).toHaveLength(2);
  });

  it.each([
    ['unknown', true, '参加できたか確認できませんでした。'],
    ['rate-limited', false, 'まだ参加していません。操作の回数が上限'],
    ['rate-limited', true, '参加できたか確認できていません。操作の回数が上限'],
    ['session-unavailable', false, 'まだ参加していません。現在、操作を'],
    ['session-unavailable', true, '参加できたか確認できていません。現在、'],
  ] as const)(
    '確定しなかった理由（%s、結果不明=%s）を取り違えずに示す',
    (problem, uncertain, message) => {
      const { html, text } = render({
        dialog: dialog({ phase: 'retry', problem, uncertain }),
      });
      expect(html).toContain('<p role="alert">');
      expect(text).toContain(message);
      expect(html).toMatch(/>もう一度試す<\/button>/);
    },
  );
});
