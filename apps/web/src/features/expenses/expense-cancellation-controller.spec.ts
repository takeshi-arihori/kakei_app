import { describe, expect, it, vi } from 'vitest';
import {
  ExpenseCancellationController,
  type ExpenseCancellationDependencies,
} from './expense-cancellation-controller';
import type { ExpenseCancellationClient } from './graphql/cancel-expense-client';

type Result = Awaited<ReturnType<ExpenseCancellationClient['cancel']>>;
type Session = Awaited<
  ReturnType<ExpenseCancellationDependencies['inspectSession']>
>;
const groupId = '11111111-1111-4111-8111-111111111111';
const expenseId = 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const ok = { status: 'ok', value: { expenseId } } as const;
const unavailable = { status: 'unavailable' } as const;
const session = {
  status: 'ok',
  value: { csrfToken: 'synthetic-csrf', expiresAt: 1 },
} as const;
const setup = (results: Result[], sessions: Session[] = []) => {
  let ids = 0;
  const cancel = vi.fn<ExpenseCancellationClient['cancel']>(
    async () => results.shift() ?? unavailable,
  );
  const dependencies = {
    inspectSession: vi.fn(async () => sessions.shift() ?? session),
    client: { cancel },
    newOperationId: vi.fn(() => `operation-${++ids}`),
    onOutdated: vi.fn(),
    onAuthenticationRequired: vi.fn(),
  } satisfies ExpenseCancellationDependencies;
  const controller = new ExpenseCancellationController(
    { groupId, expenseId },
    dependencies,
  );
  return { controller, dependencies, cancel };
};
const request = (
  operationId: string,
  expectedVersion: number,
  reason: string | null,
) => [
  { groupId, expenseId, operationId, expectedVersion, reason },
  'synthetic-csrf',
];

