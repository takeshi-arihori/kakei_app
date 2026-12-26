import { describe, expect, it, vi } from 'vitest';
import type { GroupOverviewClient } from './graphql/group-overview-client';
import type {
  CanceledInvitation,
  GroupOverview,
  GroupOverviewResult,
} from './graphql/group-overview-response';
import {
  OwnerInvitationController,
  type OwnerInvitationDependencies,
} from './owner-invitation-controller';

const groupId = '11111111-1111-4111-8111-111111111111';
const invitationId = 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const otherId = 'cd34ab12-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const item = (id: string) => ({
  invitationId: id,
  invitedAt: '2026-12-20T01:02:03.004Z',
  expiresAt: '2026-12-27T01:02:03.004Z',
});
const at = (version: number, ids: string[]): GroupOverview => ({
  groupId,
  version,
  lifecycle: 'ACTIVE',
  myRole: 'OWNER',
  activeParticipantCount: 1,
  createdAt: '2026-11-20T01:02:03.004Z',
  joinedAt: '2026-11-20T01:02:03.004Z',
  deleteEligibleAt: null,
  pendingInvitations: { items: ids.map(item), hasMore: false },
});
const session = {
  status: 'ok',
  value: { csrfToken: 'synthetic-csrf', expiresAt: 1 },
} as const;
const canceled = { status: 'ok', value: { groupId, invitationId } } as const;
const unavailable = { status: 'unavailable' } as const;
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
type Session = Awaited<
  ReturnType<OwnerInvitationDependencies['inspectSession']>
>;
const setup = (
  results: GroupOverviewResult<CanceledInvitation>[],
  loads: GroupOverviewResult<GroupOverview>[] = [],
  sessions: Session[] = [],
) => {
  let ids = 0;
  const cancelInvitation = vi.fn<GroupOverviewClient['cancelInvitation']>(
    async () => results.shift() ?? unavailable,
  );
  const load = vi.fn<GroupOverviewClient['load']>(
    async () => loads.shift() ?? { status: 'ok', value: at(4, [otherId]) },
  );
  const dependencies = {
    inspectSession: vi.fn(async () => sessions.shift() ?? session),
    client: { cancelInvitation, load },
    newOperationId: vi.fn(() => `operation-${++ids}`),
    onOutdated: vi.fn(),
    onAuthenticationRequired: vi.fn(),
  } satisfies OwnerInvitationDependencies;
  const controller = new OwnerInvitationController(
    at(3, [invitationId, otherId]),
    dependencies,
  );
  return { controller, dependencies, cancelInvitation, load };
};
const request = (operationId: string, expectedVersion: number, id: string) => [
  { groupId, invitationId: id, expectedVersion, operationId },
  'synthetic-csrf',
];

