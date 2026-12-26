import { describe, expect, it, vi } from 'vitest';
import type { PendingInvitationClient } from './graphql/pending-invitation-client';
import type {
  AcceptedInvitation,
  MyPendingInvitationList,
  PendingInvitationResult,
} from './graphql/pending-invitation-response';
import {
  PendingInvitationController,
  type PendingInvitationDependencies,
} from './pending-invitation-controller';

const groupId = '11111111-1111-4111-8111-111111111111';
const otherGroupId = '22222222-2222-4222-8222-222222222222';
const invitationId = 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const otherId = 'cd34ab12-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const at = (groupVersion: number, ids: string[]): MyPendingInvitationList => ({
  items: ids.map((id) => ({
    invitationId: id,
    groupId: id === invitationId ? groupId : otherGroupId,
    groupVersion,
    invitedAt: '2026-12-20T01:02:03.004Z',
    expiresAt: '2026-12-27T01:02:03.004Z',
    activeParticipantCount: 1,
  })),
  hasMore: false,
});
const session = {
  status: 'ok',
  value: { csrfToken: 'synthetic-csrf', expiresAt: 1 },
} as const;
const accepted = { status: 'ok', value: { groupId } } as const;
const unavailable = { status: 'unavailable' } as const;
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
type Session = Awaited<
  ReturnType<PendingInvitationDependencies['inspectSession']>
>;
const setup = (
  results: PendingInvitationResult<AcceptedInvitation>[],
  loads: PendingInvitationResult<MyPendingInvitationList>[] = [],
  sessions: Session[] = [],
) => {
  let ids = 0;
  const accept = vi.fn<PendingInvitationClient['accept']>(
    async () => results.shift() ?? unavailable,
  );
  const load = vi.fn<PendingInvitationClient['load']>(
    async () => loads.shift() ?? { status: 'ok', value: at(4, [otherId]) },
  );
  const dependencies = {
    inspectSession: vi.fn(async () => sessions.shift() ?? session),
    client: { accept, load },
    newOperationId: vi.fn(() => `operation-${++ids}`),
    onOutdated: vi.fn(),
    onAuthenticationRequired: vi.fn(),
  } satisfies PendingInvitationDependencies;
  const controller = new PendingInvitationController(
    { status: 'ok', value: at(3, [invitationId, otherId]) },
    dependencies,
  );
  return { controller, dependencies, accept, load };
};
const request = (operationId: string, expectedVersion: number, id: string) => [
  {
    groupId: id === invitationId ? groupId : otherGroupId,
    invitationId: id,
    expectedVersion,
    operationId,
  },
  'synthetic-csrf',
];

