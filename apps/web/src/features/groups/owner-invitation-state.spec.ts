import { describe, expect, it } from 'vitest';
import type { GroupOverview } from './graphql/group-overview-response';
import {
  initialOwnerInvitationState,
  transition,
  type OwnerInvitationEvent,
  type OwnerInvitationViewState,
} from './owner-invitation-state';

const first = {
  invitationId: 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  invitedAt: '2026-12-20T01:02:03.004Z',
  expiresAt: '2026-12-27T01:02:03.004Z',
};
const overview: GroupOverview = {
  groupId: '11111111-1111-4111-8111-111111111111',
  version: 3,
  lifecycle: 'ACTIVE',
  myRole: 'OWNER',
  activeParticipantCount: 1,
  createdAt: '2026-11-20T01:02:03.004Z',
  joinedAt: '2026-11-20T01:02:03.004Z',
  deleteEligibleAt: null,
  pendingInvitations: { items: [first], hasMore: false },
};
const refreshed: GroupOverview = {
  ...overview,
  version: 4,
  pendingInvitations: { items: [], hasMore: false },
};
const initial = initialOwnerInvitationState(overview);
const open = {
  type: 'cancel-opened',
  invitationId: first.invitationId,
} as const;
const run = (
  events: OwnerInvitationEvent[],
  from: OwnerInvitationViewState = initial,
) => events.reduce(transition, from);
const submit = { type: 'submitted' } as const;
const unknown = { type: 'result-unknown' } as const;
const dismiss = { type: 'dismissed' } as const;
const settled = (
  outcome: 'canceled' | 'conflict' | 'not-found' | 'rejected',
): OwnerInvitationEvent => ({ type: 'settled', outcome });

