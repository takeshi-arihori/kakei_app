import { describe, expect, it, vi } from 'vitest';
import {
  ExpenseCorrectionController,
  type ExpenseCorrectionDependencies,
} from './expense-correction-controller';
import type { ExpenseCorrectionClient } from './graphql/correct-expense-client';
import type { GroupExpensePageData } from './graphql/group-expenses-response';

type Result = Awaited<ReturnType<ExpenseCorrectionClient['correct']>>;
type Latest = Awaited<ReturnType<ExpenseCorrectionClient['loadLatest']>>;
type Session = Awaited<
  ReturnType<ExpenseCorrectionDependencies['inspectSession']>
>;
const groupId = '11111111-1111-4111-8111-111111111111';
const expenseId = 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const ok = { status: 'ok', value: { expenseId } } as const;
const unavailable = { status: 'unavailable' } as const;
const session = {
  status: 'ok',
  value: { csrfToken: 'synthetic-csrf', expiresAt: 1 },
} as const;
const me = { participantId: 'p1', joinOrder: 1 };
const other = { participantId: 'p2', joinOrder: 2 };
const dataOf = (
  amount: number,
  version: number,
  viewerCanCorrect = true,
): GroupExpensePageData => ({
  detail: {
    expense: {
      expenseId,
      registeredAt: '2026-12-02T01:02:03.004Z',
      status: 'REGISTERED',
      isCorrected: version > 1,
      occurredOn: '2026-12-01',
      amount,
      description: '合成の買い物',
      payer: me,
      allocations: [
        { participant: me, percentage: 100, burden: amount },
        { participant: other, percentage: 0, burden: 0 },
      ],
    },
    version,
    viewerCanCorrect,
    viewerCanCancel: true,
    revisions: [],
  },
  group: {
    lifecycle: 'ACTIVE',
    activeParticipants: [{ ...me, isMe: true, isOwner: true }],
  },
});
const setup = (
  results: Result[],
  latest: Latest[] = [],
  sessions: Session[] = [],
) => {
  let ids = 0;
  const correct = vi.fn<ExpenseCorrectionClient['correct']>(
    async () => results.shift() ?? unavailable,
  );
  const loadLatest = vi.fn<ExpenseCorrectionClient['loadLatest']>(
    async () => latest.shift() ?? unavailable,
  );
  const dependencies = {
    inspectSession: vi.fn(async () => sessions.shift() ?? session),
    client: { correct, loadLatest },
    newOperationId: vi.fn(() => `operation-${++ids}`),
    now: vi.fn(() => new Date('2027-01-01T00:00:00Z')),
    onAuthenticationRequired: vi.fn(),
  } satisfies ExpenseCorrectionDependencies;
  const controller = new ExpenseCorrectionController(
    { groupId, expenseId, today: '2027-01-01', data: dataOf(1000, 3) },
    dependencies,
  );
  return { controller, dependencies, correct, loadLatest };
};
const request = (
  operationId: string,
  expectedVersion: number,
  amount: number,
  reason: string | null = null,
) => [
  {
    groupId,
    expenseId,
    operationId,
    expectedVersion,
    amount,
    occurredOn: '2026-12-01',
    description: '合成の買い物',
    payerParticipantId: 'p1',
    allocations: [
      { participantId: 'p1', percentage: 100 },
      { participantId: 'p2', percentage: 0 },
    ],
    reason,
  },
  'synthetic-csrf',
];