describe('Ownerの招待取消Controller', () => {
  it('確認を開くだけでは何も送らず、操作IDも作らない', async () => {
    const { controller, dependencies, cancelInvitation } = setup([]);
    controller.open(invitationId);
    await controller.dismiss();
    expect(controller.getSnapshot().dialog).toBeNull();
    expect(dependencies.newOperationId).not.toHaveBeenCalled();
    expect(dependencies.inspectSession).not.toHaveBeenCalled();
    expect(cancelInvitation).not.toHaveBeenCalled();
    expect(dependencies.client.load).not.toHaveBeenCalled();
  });

  it('確定で1回だけ送り、成功後に1回だけ取り直す', async () => {
    const { controller, cancelInvitation, load } = setup([canceled]);
    controller.open(invitationId);
    await controller.submit();
    expect(cancelInvitation.mock.calls).toEqual([
      request('operation-1', 3, invitationId),
    ]);
    expect(load.mock.calls).toEqual([[groupId]]);
    expect(controller.getSnapshot()).toMatchObject({
      overview: { version: 4 },
      dialog: null,
      notice: 'canceled',
      refresh: 'idle',
    });
  });

  it('送信中の押下とCancelを受け付けない', async () => {
    const { controller, cancelInvitation } = setup([]);
    const pending = deferred<GroupOverviewResult<CanceledInvitation>>();
    cancelInvitation.mockReturnValueOnce(pending.promise);
    controller.open(invitationId);
    const submitted = controller.submit();
    await vi.waitFor(() => expect(cancelInvitation).toHaveBeenCalledTimes(1));
    await controller.submit();
    await controller.dismiss();
    expect(controller.getSnapshot().dialog?.phase).toBe('submitting');
    pending.resolve(canceled);
    await submitted;
    expect(cancelInvitation).toHaveBeenCalledTimes(1);
  });

  it('結果不明では取り直した版を使わず、最初の入力と同じ操作IDで再送する', async () => {
    const { controller, cancelInvitation, load } = setup([
      unavailable,
      unavailable,
      canceled,
    ]);
    controller.open(invitationId);
    await controller.submit();
    expect(controller.getSnapshot()).toMatchObject({
      overview: { version: 4 },
      dialog: { phase: 'retry', problem: 'unknown' },
    });
    await controller.submit();
    await controller.submit();
    expect(cancelInvitation.mock.calls).toEqual(
      Array(3).fill(request('operation-1', 3, invitationId)),
    );
    expect(load).toHaveBeenCalledTimes(3);
    expect(controller.getSnapshot().notice).toBe('canceled');
  });

  it.each([
    ['成功', canceled, 'canceled'],
    ['CONFLICT', { status: 'conflict' }, 'conflict'],
    ['NOT_FOUND', { status: 'not-found' }, 'not-found'],
  ] as const)(
    '%sの後は取り直し、次の取消に新しい操作IDと取り直した版を使う',
    async (_, result, notice) => {
      const { controller, cancelInvitation, load } = setup([result]);
      controller.open(invitationId);
      await controller.submit();
      expect(controller.getSnapshot().notice).toBe(notice);
      expect(load).toHaveBeenCalledTimes(1);
      controller.open(otherId);
      await controller.submit();
      expect(cancelInvitation.mock.calls[1]).toEqual(
        request('operation-2', 4, otherId),
      );
    },
  );

  it('結果不明の後にCancelすると操作IDを捨てて取り直し、次は新しい操作IDで送る', async () => {
    const { controller, cancelInvitation, load } = setup([unavailable]);
    controller.open(invitationId);
    await controller.submit();
    await controller.dismiss();
    expect(load).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot()).toMatchObject({
      dialog: null,
      notice: 'maybe-canceled',
    });
    controller.open(otherId);
    await controller.submit();
    expect(cancelInvitation.mock.calls[1]).toEqual(
      request('operation-2', 4, otherId),
    );
  });

  it.each(['rejected', 'invalid-input', 'operation-mismatch'] as const)(
    '%sは確定Errorとして操作IDを捨て、取り直さない',
    async (status) => {
      const { controller, cancelInvitation, load } = setup([{ status }]);
      controller.open(invitationId);
      await controller.submit();
      expect(controller.getSnapshot().notice).toBe('rejected');
      expect(load).not.toHaveBeenCalled();
      controller.open(invitationId);
      await controller.submit();
      expect(cancelInvitation.mock.calls[1]).toEqual(
        request('operation-2', 3, invitationId),
      );
    },
  );

  it('結果不明の後の再試行が拒否されたら、可能性を案内して取り直す', async () => {
    const { controller, load } = setup([unavailable, { status: 'rejected' }]);
    controller.open(invitationId);
    await controller.submit();
    await controller.submit();
    expect(controller.getSnapshot().notice).toBe('maybe-canceled');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['session-unavailable', { status: 'unavailable' }],
    ['rate-limited', { status: 'limited', retryAt: 1 }],
  ] as const)(
    'CSRF Tokenを得られない（%s）なら送らず、同じ操作IDで再試行できる',
    async (problem, inspected) => {
      const { controller, cancelInvitation, dependencies, load } = setup(
        [canceled],
        [],
        [inspected],
      );
      controller.open(invitationId);
      await controller.submit();
      expect(cancelInvitation).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
      expect(controller.getSnapshot().dialog).toMatchObject({
        phase: 'retry',
        problem,
      });
      await controller.submit();
      expect(cancelInvitation.mock.calls).toEqual([
        request('operation-1', 3, invitationId),
      ]);
      expect(dependencies.newOperationId).toHaveBeenCalledTimes(1);
    },
  );

  it('未送信のままCancelすると、取り直さず操作IDを捨てる', async () => {
    const { controller, cancelInvitation, load } = setup(
      [],
      [],
      [{ status: 'unavailable' }],
    );
    controller.open(invitationId);
    await controller.submit();
    await controller.dismiss();
    expect(load).not.toHaveBeenCalled();
    controller.open(otherId);
    await controller.submit();
    expect(cancelInvitation.mock.calls[0]).toEqual(
      request('operation-2', 3, otherId),
    );
  });

  it.each([
    ['Session確認', [], [], [{ status: 'required' }]],
    ['取消', [{ status: 'authentication-required' }], [], []],
    ['取り直し', [canceled], [{ status: 'authentication-required' }], []],
  ] as const)(
    '%sが未認証ならログイン画面へ1回だけ移し、以後の操作を受け付けない',
    async (_, results, loads, sessions) => {
      const { controller, dependencies, cancelInvitation } = setup(
        [...results],
        [...loads],
        [...sessions],
      );
      controller.open(invitationId);
      await controller.submit();
      expect(dependencies.onAuthenticationRequired).toHaveBeenCalledTimes(1);
      expect(controller.getSnapshot().redirecting).toBe(true);
      controller.open(otherId);
      await controller.submit();
      expect(cancelInvitation).toHaveBeenCalledTimes(results.length);
    },
  );

  it.each(['not-found', 'invalid-input'] as const)(
    '取り直しが%sなら、表示中の概要を消す',
    async (status) => {
      const { controller } = setup([canceled], [{ status }]);
      controller.open(invitationId);
      await controller.submit();
      expect(controller.getSnapshot()).toMatchObject({
        overview: null,
        notice: 'none',
      });
    },
  );

  it.each(['unavailable', 'rejected'] as const)(
    '取り直しの失敗（%s）では結果の案内を残し、古い概要であることを伝える',
    async (status) => {
      const { controller } = setup([canceled], [{ status }]);
      controller.open(invitationId);
      await controller.submit();
      expect(controller.getSnapshot()).toMatchObject({
        overview: { version: 3 },
        notice: 'canceled',
        refresh: 'failed',
      });
    },
  );

  it('再試行に追い越された古い取り直しの結果を捨てる', async () => {
    const { controller, load } = setup([unavailable, canceled]);
    const stale = deferred<GroupOverviewResult<GroupOverview>>();
    load.mockReturnValueOnce(stale.promise);
    controller.open(invitationId);
    const first = controller.submit();
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await controller.submit();
    expect(controller.getSnapshot().overview?.version).toBe(4);
    stale.resolve({ status: 'ok', value: at(3, [invitationId, otherId]) });
    await first;
    expect(controller.getSnapshot()).toMatchObject({
      overview: { version: 4 },
      refresh: 'idle',
      notice: 'canceled',
    });
  });

  it('概要が古くなったことを取り直しの前に伝え、送っていなければ伝えない', async () => {
    const { controller, dependencies, load } = setup(
      [unavailable],
      [unavailable],
      [{ status: 'unavailable' }],
    );
    controller.open(invitationId);
    await controller.submit();
    expect(dependencies.onOutdated).not.toHaveBeenCalled();
    await controller.submit();
    expect(dependencies.onOutdated).toHaveBeenCalledTimes(1);
    expect(dependencies.onOutdated.mock.invocationCallOrder[0]).toBeLessThan(
      load.mock.invocationCallOrder[0],
    );
  });

  it('古い概要で表示し直したときは取り直し、確認中と移動中は取り直さない', async () => {
    const { controller, load } = setup(
      [],
      [],
      [session, { status: 'required' }],
    );
    await controller.revalidate();
    expect(load).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().overview?.version).toBe(4);
    controller.open(otherId);
    await controller.revalidate();
    expect(load).toHaveBeenCalledTimes(1);
    await controller.submit();
    expect(load).toHaveBeenCalledTimes(2);
    await controller.submit();
    expect(controller.getSnapshot().redirecting).toBe(true);
    await controller.revalidate();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('コード入力から使われても、取消の案内だけを消し、ログイン画面への移動中は取り直さない', async () => {
    const { controller, dependencies, load } = setup([canceled]);
    controller.open(invitationId);
    await controller.submit();
    expect(controller.getSnapshot().notice).toBe('canceled');
    controller.clearNotice();
    expect(controller.getSnapshot()).toMatchObject({
      notice: 'none',
      overview: { version: 4 },
    });
    controller.requireAuthentication();
    expect(dependencies.onAuthenticationRequired).toHaveBeenCalledTimes(1);
    await controller.refresh();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('操作IDとCSRF Tokenを表示状態へ入れない', async () => {
    const { controller } = setup([unavailable]);
    controller.open(invitationId);
    await controller.submit();
    const state = JSON.stringify(controller.getSnapshot());
    expect(state).not.toContain('operation-1');
    expect(state).not.toContain('synthetic-csrf');
  });
});