describe('Ownerの招待取消の状態遷移', () => {
  it('初期状態は概要だけを持ち、操作も案内もない', () => {
    expect(initial).toEqual({
      overview,
      dialog: null,
      refresh: 'idle',
      redirecting: false,
      notice: 'none',
    });
  });

  it('別の操作を始めたら案内だけを消し、案内がなければ同じ参照を返す', () => {
    const noticed = { ...initial, notice: 'canceled' } as const;
    expect(run([{ type: 'notice-cleared' }], noticed)).toEqual(initial);
    expect(run([{ type: 'notice-cleared' }])).toBe(initial);
  });

  it('開いた時点の版と期限を対象に固定し、前の案内を消す', () => {
    const state = run([open], { ...initial, notice: 'canceled' });
    expect(state.dialog).toEqual({
      target: {
        groupId: overview.groupId,
        invitationId: first.invitationId,
        expiresAt: first.expiresAt,
        expectedVersion: 3,
      },
      phase: 'confirming',
      problem: 'none',
      uncertain: false,
    });
    expect(state.notice).toBe('none');
  });

  it.each<[string, OwnerInvitationViewState, string]>([
    ['一覧にない招待', initial, 'ffffffff-5e6f-4a7b-8c9d-0e1f2a3b4c5d'],
    [
      '一覧を見られない概要',
      initialOwnerInvitationState({ ...overview, pendingInvitations: null }),
      first.invitationId,
    ],
    ['取り直し中', run([{ type: 'refresh-started' }]), first.invitationId],
    [
      'ログイン画面への移動中',
      run([{ type: 'authentication-required' }]),
      first.invitationId,
    ],
    ['概要が消えた後', run([{ type: 'group-gone' }]), first.invitationId],
  ])('%sでは確認を開かない', (_, state, invitationId) => {
    expect(transition(state, { type: 'cancel-opened', invitationId })).toBe(
      state,
    );
  });

  it('確認中と結果不明からだけ送信中へ進み、送信中は閉じられない', () => {
    expect(transition(initial, submit)).toBe(initial);
    const submitting = run([open, submit]);
    expect(submitting.dialog?.phase).toBe('submitting');
    expect(transition(submitting, submit)).toBe(submitting);
    expect(transition(submitting, dismiss)).toBe(submitting);
  });

  it('結果不明の後に取り直した版・一覧が変わっても、再試行の対象は変えない', () => {
    const state = run([
      open,
      submit,
      unknown,
      { type: 'refresh-started' },
      { type: 'refreshed', overview: refreshed },
    ]);
    expect(state.overview).toBe(refreshed);
    expect(state.dialog).toMatchObject({
      target: { invitationId: first.invitationId, expectedVersion: 3 },
      phase: 'retry',
      problem: 'unknown',
      uncertain: true,
    });
    expect(run([submit], state).dialog).toMatchObject({
      target: { expectedVersion: 3 },
      phase: 'submitting',
      problem: 'none',
      uncertain: true,
    });
  });

  it.each(['canceled', 'conflict', 'not-found', 'rejected'] as const)(
    '確定した%sでは確認を閉じ、結果を案内する',
    (outcome) => {
      const state = run([open, submit, settled(outcome)]);
      expect(state.dialog).toBeNull();
      expect(state.notice).toBe(outcome);
    },
  );

  it.each([
    ['canceled', 'canceled'],
    ['conflict', 'conflict'],
    ['not-found', 'not-found'],
    // 拒否された再試行は実行されていないので、最初の送信の結果は分からないままになる。
    ['rejected', 'maybe-canceled'],
  ] as const)('結果不明の後の再試行が%sなら%sを案内する', (outcome, notice) => {
    expect(run([open, submit, unknown, submit, settled(outcome)]).notice).toBe(
      notice,
    );
  });

  it('送る前に閉じれば何も案内せず、結果不明の後に閉じれば取り消された可能性を案内する', () => {
    expect(run([open, dismiss])).toEqual(initial);
    const state = run([open, submit, unknown, dismiss]);
    expect(state.dialog).toBeNull();
    expect(state.notice).toBe('maybe-canceled');
  });

  it.each(['session-unavailable', 'rate-limited'] as const)(
    '未送信（%s）は再試行でき、閉じても取り消された可能性を案内しない',
    (reason) => {
      const unsent = { type: 'not-sent', reason } as const;
      const state = run([open, submit, unsent]);
      expect(state.dialog).toMatchObject({
        phase: 'retry',
        problem: reason,
        uncertain: false,
      });
      expect(run([dismiss], state).notice).toBe('none');
      // 一度結果不明になっていれば、その後が未送信でも可能性は残る。
      expect(run([open, submit, unknown, submit, unsent, dismiss]).notice).toBe(
        'maybe-canceled',
      );
    },
  );

  it('取り直しは案内を残して概要を置き換え、失敗では古い概要を保って伝える', () => {
    const settledState = run([
      open,
      submit,
      settled('canceled'),
      { type: 'refresh-started' },
    ]);
    expect(settledState.refresh).toBe('running');
    expect(
      run([{ type: 'refreshed', overview: refreshed }], settledState),
    ).toEqual({
      overview: refreshed,
      dialog: null,
      refresh: 'idle',
      redirecting: false,
      notice: 'canceled',
    });
    const failed = run([{ type: 'refresh-failed' }], settledState);
    expect(failed).toMatchObject({
      overview,
      refresh: 'failed',
      notice: 'canceled',
    });
    expect(run([{ type: 'refresh-started' }], failed).refresh).toBe('running');
  });

  it('再試行を送ると、進行中の取り直しは打ち切った扱いにする', () => {
    expect(
      run([open, submit, unknown, { type: 'refresh-started' }, submit]).refresh,
    ).toBe('idle');
  });

  it('Groupを見られなくなったら、概要も確認も案内も残さない', () => {
    expect(run([open, submit, unknown, { type: 'group-gone' }])).toEqual({
      overview: null,
      dialog: null,
      refresh: 'idle',
      redirecting: false,
      notice: 'none',
    });
  });

  it('未認証では確認を閉じ、移動中にする', () => {
    expect(
      run([open, submit, { type: 'authentication-required' }]),
    ).toMatchObject({ dialog: null, redirecting: true, refresh: 'idle' });
  });
});