describe('支出の訂正のController', () => {
  it('画面が読んだ版と全項目、前後の空白を除いた理由を1回だけ送る', async () => {
    const { controller, correct, loadLatest } = setup([ok]);
    expect(controller.getSnapshot()).toBe(controller.getServerSnapshot());
    controller.change({ amount: '1200' });
    controller.change({ reason: '　合成の理由 ' });
    await controller.submit();
    expect(correct.mock.calls).toEqual([
      request('operation-1', 3, 1200, '合成の理由'),
    ]);
    expect(controller.getSnapshot().phase).toBe('done');
    expect(loadLatest).not.toHaveBeenCalled();
    // 完了の後は、何も送らず、入力も受け付けない。
    const done = controller.getSnapshot();
    controller.change({ amount: '1300' });
    await controller.submit();
    controller.abandon();
    expect(controller.getSnapshot()).toBe(done);
    expect(correct).toHaveBeenCalledTimes(1);
  });

  it('変更がなければ送らずに案内し、変えれば案内を消して送れる', async () => {
    const { controller, dependencies, correct } = setup([ok]);
    controller.change({ reason: '合成の理由' });
    await controller.submit();
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'editing',
      problem: 'unchanged',
      errors: {},
    });
    expect(dependencies.inspectSession).not.toHaveBeenCalled();
    controller.change({ amount: '1200' });
    expect(controller.getSnapshot().problem).toBe('none');
    await controller.submit();
    expect(correct).toHaveBeenCalledTimes(1);
  });

  it('誤りは送ろうとするまで示さず、送らずに示した後は、直すたびに消す', async () => {
    const { controller, dependencies, correct } = setup([ok]);
    controller.change({ amount: '1,200', reason: 'x'.repeat(51) });
    expect(controller.getSnapshot().errors).toEqual({});
    await controller.submit();
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'editing',
      problem: 'invalid-form',
      errors: { amount: 'invalid', reason: 'too-long' },
    });
    expect(dependencies.newOperationId).not.toHaveBeenCalled();
    controller.change({ amount: '1200' });
    expect(controller.getSnapshot()).toMatchObject({
      problem: 'invalid-form',
      errors: { reason: 'too-long' },
    });
    controller.change({ reason: '' });
    expect(controller.getSnapshot()).toMatchObject({
      problem: 'none',
      errors: {},
    });
    await controller.submit();
    expect(correct.mock.calls).toEqual([request('operation-1', 3, 1200)]);
  });

  it('画面を開いた後に日付が変われば、新しい日まで選べる。時計が遅れていても、Serverの日より前にしない', async () => {
    const { controller, dependencies, correct } = setup([]);
    dependencies.now.mockReturnValue(new Date('2027-01-01T15:00:00Z'));
    controller.change({ occurredOn: '2027-01-02' });
    await controller.submit();
    expect(correct).toHaveBeenCalledTimes(1);
    const late = setup([]);
    late.dependencies.now.mockReturnValue(new Date('2026-12-01T00:00:00Z'));
    late.controller.change({ occurredOn: '2027-01-01' });
    await late.controller.submit();
    expect(late.correct).toHaveBeenCalledTimes(1);
  });

  it('送信中は、二重の押下・入力・やめるを受け付けない', async () => {
    const { controller, correct } = setup([]);
    const pending = Promise.withResolvers<Result>();
    correct.mockReturnValueOnce(pending.promise);
    controller.change({ amount: '1200' });
    const submitted = controller.submit();
    await vi.waitFor(() => expect(correct).toHaveBeenCalledTimes(1));
    const before = controller.getSnapshot();
    expect(before.phase).toBe('submitting');
    await controller.submit();
    controller.change({ amount: '1300' });
    controller.abandon();
    expect(controller.getSnapshot()).toBe(before);
    pending.resolve(ok);
    await submitted;
    expect(correct).toHaveBeenCalledTimes(1);
  });

  it('結果不明の間は入力を固定し、同じ内容・同じ操作として送り直す', async () => {
    const { controller, correct } = setup([unavailable, ok]);
    controller.change({ amount: '1200' });
    await controller.submit();
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'retry',
      problem: 'unknown',
      uncertain: true,
    });
    controller.change({ amount: '1300' });
    await controller.submit();
    expect(correct.mock.calls).toEqual([
      request('operation-1', 3, 1200),
      request('operation-1', 3, 1200),
    ]);
    expect(controller.getSnapshot().phase).toBe('done');
  });

  it.each([
    ['conflict', [{ status: 'conflict' }, ok]],
    ['not-found', [{ status: 'not-found' }, ok]],
    ['maybe-corrected', [unavailable, ok]],
  ] as [string, Result[]][])(
    '%sなら最新を読み直して入力欄を入れ替え、入力は控えに移し、理由を残す。次は新しい版と新しい操作にする',
    async (problem, results) => {
      const { controller, correct, loadLatest } = setup(results, [
        { status: 'ok', value: dataOf(5000, 4) },
      ]);
      controller.change({ amount: '1200', reason: '合成の理由' });
      await controller.submit();
      if (problem === 'maybe-corrected') {
        expect(loadLatest).not.toHaveBeenCalled();
        controller.abandon();
      }
      await vi.waitFor(() =>
        expect(controller.getSnapshot().refresh).toBe('idle'),
      );
      expect(loadLatest.mock.calls).toEqual([[groupId, expenseId]]);
      expect(controller.getSnapshot()).toMatchObject({
        phase: 'editing',
        problem,
        uncertain: false,
        version: 4,
        values: { amount: '5000', reason: '合成の理由' },
        previous: { amount: 1200 },
      });
      // 読み直しただけでは何も送らず、古い入力を最新の版へ送らない。
      expect(correct).toHaveBeenCalledTimes(1);
      await controller.submit();
      expect(controller.getSnapshot().problem).toBe('unchanged');
      controller.change({ amount: '1500' });
      expect(controller.getSnapshot().previous).toMatchObject({ amount: 1200 });
      await controller.submit();
      expect(correct.mock.calls[1]).toEqual(
        request('operation-2', 4, 1500, '合成の理由'),
      );
    },
  );

  it('最新を読み直せなければ入力を残して何も送らず、確認をやり直せる', async () => {
    const pending = Promise.withResolvers<Latest>();
    const { controller, correct, loadLatest } = setup(
      [{ status: 'conflict' }],
      [unavailable],
    );
    controller.change({ amount: '1200' });
    await controller.submit();
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'editing',
      refresh: 'failed',
      version: 3,
      values: { amount: '1200' },
    });
    await controller.submit();
    controller.change({ amount: '1300' });
    expect(controller.getSnapshot().values.amount).toBe('1200');
    expect(correct).toHaveBeenCalledTimes(1);
    loadLatest.mockReturnValueOnce(pending.promise);
    const reloaded = controller.reload();
    await controller.reload();
    expect(controller.getSnapshot().refresh).toBe('running');
    expect(loadLatest).toHaveBeenCalledTimes(2);
    pending.resolve({ status: 'ok', value: dataOf(5000, 4) });
    await reloaded;
    expect(controller.getSnapshot()).toMatchObject({
      refresh: 'idle',
      problem: 'conflict',
      values: { amount: '5000' },
    });
  });

  it('入力中に、読み直しを始めない', async () => {
    const { controller, loadLatest } = setup([]);
    await controller.reload();
    controller.abandon();
    expect(loadLatest).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 'ok', value: dataOf(5000, 4, false) }, 'not-correctable'],
    [{ status: 'not-found' }, 'not-visible'],
  ] as [Latest, string][])(
    '読み直した支出をもう訂正できなければ、Formを閉じる',
    async (latest, phase) => {
      const { controller, correct } = setup([{ status: 'conflict' }], [latest]);
      controller.change({ amount: '1200' });
      await controller.submit();
      expect(controller.getSnapshot()).toMatchObject({
        phase,
        problem: 'conflict',
      });
      await controller.submit();
      expect(correct).toHaveBeenCalledTimes(1);
    },
  );

  it('APIが入力を拒んだら、入力を残して直せる', async () => {
    const { controller, correct, loadLatest } = setup([
      { status: 'invalid-input' },
      ok,
    ]);
    controller.change({ amount: '1200' });
    await controller.submit();
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'editing',
      problem: 'invalid-input',
      values: { amount: '1200' },
    });
    expect(loadLatest).not.toHaveBeenCalled();
    controller.change({ amount: '1300' });
    await controller.submit();
    expect(correct.mock.calls[1]).toEqual(request('operation-2', 3, 1300));
  });

  it.each([
    ['rate-limited', [], [{ status: 'limited' } as Session]],
    ['session-unavailable', [], [{ status: 'unavailable' } as Session]],
    ['rejected', [{ status: 'rejected' } as Result], []],
  ])(
    '実行されずに%sで止まったら、訂正していない状態で直して送り直せる',
    async (problem, results, sessions) => {
      const { controller, correct } = setup([...results, ok], [], sessions);
      controller.change({ amount: '1200' });
      await controller.submit();
      expect(controller.getSnapshot()).toMatchObject({
        phase: 'editing',
        problem,
        uncertain: false,
      });
      controller.change({ amount: '1300' });
      await controller.submit();
      expect(controller.getSnapshot().phase).toBe('done');
      // 内容を変えた送信を、止まった操作の再送にしない。
      expect(correct.mock.lastCall).toEqual(request('operation-2', 3, 1300));
    },
  );

  it.each([
    ['rate-limited', [unavailable], [session, { status: 'limited' }]],
    ['rejected', [unavailable, { status: 'rejected' }], []],
  ] as [string, Result[], Session[]][])(
    '結果不明の後に%sで止まっても、結果不明のまま入力と操作を保つ',
    async (problem, results, sessions) => {
      const { controller, correct } = setup([...results, ok], [], sessions);
      controller.change({ amount: '1200' });
      await controller.submit();
      await controller.submit();
      expect(controller.getSnapshot()).toMatchObject({
        phase: 'retry',
        problem,
        uncertain: true,
      });
      await controller.submit();
      expect(correct.mock.lastCall).toEqual(request('operation-1', 3, 1200));
      expect(controller.getSnapshot().phase).toBe('done');
    },
  );

  it.each([
    ['Session確認', [], [], [{ status: 'required' }]],
    ['Mutationの応答', [{ status: 'authentication-required' }], [], []],
    [
      '最新の読み直し',
      [{ status: 'conflict' }],
      [{ status: 'authentication-required' }],
      [],
    ],
    ['結果不明の後', [unavailable], [], [session, { status: 'required' }]],
  ] as [string, Result[], Latest[], Session[]][])(
    '%sで未認証と分かったら、ログイン画面へ1回だけ移し、その間は送らない',
    async (_, results, latest, sessions) => {
      const { controller, dependencies, correct } = setup(
        results,
        latest,
        sessions,
      );
      const sends = results.length;
      controller.change({ amount: '1200' });
      await controller.submit();
      if (controller.getSnapshot().phase === 'retry') await controller.submit();
      expect(controller.getSnapshot().phase).toBe('redirecting');
      await controller.submit();
      expect(correct).toHaveBeenCalledTimes(sends);
      expect(dependencies.onAuthenticationRequired).toHaveBeenCalledTimes(1);
    },
  );
});
