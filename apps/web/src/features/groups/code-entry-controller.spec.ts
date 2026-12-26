import { describe, expect, it, vi } from 'vitest';
import {
  CodeEntryController,
  type CodeEntryDependencies,
  type OverviewAccess,
} from './code-entry-controller';
import type { CreateInvitationClient } from './graphql/create-invitation-client';
import type { GroupOverview } from './graphql/group-overview-response';

type Result = Awaited<ReturnType<CreateInvitationClient['createInvitation']>>;
type Session = Awaited<ReturnType<CodeEntryDependencies['inspectSession']>>;
type Overview = ReturnType<OverviewAccess['getSnapshot']>;

const code = `${'aB3-_'.repeat(8)}xyA`;
const otherCode = `${'cD4-_'.repeat(8)}zwE`;
const groupId = '11111111-1111-4111-8111-111111111111';
const invitationId = 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const at = (version: number): GroupOverview => ({
  groupId,
  version,
  lifecycle: 'ACTIVE',
  myRole: 'OWNER',
  activeParticipantCount: 1,
  createdAt: '2026-11-20T01:02:03.004Z',
  joinedAt: '2026-11-20T01:02:03.004Z',
  deleteEligibleAt: null,
  pendingInvitations: { items: [], hasMore: false },
});
const session = {
  status: 'ok',
  value: { csrfToken: 'synthetic-csrf', expiresAt: 1 },
} as const;
const invited = { status: 'ok', value: { groupId, invitationId } } as const;
const unavailable = { status: 'unavailable' } as const;
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
/** 取り直すたびに版が1つ進む概要。`reloads`で、取り直した後の状態を差し替える。 */
const setup = (
  results: Result[] = [],
  sessions: Session[] = [],
  reloads: Partial<Overview>[] = [],
) => {
  let ids = 0;
  let version = 3;
  let snapshot: Overview = {
    overview: at(version),
    refresh: 'idle',
    redirecting: false,
  };
  const overview = {
    getSnapshot: () => snapshot,
    refresh: vi.fn(async () => {
      snapshot = {
        overview: at(++version),
        refresh: 'idle',
        redirecting: false,
        ...reloads.shift(),
      };
    }),
    clearNotice: vi.fn(),
    requireAuthentication: vi.fn(),
  } satisfies OverviewAccess;
  const createInvitation = vi.fn<CreateInvitationClient['createInvitation']>(
    async () => results.shift() ?? unavailable,
  );
  const dependencies = {
    inspectSession: vi.fn(async () => sessions.shift() ?? session),
    client: { createInvitation },
    newOperationId: vi.fn(() => `operation-${++ids}`),
    overview,
  } satisfies CodeEntryDependencies;
  return {
    controller: new CodeEntryController(dependencies),
    dependencies,
    overview,
    createInvitation,
    show: (next: Partial<Overview>) => {
      snapshot = { ...snapshot, ...next };
    },
  };
};
const request = (
  operationId: string,
  expectedVersion: number,
  value = code,
) => [{ code: value, groupId, expectedVersion, operationId }, 'synthetic-csrf'];
const enter = async (controller: CodeEntryController, value = code) => {
  await controller.open();
  controller.change(value);
};
const stateText = (controller: CodeEntryController) =>
  JSON.stringify(controller.getSnapshot());

