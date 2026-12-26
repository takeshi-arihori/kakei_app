import { describe, expect, it } from 'vitest';
import {
  initialPendingInvitationState,
  transition,
  type PendingInvitationEvent,
  type PendingInvitationViewState,
} from './pending-invitation-state';

const invitation = {
  invitationId: 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  groupId: '11111111-1111-4111-8111-111111111111',
  groupVersion: 3,
  invitedAt: '2026-12-20T01:02:03.004Z',
  expiresAt: '2026-12-27T01:02:03.004Z',
  activeParticipantCount: 2,
};
const other = {
  ...invitation,
  invitationId: 'cd34ab12-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  groupId: '22222222-2222-4222-8222-222222222222',
};
const list = { items: [invitation, other], hasMore: false };
const initial = initialPendingInvitationState({ status: 'ok', value: list });
const opened: PendingInvitationEvent = {
  type: 'accept-opened',
  invitationId: invitation.invitationId,
};
const run = (
  events: PendingInvitationEvent[],
  state: PendingInvitationViewState = initial,
) => events.reduce(transition, state);

describe('届いている招待と受諾の状態遷移', () => {
  it.each([
    ['unavailable', 'failed'],
    ['rejected', 'failed'],
    ['rate-limited', 'rate-limited'],
  ] as const)(
    '最初の取得が%sなら、空の一覧と区別できる状態から始める',
    (status, refresh) => {
      expect(initialPendingInvitationState({ status })).toMatchObject({
        list: null,
        refresh,
        notice: 'none',
      });
    },
  );

  it('確認を開いた時点の招待と版を対象に固定し、取り直しても変えない', () => {
    const state = run([
      opened,
      { type: 'submitted' },
      { type: 'result-unknown' },
      { type: 'refresh-started' },
      {
        type: 'refreshed',
        list: { items: [{ ...invitation, groupVersion: 9 }], hasMore: false },
      },
    ]);
    expect(state.list?.items[0].groupVersion).toBe(9);
    expect(state.dialog).toEqual({
      target: {
        groupId: invitation.groupId,
        invitationId: invitation.invitationId,
        expectedVersion: 3,
      },
      phase: 'retry',
      problem: 'unknown',
      uncertain: true,
    });
  });

  it('一覧にない招待・確認中・取り直し中・移動中は、確認を開かない', () => {
    const unknownId = { ...opened, invitationId: 'none' } as const;
    expect(run([unknownId])).toBe(initial);
    for (const before of [
      [opened],
      [{ type: 'refresh-started' }],
      [{ type: 'authentication-required' }],
    ] as PendingInvitationEvent[][]) {
      const state = run(before);
      expect(transition(state, opened)).toBe(state);
    }
  });

  it('参加したら、同じGroupの招待だけを一覧から消す', () => {
    const state = run([
      opened,
      { type: 'submitted' },
      { type: 'settled', outcome: 'accepted' },
    ]);
    expect(state).toMatchObject({
      list: { items: [other], hasMore: false },
      dialog: null,
      notice: 'accepted',
    });
  });

  it.each(['conflict', 'not-found', 'rejected'] as const)(
    '%sでは一覧を推測で変えずに案内する',
    (outcome) => {
      const state = run([
        opened,
        { type: 'submitted' },
        { type: 'settled', outcome },
      ]);
      expect(state.list).toBe(list);
      expect(state).toMatchObject({ dialog: null, notice: outcome });
    },
  );

  it.each([
    ['拒否', [{ type: 'submitted' }, { type: 'settled', outcome: 'rejected' }]],
    ['やめる', [{ type: 'dismissed' }]],
  ] as [string, PendingInvitationEvent[]][])(
    '結果不明の後の%sでは、参加した可能性を案内する',
    (_, events) => {
      const state = run([
        opened,
        { type: 'submitted' },
        { type: 'result-unknown' },
        ...events,
      ]);
      expect(state).toMatchObject({ dialog: null, notice: 'maybe-accepted' });
    },
  );

  it('結果不明の後に送る前で止まっても、結果不明であることを忘れない', () => {
    expect(
      run([
        opened,
        { type: 'submitted' },
        { type: 'result-unknown' },
        { type: 'submitted' },
        { type: 'not-sent', reason: 'rate-limited' },
      ]).dialog,
    ).toMatchObject({
      phase: 'retry',
      problem: 'rate-limited',
      uncertain: true,
    });
  });

  it('送信中は、やめる操作と二重の送信を受け付けない', () => {
    const state = run([opened, { type: 'submitted' }]);
    expect(transition(state, { type: 'dismissed' })).toBe(state);
    expect(transition(state, { type: 'submitted' })).toBe(state);
  });

  it('利用者が更新したときだけ、終わったことを案内する', () => {
    const refreshed = { type: 'refreshed', list } as const;
    expect(run([{ type: 'refresh-started' }, refreshed]).notice).toBe('none');
    const updating = run([
      { type: 'reload-requested' },
      { type: 'refresh-started' },
    ]);
    expect(updating).toMatchObject({ refresh: 'running', notice: 'updating' });
    expect(transition(updating, refreshed)).toMatchObject({
      refresh: 'idle',
      notice: 'updated',
    });
    expect(
      transition(updating, { type: 'refresh-failed', reason: 'rate-limited' }),
    ).toMatchObject({ list, refresh: 'rate-limited', notice: 'none' });
  });
});
