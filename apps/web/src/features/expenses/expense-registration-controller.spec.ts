import { describe, expect, it, vi } from 'vitest';
import {
  ExpenseRegistrationController,
  type ExpenseRegistrationDependencies,
} from './expense-registration-controller';
import type { ExpenseRegistrationClient } from './graphql/register-expense-client';

type Result = Awaited<ReturnType<ExpenseRegistrationClient['register']>>;
type Group = Awaited<ReturnType<ExpenseRegistrationClient['loadGroup']>>;
type Session = Awaited<
  ReturnType<ExpenseRegistrationDependencies['inspectSession']>
>;
const groupId = '11111111-1111-4111-8111-111111111111';
const me = { participantId: 'p1', joinOrder: 1, isMe: true, isOwner: true };
const other = {
  participantId: 'p2',
  joinOrder: 2,
  isMe: false,
  isOwner: false,
};
const groupOf = (
  activeParticipants = [me],
  lifecycle: 'ACTIVE' | 'CLOSING' = 'ACTIVE',
): Group => ({ status: 'ok', value: { lifecycle, activeParticipants } });
const strangers = groupOf([
  { ...me, isMe: false },
  { ...other, isMe: true },
]);
const session: Session = {
  status: 'ok',
  value: { csrfToken: 'synthetic-csrf', expiresAt: 1 },
};
const registered: Result = {
  status: 'ok',
  value: { expenseId: 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d' },
};
const unavailable = { status: 'unavailable' } as const;

const setup = (
  script: {
    results?: Result[];
    sessions?: Session[];
    groups?: Group[];
    now?: string;
  } = {},
) => {
  const { results = [], sessions = [], groups = [] } = script;
  const { now = '2026-12-28T03:00:00.000Z' } = script;
  let ids = 0;
  const calls: string[] = [];
  const register = vi.fn<ExpenseRegistrationClient['register']>(async () => {
    calls.push('register');
    return results.shift() ?? registered;
  });
  const loadGroup = vi.fn<ExpenseRegistrationClient['loadGroup']>(async () => {
    calls.push('group');
    return groups.shift() ?? groupOf();
  });
  const onAuthenticationRequired = vi.fn();
  const controller = new ExpenseRegistrationController(
    { groupId, participants: [me], today: '2026-12-28' },
    {
      inspectSession: async () => {
        calls.push('session');
        return sessions.shift() ?? session;
      },
      client: { register, loadGroup },
      newOperationId: () => `operation-${++ids}`,
      now: () => new Date(now),
      onAuthenticationRequired,
    },
  );
  controller.change({ amount: '1200' });
  return {
    controller,
    register,
    loadGroup,
    onAuthenticationRequired,
    calls,
    operationIds: () => register.mock.calls.map(([input]) => input.operationId),
    phase: () => controller.getSnapshot().phase,
  };
};

describe('支出の登録Controller', () => {
  it('CSRF Token、本人の確認、登録の順に1回ずつ送る', async () => {
    const { controller, register, calls, phase } = setup();
    await controller.submit();
    expect(calls).toEqual(['session', 'group', 'register']);
    expect(register).toHaveBeenCalledExactlyOnceWith(
      {
        groupId,
        operationId: 'operation-1',
        occurredOn: '2026-12-28',
        amount: 1200,
        description: null,
        payerParticipantId: 'p1',
        allocations: [{ participantId: 'p1', percentage: 100 }],
      },
      'synthetic-csrf',
    );
    expect(phase()).toBe('done');
  });

  it('送信中の押下では送らず、誤りがあれば通信しない', async () => {
    const { controller, register, calls } = setup();
    controller.change({ amount: '0' });
    await controller.submit();
    expect(calls).toEqual([]);
    controller.change({ amount: '1' });
    await Promise.all([controller.submit(), controller.submit()]);
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('結果不明の再試行は同じ操作IDと同じ内容で送り、確定してから新しい操作IDにする', async () => {
    const { controller, register, operationIds, phase } = setup({
      results: [unavailable, unavailable],
    });
    await controller.submit();
    expect(phase()).toBe('retry');
    controller.change({ amount: '9' });
    await controller.submit();
    await controller.submit();
    expect(phase()).toBe('done');
    expect(register.mock.calls[2]).toEqual(register.mock.calls[0]);
    controller.restart();
    controller.change({ amount: '1200' });
    await controller.submit();
    expect(operationIds()).toEqual([
      'operation-1',
      'operation-1',
      'operation-1',
      'operation-2',
    ]);
  });

  it('結果不明の後にCSRF等の拒否や送信前の障害があっても、操作IDを保つ', async () => {
    const { controller, operationIds, phase } = setup({
      results: [unavailable, { status: 'rejected' }],
      sessions: [
        session,
        session,
        { status: 'limited', retryAt: 1 },
        unavailable,
      ],
    });
    for (let n = 0; n < 4; n++) {
      await controller.submit();
      expect(phase()).toBe('retry');
    }
    await controller.submit();
    expect(phase()).toBe('done');
    expect(new Set(operationIds())).toEqual(new Set(['operation-1']));
  });

  it.each([
    'rejected',
    'not-found',
    'operation-mismatch',
    'invalid-input',
  ] as const)('%sの後の送信は新しい操作IDにする', async (status) => {
    const { controller, operationIds, phase } = setup({
      results: [{ status }],
    });
    await controller.submit();
    expect(phase()).toBe('editing');
    await controller.submit();
    expect(operationIds()).toEqual(['operation-1', 'operation-2']);
  });

  it.each([
    'conflict',
    'not-found',
    'operation-mismatch',
    'invalid-input',
  ] as const)(
    '結果不明の後の再試行が%sなら編集へ戻し、次は新しい操作IDで送る',
    async (status) => {
      const { controller, operationIds, phase } = setup({
        results: [unavailable, { status }],
      });
      await controller.submit();
      await controller.submit();
      expect(phase()).toBe('editing');
      await controller.submit();
      expect(operationIds()).toEqual([
        'operation-1',
        'operation-1',
        'operation-2',
      ]);
    },
  );

  it('画面を開いた後に日付が変われば、新しい日で登録でき、次の初期値にもなる', async () => {
    const { controller, register } = setup({ now: '2026-12-28T15:00:00.000Z' });
    controller.change({ occurredOn: '2026-12-29' });
    await controller.submit();
    expect(register.mock.calls[0][0].occurredOn).toBe('2026-12-29');
    controller.restart();
    expect(controller.getSnapshot().values.occurredOn).toBe('2026-12-29');
  });

  it('利用者の時計が遅れていても、Serverが示した今日で登録できる', async () => {
    const { controller, register } = setup({ now: '2026-12-27T03:00:00.000Z' });
    await controller.submit();
    expect(register.mock.calls[0][0].occurredOn).toBe('2026-12-28');
  });

  it('結果が分かっていれば、未認証でログイン画面へ移す', async () => {
    for (const script of [
      { sessions: [{ status: 'required' } as const] },
      { groups: [{ status: 'authentication-required' } as const] },
      { results: [{ status: 'authentication-required' } as const] },
    ]) {
      const { controller, onAuthenticationRequired, phase } = setup(script);
      onAuthenticationRequired.mockImplementation(() =>
        // 移動で離脱の警告を出さないよう、先に状態を進めておく。
        expect(phase()).toBe('redirecting'),
      );
      await controller.submit();
      expect(onAuthenticationRequired).toHaveBeenCalledTimes(1);
    }
  });

  it('結果不明の間の未認証では画面に留まり、ログインし直せば同じ操作を送る', async () => {
    const { controller, onAuthenticationRequired, operationIds, phase } = setup(
      {
        results: [unavailable],
        sessions: [session, { status: 'required' }],
      },
    );
    await controller.submit();
    await controller.submit();
    expect(phase()).toBe('retry');
    expect(controller.getSnapshot().problem).toBe('signed-out');
    expect(onAuthenticationRequired).not.toHaveBeenCalled();
    await controller.submit();
    expect(operationIds()).toEqual(['operation-1', 'operation-1']);
  });

  it('別の利用者になっていたら送らず、結果不明の間は操作を保つ', async () => {
    const first = setup({ groups: [strangers] });
    await first.controller.submit();
    expect(first.phase()).toBe('actor-changed');
    expect(first.register).not.toHaveBeenCalled();

    const { controller, register, operationIds, phase } = setup({
      results: [unavailable],
      groups: [groupOf(), strangers, { status: 'not-found' }],
    });
    await controller.submit();
    await controller.submit();
    expect(controller.getSnapshot().problem).toBe('actor-changed');
    await controller.submit();
    expect(controller.getSnapshot().problem).toBe('not-visible');
    expect(phase()).toBe('retry');
    expect(register).toHaveBeenCalledTimes(1);
    await controller.submit();
    expect(operationIds()).toEqual(['operation-1', 'operation-1']);
  });

  it.each<[string, Group, string]>([
    ['見られないGroup', { status: 'not-found' }, 'not-visible'],
    ['活動中でないGroup', groupOf([me], 'CLOSING'), 'not-active'],
    ['障害', unavailable, 'editing'],
  ])('最初の送信の前の確認が%sなら送らない', async (_, group, expected) => {
    const { controller, register, phase } = setup({ groups: [group] });
    await controller.submit();
    expect(phase()).toBe(expected);
    expect(register).not.toHaveBeenCalled();
  });

  it('結果不明の後にGroupが活動中でなくなっても、本人なら再試行して結果を確かめる', async () => {
    const { controller, phase } = setup({
      results: [unavailable],
      groups: [groupOf(), groupOf([me], 'CLOSING')],
    });
    await controller.submit();
    await controller.submit();
    expect(phase()).toBe('done');
  });

  it('参加者が変わっていたら取り直し、次は新しい操作として全員分を送る', async () => {
    const { controller, register } = setup({
      results: [{ status: 'conflict' }],
      groups: [groupOf(), groupOf([me, other]), groupOf([me, other])],
    });
    await controller.submit();
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'editing',
      refresh: 'idle',
      problem: 'conflict',
      participants: [me, other],
    });
    await controller.submit();
    expect(register.mock.calls[1][0]).toMatchObject({
      operationId: 'operation-2',
      amount: 1200,
      allocations: [
        { participantId: 'p1', percentage: 50 },
        { participantId: 'p2', percentage: 50 },
      ],
    });
  });

  it('参加者の取り直しに失敗したら送らず、もう一度確認できる', async () => {
    const { controller, register } = setup({
      results: [{ status: 'conflict' }],
      groups: [groupOf(), unavailable],
    });
    await controller.submit();
    expect(controller.getSnapshot().refresh).toBe('failed');
    await controller.submit();
    expect(register).toHaveBeenCalledTimes(1);
    await controller.reload();
    expect(controller.getSnapshot().refresh).toBe('idle');
  });

  it.each<[Group, string]>([
    [{ status: 'not-found' }, 'not-visible'],
    [groupOf([me], 'CLOSING'), 'not-active'],
    [strangers, 'actor-changed'],
    [{ status: 'authentication-required' }, 'redirecting'],
  ])('取り直しの結果%jに合わせて画面を閉じる', async (group, expected) => {
    const { controller, onAuthenticationRequired, phase } = setup({
      results: [{ status: 'conflict' }],
      groups: [groupOf(), group],
    });
    await controller.submit();
    expect(phase()).toBe(expected);
    expect(onAuthenticationRequired).toHaveBeenCalledTimes(
      expected === 'redirecting' ? 1 : 0,
    );
  });
});