describe('支出の取消のController', () => {
  it('確認を開いてやめるだけでは、何も送らず、読み直しもしない', () => {
    const { controller, dependencies, cancel } = setup([]);
    controller.open(3);
    controller.change('合成の理由');
    controller.dismiss();
    expect(controller.getSnapshot()).toEqual(controller.getServerSnapshot());
    expect(dependencies.newOperationId).not.toHaveBeenCalled();
    expect(dependencies.inspectSession).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    expect(dependencies.onOutdated).not.toHaveBeenCalled();
    // 前に書いた理由を、次の確認へ持ち越さない。
    controller.open(3);
    expect(controller.getSnapshot().dialog?.reason).toBe('');
  });

  it('開いたときの版と、前後の空白を除いた理由を1回だけ送り、成功したら読み直す', async () => {
    const { controller, dependencies, cancel } = setup([ok]);
    controller.open(3);
    controller.change('　合成の理由 ');
    await controller.submit();
    expect(cancel.mock.calls).toEqual([
      request('operation-1', 3, '合成の理由'),
    ]);
    expect(controller.getSnapshot()).toEqual({
      dialog: null,
      redirecting: false,
      notice: 'cancelled',
    });
    expect(dependencies.onOutdated).toHaveBeenCalledTimes(1);
  });

  it.each(['', ' 　 '])('理由が%jなら、理由なしとして送る', async (reason) => {
    const { controller, cancel } = setup([ok]);
    controller.open(1);
    controller.change(reason);
    await controller.submit();
    expect(cancel.mock.calls).toEqual([request('operation-1', 1, null)]);
  });

  it.each([
    ['x'.repeat(51), 'too-long'],
    ['合成\u0000', 'forbidden'],
  ])('理由の誤りは送らずに示し、直せば消える', async (reason, error) => {
    const { controller, dependencies, cancel } = setup([ok]);
    controller.open(1);
    controller.change(reason);
    expect(controller.getSnapshot().dialog?.reasonError).toBeUndefined();
    await controller.submit();
    expect(controller.getSnapshot().dialog).toMatchObject({
      phase: 'confirming',
      reason,
      reasonError: error,
    });
    expect(dependencies.inspectSession).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    controller.change('合成の理由');
    expect(controller.getSnapshot().dialog?.reasonError).toBeUndefined();
    await controller.submit();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('送信中は、二重の押下・理由の変更・やめる・開き直しを受け付けない', async () => {
    const { controller, cancel } = setup([]);
    const pending = Promise.withResolvers<Result>();
    cancel.mockReturnValueOnce(pending.promise);
    controller.open(1);
    const submitted = controller.submit();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    const before = controller.getSnapshot();
    expect(before.dialog?.phase).toBe('submitting');
    await controller.submit();
    controller.change('合成の理由');
    controller.dismiss();
    controller.open(2);
    expect(controller.getSnapshot()).toBe(before);
    pending.resolve(ok);
    await submitted;
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('結果不明の間は理由を固定し、同じ操作として送り直す', async () => {
    const { controller, dependencies, cancel } = setup([unavailable, ok]);
    controller.open(3);
    controller.change('合成の理由');
    await controller.submit();
    expect(controller.getSnapshot().dialog).toMatchObject({
      phase: 'retry',
      problem: 'unknown',
      uncertain: true,
    });
    expect(dependencies.onOutdated).not.toHaveBeenCalled();
    controller.change('別の理由');
    await controller.submit();
    expect(cancel.mock.calls).toEqual([
      request('operation-1', 3, '合成の理由'),
      request('operation-1', 3, '合成の理由'),
    ]);
    expect(controller.getSnapshot().notice).toBe('cancelled');
  });

  it('結果不明のままやめたら、その可能性を伝えて読み直し、次は新しい操作にする', async () => {
    const { controller, dependencies, cancel } = setup([unavailable, ok]);
    controller.open(3);
    await controller.submit();
    controller.dismiss();
    expect(controller.getSnapshot()).toMatchObject({
      dialog: null,
      notice: 'maybe-cancelled',
    });
    expect(dependencies.onOutdated).toHaveBeenCalledTimes(1);
    controller.open(4);
    expect(controller.getSnapshot()).toMatchObject({
      notice: 'none',
      dialog: { uncertain: false },
    });
    await controller.submit();
    expect(cancel.mock.calls[1]).toEqual(request('operation-2', 4, null));
  });

  it.each(['conflict', 'not-found'] as const)(
    '%sなら確認を閉じて読み直し、次は新しい操作にする',
    async (status) => {
      const { controller, dependencies, cancel } = setup([{ status }, ok]);
      controller.open(1);
      await controller.submit();
      expect(controller.getSnapshot()).toMatchObject({
        dialog: null,
        notice: status,
      });
      expect(dependencies.onOutdated).toHaveBeenCalledTimes(1);
      controller.open(2);
      await controller.submit();
      expect(cancel.mock.calls[1]).toEqual(request('operation-2', 2, null));
    },
  );

  it('受け付けられなかっただけなら読み直さず、次は新しい操作にする', async () => {
    const { controller, dependencies, cancel } = setup([
      { status: 'rejected' },
      ok,
    ]);
    controller.open(1);
    await controller.submit();
    expect(controller.getSnapshot()).toMatchObject({
      dialog: null,
      notice: 'rejected',
    });
    expect(dependencies.onOutdated).not.toHaveBeenCalled();
    controller.open(1);
    await controller.submit();
    expect(cancel.mock.calls[1]).toEqual(request('operation-2', 1, null));
  });

  it('結果不明の後の拒否では、取り消していないと言わずに読み直す', async () => {
    const { controller, dependencies } = setup([
      unavailable,
      { status: 'rejected' },
    ]);
    controller.open(1);
    await controller.submit();
    await controller.submit();
    expect(controller.getSnapshot()).toMatchObject({
      dialog: null,
      notice: 'maybe-cancelled',
    });
    expect(dependencies.onOutdated).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['limited', 'rate-limited'],
    ['unavailable', 'session-unavailable'],
  ] as const)(
    '送る前にSession確認が%sなら送らず、理由を直して送り直せる',
    async (status, problem) => {
      const { controller, dependencies, cancel } = setup(
        [ok],
        [{ status } as Session],
      );
      controller.open(1);
      await controller.submit();
      expect(cancel).not.toHaveBeenCalled();
      expect(controller.getSnapshot().dialog).toMatchObject({
        phase: 'retry',
        problem,
        uncertain: false,
      });
      controller.change('合成の理由');
      await controller.submit();
      expect(cancel.mock.calls).toEqual([
        request('operation-1', 1, '合成の理由'),
      ]);
      expect(dependencies.onOutdated).toHaveBeenCalledTimes(1);
    },
  );

  it('結果不明の後に送る前で止まっても、結果不明のまま理由を固定する', async () => {
    const { controller } = setup(
      [unavailable],
      [session, { status: 'limited' } as Session],
    );
    controller.open(1);
    await controller.submit();
    await controller.submit();
    controller.change('別の理由');
    expect(controller.getSnapshot().dialog).toMatchObject({
      phase: 'retry',
      problem: 'rate-limited',
      uncertain: true,
      reason: '',
    });
  });

  it.each([
    ['Session確認', [], [{ status: 'required' } as Session]],
    [
      'Mutationの応答',
      [{ status: 'authentication-required' } as Result],
      [session],
    ],
  ])(
    '%sで未認証と分かったら、確認を閉じてログイン画面へ移し、その間は開けない',
    async (_, results, sessions) => {
      const { controller, dependencies } = setup(results, sessions);
      controller.open(1);
      await controller.submit();
      controller.open(1);
      expect(controller.getSnapshot()).toEqual({
        dialog: null,
        redirecting: true,
        notice: 'none',
      });
      expect(dependencies.onAuthenticationRequired).toHaveBeenCalledTimes(1);
      expect(dependencies.onOutdated).not.toHaveBeenCalled();
    },
  );
});