describe('本人の受諾Controller', () => {
  it('確認を開いて閉じるだけでは何も送らず、操作IDも作らない', async () => {
    const { controller, dependencies, accept, load } = setup([]);
    controller.open(invitationId);
    await controller.dismiss();
    expect(controller.getSnapshot()).toMatchObject({
      dialog: null,
      notice: 'none',
    });
    expect(dependencies.newOperationId).not.toHaveBeenCalled();
    expect(dependencies.inspectSession).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it('確定で1回だけ送り、成功後に1回だけ取り直す', async () => {
    const { controller, accept, load } = setup([accepted]);
    controller.open(invitationId);
    await controller.submit();
    expect(accept.mock.calls).toEqual([
      request('operation-1', 3, invitationId),
    ]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot()).toMatchObject({
      list: at(4, [otherId]),
      dialog: null,
      notice: 'accepted',
      refresh: 'idle',
    });
  });

  it('送信中の押下とCancelを受け付けない', async () => {
    const { controller, accept } = setup([]);
    const pending = deferred<PendingInvitationResult<AcceptedInvitation>>();
    accept.mockReturnValueOnce(pending.promise);
    controller.open(invitationId);
    const submitted = controller.submit();
    await vi.waitFor(() => expect(accept).toHaveBeenCalledTimes(1));
    await controller.submit();
    await controller.dismiss();
    expect(controller.getSnapshot().dialog?.phase).toBe('submitting');
    pending.resolve(accepted);
    await submitted;
    expect(accept).toHaveBeenCalledTimes(1);
  });

  it('結果不明では取り直した版を使わず、最初の入力と同じ操作IDで再送する', async () => {
    const { controller, accept, load } = setup(
      [unavailable, unavailable, accepted],
      [{ status: 'ok', value: at(9, [invitationId, otherId]) }],
    );
    controller.open(invitationId);
    await controller.submit();
    expect(controller.getSnapshot()).toMatchObject({
      list: at(9, [invitationId, otherId]),
      dialog: { phase: 'retry', problem: 'unknown' },
    });
    await controller.submit();
    await controller.submit();
    expect(accept.mock.calls).toEqual(
      Array(3).fill(request('operation-1', 3, invitationId)),
    );
    expect(load).toHaveBeenCalledTimes(3);
    expect(controller.getSnapshot().notice).toBe('accepted');
  });

  it.each([
    ['成功', accepted, 'accepted'],
    ['CONFLICT', { status: 'conflict' }, 'conflict'],
    ['NOT_FOUND', { status: 'not-found' }, 'not-found'],
  ] as const)(
    '%sの後は取り直し、次の受諾に新しい操作IDと取り直した版を使う',
    async (_, result, notice) => {
      const { controller, accept, load } = setup([result]);
      controller.open(invitationId);
      await controller.submit();
      expect(controller.getSnapshot().notice).toBe(notice);
      expect(load).toHaveBeenCalledTimes(1);
      controller.open(otherId);
      await controller.submit();
      expect(accept.mock.calls[1]).toEqual(request('operation-2', 4, otherId));
    },
  );

  it('結果不明の後にCancelすると操作IDを捨てて取り直し、次は新しい操作IDで送る', async () => {
    const { controller, accept, load } = setup([unavailable]);
    controller.open(invitationId);
    await controller.submit();
    await controller.dismiss();
    expect(load).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot()).toMatchObject({
      dialog: null,
      notice: 'maybe-accepted',
    });
    controller.open(otherId);
    await controller.submit();
    expect(accept.mock.calls[1]).toEqual(request('operation-2', 4, otherId));
  });

  it('受付の拒否は確定Errorとして操作IDを捨て、取り直さない', async () => {
    const { controller, accept, load } = setup([{ status: 'rejected' }]);
    controller.open(invitationId);
    await controller.submit();
    expect(controller.getSnapshot().notice).toBe('rejected');
    expect(load).not.toHaveBeenCalled();
    controller.open(invitationId);
    await controller.submit();
    expect(accept.mock.calls[1]).toEqual(
      request('operation-2', 3, invitationId),
    );
  });

  it('結果不明の後の再試行が拒否されたら、可能性を案内して取り直す', async () => {
    const { controller, load } = setup([unavailable, { status: 'rejected' }]);
    controller.open(invitationId);
    await controller.submit();
    await controller.submit();
    expect(controller.getSnapshot().notice).toBe('maybe-accepted');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('受諾のRATE_LIMITEDでは自動で送らず、取り直さず、同じ操作IDで再試行できる', async () => {
    const { controller, accept, load } = setup([
      { status: 'rate-limited' },
      accepted,
    ]);
    controller.open(invitationId);
    await controller.submit();
    expect(accept).toHaveBeenCalledTimes(1);
    expect(load).not.toHaveBeenCalled();
    expect(controller.getSnapshot().dialog).toMatchObject({
      phase: 'retry',
      problem: 'rate-limited',
      uncertain: false,
    });
    await controller.submit();
    expect(accept.mock.calls).toEqual(
      Array(2).fill(request('operation-1', 3, invitationId)),
    );
  });

  it.each([
    ['session-unavailable', { status: 'unavailable' }],
    ['rate-limited', { status: 'limited', retryAt: 1 }],
  ] as const)(
    'CSRF Tokenを得られない（%s）なら送らず、同じ操作IDで再試行できる',
    async (problem, inspected) => {
      const { controller, accept, dependencies, load } = setup(
        [accepted],
        [],
        [inspected],
      );
      controller.open(invitationId);
      await controller.submit();
      expect(accept).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
      expect(controller.getSnapshot().dialog).toMatchObject({
        phase: 'retry',
        problem,
      });
      await controller.submit();
      expect(accept.mock.calls).toEqual([
        request('operation-1', 3, invitationId),
      ]);
      expect(dependencies.newOperationId).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['Session確認', [], [], [{ status: 'required' }]],
    ['受諾', [{ status: 'authentication-required' }], [], []],
    ['取り直し', [accepted], [{ status: 'authentication-required' }], []],
  ] as const)(
    '%sが未認証ならログイン画面へ1回だけ移し、以後の操作を受け付けない',
    async (_, results, loads, sessions) => {
      const { controller, dependencies, accept, load } = setup(
        [...results],
        [...loads],
        [...sessions],
      );
      controller.open(invitationId);
      await controller.submit();
      expect(dependencies.onAuthenticationRequired).toHaveBeenCalledTimes(1);
      expect(controller.getSnapshot().redirecting).toBe(true);
      const loaded = load.mock.calls.length;
      controller.open(otherId);
      await controller.submit();
      await controller.reload();
      await controller.revalidate();
      expect(accept).toHaveBeenCalledTimes(results.length);
      expect(load).toHaveBeenCalledTimes(loaded);
    },
  );

  it.each([
    ['unavailable', 'failed'],
    ['rejected', 'failed'],
    ['rate-limited', 'rate-limited'],
  ] as const)(
    '取り直しの失敗（%s）では結果の案内を残し、参加した招待を一覧へ戻さない',
    async (status, refresh) => {
      const { controller } = setup([accepted], [{ status }]);
      controller.open(invitationId);
      await controller.submit();
      expect(controller.getSnapshot()).toMatchObject({
        list: at(3, [otherId]),
        notice: 'accepted',
        refresh,
      });
    },
  );

  it('再試行に追い越された古い取り直しの結果を捨てる', async () => {
    const { controller, load } = setup([unavailable, accepted]);
    const stale = deferred<PendingInvitationResult<MyPendingInvitationList>>();
    load.mockReturnValueOnce(stale.promise);
    controller.open(invitationId);
    const first = controller.submit();
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await controller.submit();
    stale.resolve({ status: 'ok', value: at(3, [invitationId, otherId]) });
    await first;
    expect(controller.getSnapshot()).toMatchObject({
      list: at(4, [otherId]),
      refresh: 'idle',
      notice: 'accepted',
    });
  });

  it('一覧の更新は1回だけ取り直し、更新中の押下と確認中は重ねない', async () => {
    const { controller, load } = setup([]);
    const pending =
      deferred<PendingInvitationResult<MyPendingInvitationList>>();
    load.mockReturnValueOnce(pending.promise);
    const reloaded = controller.reload();
    await controller.reload();
    await controller.revalidate();
    expect(load).toHaveBeenCalledTimes(1);
    pending.resolve({ status: 'ok', value: at(5, [invitationId]) });
    await reloaded;
    expect(controller.getSnapshot()).toMatchObject({
      list: at(5, [invitationId]),
      notice: 'updated',
    });
    controller.open(invitationId);
    await controller.reload();
    await controller.revalidate();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('最初の取得に失敗していても、更新で一覧を表示できる', async () => {
    const { dependencies } = setup([]);
    const controller = new PendingInvitationController(
      unavailable,
      dependencies,
    );
    expect(controller.getSnapshot()).toMatchObject({
      list: null,
      refresh: 'failed',
    });
    await controller.reload();
    expect(controller.getSnapshot()).toMatchObject({
      list: at(4, [otherId]),
      refresh: 'idle',
    });
  });

  it('一覧が古くなったことを取り直しの前に伝え、送っていなければ伝えない', async () => {
    const { controller, dependencies, load } = setup(
      [unavailable],
      [],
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

  it('操作IDとCSRF Tokenを表示状態へ入れない', async () => {
    const { controller } = setup([unavailable]);
    controller.open(invitationId);
    await controller.submit();
    const state = JSON.stringify(controller.getSnapshot());
    expect(state).not.toContain('operation-1');
    expect(state).not.toContain('synthetic-csrf');
  });
});