describe('Ownerのコード入力Controller', () => {
  it('開くたびに概要を取り直して取消の案内を消し、まだ何も送らない', async () => {
    const { controller, overview, dependencies, createInvitation } = setup();
    await controller.open();
    await controller.dismiss();
    await controller.open();
    expect(overview.refresh).toHaveBeenCalledTimes(2);
    expect(overview.clearNotice).toHaveBeenCalledTimes(2);
    expect(dependencies.newOperationId).not.toHaveBeenCalled();
    expect(createInvitation).not.toHaveBeenCalled();
  });

  it('取り直した版で1回だけ送り、成功したら照合番号を示して取り直す', async () => {
    const { controller, overview, createInvitation } = setup([invited]);
    await enter(controller, `  ${code}\n`);
    await controller.submit();
    expect(createInvitation.mock.calls).toEqual([request('operation-1', 4)]);
    expect(controller.getSnapshot().dialog).toEqual({
      phase: 'done',
      invitationId,
    });
    expect(overview.refresh).toHaveBeenCalledTimes(2);
    expect(stateText(controller)).not.toContain(code);
  });

  it.each([
    ['取り直しの途中', { refresh: 'running' }],
    ['取り直しの失敗の後', { refresh: 'failed' }],
    ['ログイン画面への移動中', { redirecting: true }],
  ] as const)('%sは、古い版で送らない', async (_, state) => {
    const { controller, createInvitation, dependencies, show } = setup();
    await enter(controller);
    show(state);
    await controller.submit();
    expect(dependencies.inspectSession).not.toHaveBeenCalled();
    expect(createInvitation).not.toHaveBeenCalled();
    expect(controller.getSnapshot().dialog?.phase).toBe('editing');
  });

  it('取り直しに失敗しても、dialogを開いたまま取り直して送れる', async () => {
    const { controller, createInvitation } = setup(
      [invited],
      [],
      [{ refresh: 'failed' }],
    );
    await enter(controller);
    await controller.submit();
    expect(createInvitation).not.toHaveBeenCalled();
    await controller.reload();
    await controller.submit();
    expect(createInvitation.mock.calls).toEqual([request('operation-1', 5)]);
  });

  it.each(['', 'short', `${code}A`])(
    '誤った入力（%j）では、Sessionの確認もしない',
    async (value) => {
      const { controller, dependencies } = setup();
      await enter(controller, value);
      await controller.submit();
      expect(dependencies.inspectSession).not.toHaveBeenCalled();
      expect(dependencies.newOperationId).not.toHaveBeenCalled();
    },
  );

  it('送信中の押下・入力・Cancelを受け付けない', async () => {
    const { controller, createInvitation } = setup();
    const pending = deferred<Result>();
    createInvitation.mockReturnValueOnce(pending.promise);
    await enter(controller);
    const submitted = controller.submit();
    await vi.waitFor(() => expect(createInvitation).toHaveBeenCalledTimes(1));
    await controller.submit();
    await controller.dismiss();
    controller.change(otherCode);
    expect(controller.getSnapshot().dialog).toMatchObject({
      phase: 'submitting',
      code,
    });
    pending.resolve(invited);
    await submitted;
    expect(createInvitation).toHaveBeenCalledTimes(1);
  });

  it('結果不明では取り直した版を使わず、最初の入力と同じ操作IDで再送する', async () => {
    const { controller, overview, createInvitation, dependencies } = setup([
      unavailable,
      unavailable,
      invited,
    ]);
    await enter(controller);
    await controller.submit();
    controller.change(otherCode);
    await controller.submit();
    await controller.submit();
    expect(createInvitation.mock.calls).toEqual(
      Array(3).fill(request('operation-1', 4)),
    );
    expect(dependencies.newOperationId).toHaveBeenCalledTimes(1);
    // 開いたとき1回と、結果ごとに1回。
    expect(overview.refresh).toHaveBeenCalledTimes(4);
    expect(controller.getSnapshot().dialog?.phase).toBe('done');
  });

  it('結果不明の後の再試行は、概要の取り直しに失敗していても送れる', async () => {
    const { controller, createInvitation } = setup(
      [unavailable, invited],
      [],
      [{}, { refresh: 'failed' }],
    );
    await enter(controller);
    await controller.submit();
    await controller.submit();
    expect(createInvitation).toHaveBeenCalledTimes(2);
  });

  it('結果不明の後にCancelすると操作IDを捨てて取り直し、次は新しい版と操作IDで送る', async () => {
    const { controller, overview, createInvitation } = setup([
      unavailable,
      invited,
    ]);
    await enter(controller);
    await controller.submit();
    await controller.dismiss();
    expect(overview.refresh).toHaveBeenCalledTimes(3);
    expect(controller.getSnapshot().dialog).toMatchObject({
      phase: 'editing',
      code,
      problem: 'maybe-invited',
    });
    controller.change(otherCode);
    await controller.submit();
    expect(createInvitation.mock.calls[1]).toEqual(
      request('operation-2', 6, otherCode),
    );
  });

  it.each(['conflict', 'not-found'] as const)(
    '%sの後は取り直し、同じコードでも新しい版と操作IDで送る',
    async (status) => {
      const { controller, overview, createInvitation } = setup([
        { status },
        invited,
      ]);
      await enter(controller);
      await controller.submit();
      expect(controller.getSnapshot().dialog).toMatchObject({
        phase: 'editing',
        problem: status,
      });
      expect(overview.refresh).toHaveBeenCalledTimes(2);
      await controller.submit();
      expect(createInvitation.mock.calls[1]).toEqual(request('operation-2', 5));
    },
  );

  it.each([
    ['rejected', 'rejected'],
    ['operation-mismatch', 'rejected'],
    ['invalid-input', 'invalid-input'],
    ['rate-limited', 'rate-limited'],
  ] as const)(
    '実行されなかった%sでは操作IDを捨て、取り直さない',
    async (status, problem) => {
      const { controller, overview, createInvitation } = setup([{ status }]);
      await enter(controller);
      await controller.submit();
      expect(controller.getSnapshot().dialog).toMatchObject({
        phase: 'editing',
        problem,
      });
      expect(overview.refresh).toHaveBeenCalledTimes(1);
      await controller.submit();
      expect(createInvitation.mock.calls[1]).toEqual(request('operation-2', 4));
    },
  );

  it('結果不明の後のRATE_LIMITEDとSession障害では、同じ操作IDと入力を保つ', async () => {
    const { controller, createInvitation } = setup(
      [unavailable, { status: 'rate-limited' }, invited],
      [session, session, { status: 'unavailable' }, session],
    );
    await enter(controller);
    await controller.submit();
    await controller.submit();
    expect(controller.getSnapshot().dialog).toMatchObject({
      phase: 'retry',
      problem: 'rate-limited',
    });
    await controller.submit();
    expect(controller.getSnapshot().dialog).toMatchObject({
      phase: 'retry',
      problem: 'session-unavailable',
    });
    await controller.submit();
    expect(createInvitation.mock.calls).toEqual(
      Array(3).fill(request('operation-1', 4)),
    );
  });

  it('結果不明の後の再試行が拒否されたら、操作IDを捨てて取り直し、可能性を案内する', async () => {
    const { controller, overview, createInvitation } = setup([
      unavailable,
      { status: 'rejected' },
    ]);
    await enter(controller);
    await controller.submit();
    await controller.submit();
    expect(controller.getSnapshot().dialog).toMatchObject({
      problem: 'maybe-invited',
    });
    expect(overview.refresh).toHaveBeenCalledTimes(3);
    await controller.submit();
    expect(createInvitation.mock.calls[2]).toEqual(request('operation-2', 6));
  });

  it.each([
    ['session-unavailable', { status: 'unavailable' }],
    ['rate-limited', { status: 'limited', retryAt: 1 }],
  ] as const)(
    'CSRF Tokenを得られない（%s）なら送らず、編集へ戻す',
    async (problem, inspected) => {
      const { controller, overview, createInvitation } = setup([], [inspected]);
      await enter(controller);
      await controller.submit();
      expect(createInvitation).not.toHaveBeenCalled();
      expect(overview.refresh).toHaveBeenCalledTimes(1);
      expect(controller.getSnapshot().dialog).toMatchObject({
        phase: 'editing',
        problem,
      });
    },
  );

  it.each([
    ['Session確認', [], [{ status: 'required' }]],
    ['送信', [{ status: 'authentication-required' }], []],
  ] as const)(
    '%sが未認証なら、コードを消してログイン画面へ1回だけ移す',
    async (_, results, sessions) => {
      const { controller, overview } = setup([...results], [...sessions]);
      await enter(controller);
      await controller.submit();
      expect(overview.requireAuthentication).toHaveBeenCalledTimes(1);
      // 実行されていないので、招待した可能性があるとは伝えない。
      expect(controller.getSnapshot()).toEqual({
        dialog: null,
        notice: 'none',
      });
      expect(stateText(controller)).not.toContain(code);
    },
  );

  it('結果不明の後の再試行が未認証なら、招待した可能性を伝えたまま移す', async () => {
    const { controller, overview } = setup(
      [unavailable],
      [session, { status: 'required' }],
    );
    await enter(controller);
    await controller.submit();
    await controller.submit();
    expect(overview.requireAuthentication).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot()).toEqual({
      dialog: null,
      notice: 'maybe-invited',
    });
  });

  it.each<[string, Partial<Overview>, string]>([
    ['Groupを見られない', { overview: null }, 'none'],
    ['ログイン画面へ移る', { redirecting: true }, 'none'],
    [
      '現在Ownerでない',
      { overview: { ...at(5), pendingInvitations: null } },
      'not-invitable',
    ],
  ])(
    '取り直しで%sと分かれば、コードを消して閉じる',
    async (_, reloaded, notice) => {
      const { controller } = setup([], [], [{}, reloaded]);
      await enter(controller);
      await controller.reload();
      expect(controller.getSnapshot()).toEqual({ dialog: null, notice });
    },
  );

  it('ログイン画面へ移動中は開かない', async () => {
    const { controller, overview, show } = setup();
    show({ redirecting: true });
    await controller.open();
    expect(controller.getSnapshot().dialog).toBeNull();
    expect(overview.refresh).not.toHaveBeenCalled();
  });

  it('画面を離れたらコードを消し、後から届いた結果で何もしない', async () => {
    const { controller, overview, createInvitation } = setup();
    const pending = deferred<Result>();
    createInvitation.mockReturnValueOnce(pending.promise);
    await enter(controller);
    const submitted = controller.submit();
    await vi.waitFor(() => expect(createInvitation).toHaveBeenCalledTimes(1));
    controller.detach();
    expect(stateText(controller)).not.toContain(code);
    pending.resolve({ status: 'authentication-required' });
    await submitted;
    expect(overview.requireAuthentication).not.toHaveBeenCalled();
    expect(overview.refresh).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().dialog).toBeNull();
    // 次に開いた操作へ、離れる前の操作IDを引き継がない。
    await enter(controller);
    await controller.submit();
    expect(createInvitation.mock.calls[1][0].operationId).toBe('operation-2');
  });

  it('Session確認の間に画面を離れたら、送らない', async () => {
    const { controller, createInvitation, dependencies } = setup();
    const pending = deferred<Session>();
    dependencies.inspectSession.mockReturnValueOnce(
      pending.promise as Promise<typeof session>,
    );
    await enter(controller);
    const submitted = controller.submit();
    controller.detach();
    pending.resolve(session);
    await submitted;
    expect(createInvitation).not.toHaveBeenCalled();
  });

  it('操作IDとCSRF Tokenを表示状態へ入れない', async () => {
    const { controller } = setup([unavailable]);
    await enter(controller);
    await controller.submit();
    expect(stateText(controller)).not.toMatch(/operation-1|synthetic-csrf/);
  });
});
