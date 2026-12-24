import { describe, expect, it, vi } from 'vitest';
import type {
  IssuedRecipientCode,
  RecipientCodeResult,
  RecipientCodeStatus,
  RevokeRecipientCodeStatus,
} from './graphql/recipient-code-response';
import type { RecipientCodeClient } from './graphql/recipient-code-client';
import {
  RecipientCodeController,
  type RecipientCodeDependencies,
  type SessionInspection,
} from './recipient-code-controller';

const issued: IssuedRecipientCode = {
  code: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  codeId: '0f8e2d4c-6b1a-4c3e-8d2f-1a2b3c4d5e6f',
  expiresAt: '2026-12-18T01:10:00.000Z',
};
const now = Date.parse('2026-12-18T01:00:00.000Z');
const csrf = 'synthetic-csrf-token';
const session: SessionInspection = {
  status: 'ok',
  value: { csrfToken: csrf, expiresAt: now + 3_600_000 },
};
const issuedStatus = (codeId = issued.codeId): RecipientCodeStatus => ({
  codeId,
  state: 'ISSUED',
  expiresAt: issued.expiresAt,
});

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

const setup = (
  initial: RecipientCodeStatus | null = null,
  overrides: Partial<RecipientCodeDependencies> = {},
) => {
  const timers: { delay: number; callback: () => void; cancelled: boolean }[] =
    [];
  const client = {
    inspect: vi
      .fn<RecipientCodeClient['inspect']>()
      .mockResolvedValue({ status: 'ok', value: issuedStatus() }),
    issue: vi
      .fn<RecipientCodeClient['issue']>()
      .mockResolvedValue({ status: 'ok', value: issued }),
    revoke: vi
      .fn<RecipientCodeClient['revoke']>()
      .mockResolvedValue({ status: 'ok', value: 'REVOKED' }),
  };
  const dependencies: RecipientCodeDependencies = {
    inspectSession: vi.fn().mockResolvedValue(session),
    client,
    writeClipboard: vi.fn().mockResolvedValue(undefined),
    now: () => now,
    schedule: (delay, callback) => {
      const timer = { delay, callback, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    onAuthenticationRequired: vi.fn(),
    ...overrides,
  };
  const controller = new RecipientCodeController(initial, dependencies);
  controller.attach();
  const active = () => timers.filter((timer) => !timer.cancelled);
  return { controller, client, dependencies, timers, active };
};

describe('招待コードの発行', () => {
  it('Session確認で得たCSRF Tokenで1回だけ発行し、原値を表示する', async () => {
    const { controller, client, dependencies } = setup();

    await controller.issue();

    expect(dependencies.inspectSession).toHaveBeenCalledTimes(1);
    expect(client.issue).toHaveBeenCalledExactlyOnceWith(csrf);
    expect(controller.getSnapshot()).toEqual({
      display: { kind: 'shown', ...issued },
      phase: 'idle',
      notice: 'issued',
    });
  });

  it('送信中に重ねて押しても、発行は1回だけ送る', async () => {
    const pending = deferred<RecipientCodeResult<IssuedRecipientCode>>();
    const { controller, client } = setup(null, {});
    client.issue.mockReturnValueOnce(pending.promise);

    const first = controller.issue();
    await controller.issue();
    pending.resolve({ status: 'ok', value: issued });
    await first;

    expect(client.issue).toHaveBeenCalledTimes(1);
  });

  it('結果不明では自動で再送せず、状態確認を1回だけ行う', async () => {
    const { controller, client } = setup();
    client.issue.mockResolvedValueOnce({ status: 'unavailable' });
    client.inspect.mockResolvedValueOnce({
      status: 'ok',
      value: issuedStatus('1a2b3c4d-5e6f-4a1b-9c2d-3e4f5a6b7c8d'),
    });

    await controller.issue();

    expect(client.issue).toHaveBeenCalledTimes(1);
    expect(client.inspect).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot()).toMatchObject({
      display: {
        kind: 'issued',
        codeId: '1a2b3c4d-5e6f-4a1b-9c2d-3e4f5a6b7c8d',
      },
      notice: 'issue-hidden',
    });
  });

  it('結果不明の後の状態確認も失敗したら、確認できなかったと伝える', async () => {
    const { controller, client } = setup();
    client.issue.mockResolvedValueOnce({ status: 'unavailable' });
    client.inspect.mockResolvedValueOnce({ status: 'rate-limited' });

    await controller.issue();

    expect(controller.getSnapshot()).toEqual({
      display: { kind: 'unknown' },
      phase: 'idle',
      notice: 'issue-unconfirmed',
    });
  });

  it.each([
    ['unavailable', 'session-unavailable'],
    ['rejected', 'session-unavailable'],
    ['restart', 'session-unavailable'],
    ['limited', 'rate-limited'],
  ] as const)(
    'Session確認が%sならMutationを送らず%sを伝える',
    async (status, notice) => {
      const inspection = (
        status === 'limited' ? { status, retryAt: now + 60_000 } : { status }
      ) as SessionInspection;
      const { controller, client } = setup(null, {
        inspectSession: vi.fn().mockResolvedValue(inspection),
      });

      await controller.issue();

      expect(client.issue).not.toHaveBeenCalled();
      expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', notice });
    },
  );

  it.each([['rejected'], ['rate-limited']] as const)(
    '発行の%sは自動で再試行しない',
    async (status) => {
      const { controller, client } = setup();
      client.issue.mockResolvedValueOnce({ status });

      await controller.issue();

      expect(client.issue).toHaveBeenCalledTimes(1);
      expect(client.inspect).not.toHaveBeenCalled();
      expect(controller.getSnapshot()).toMatchObject({
        phase: 'idle',
        notice: status,
      });
    },
  );

  it.each([
    [
      'Session確認',
      { inspectSession: vi.fn().mockResolvedValue({ status: 'required' }) },
      undefined,
      0,
    ],
    ['発行', {}, { status: 'authentication-required' } as const, 1],
  ])(
    '%sで未認証ならログイン画面へ移し、以後は送らない',
    async (_, overrides, issueResult, issued) => {
      const { controller, client, dependencies } = setup(null, overrides);
      if (issueResult) client.issue.mockResolvedValueOnce(issueResult);

      await controller.issue();
      await controller.issue();
      await controller.revoke();
      await controller.refresh();

      expect(dependencies.onAuthenticationRequired).toHaveBeenCalledTimes(1);
      expect(controller.getSnapshot().phase).toBe('redirecting');
      expect(client.issue).toHaveBeenCalledTimes(issued);
      expect(client.revoke).not.toHaveBeenCalled();
      expect(client.inspect).not.toHaveBeenCalled();
    },
  );
});

describe('招待コードの取消', () => {
  it('表示中のコードのcodeIdとCSRF Tokenで取り消し、使えない状態にする', async () => {
    const { controller, client } = setup();
    await controller.issue();

    await controller.revoke();

    expect(client.revoke).toHaveBeenCalledExactlyOnceWith(issued.codeId, csrf);
    expect(controller.getSnapshot()).toEqual({
      display: { kind: 'inactive' },
      phase: 'idle',
      notice: 'revoked',
    });
  });

  it('結果不明なら同じcodeIdで再試行できる', async () => {
    const { controller, client } = setup(issuedStatus());
    client.revoke
      .mockResolvedValueOnce({ status: 'unavailable' })
      .mockResolvedValueOnce({
        status: 'ok',
        value: 'ALREADY_INACTIVE' as RevokeRecipientCodeStatus,
      });

    await controller.revoke();
    expect(controller.getSnapshot()).toMatchObject({
      display: { kind: 'issued', codeId: issued.codeId },
      notice: 'revoke-unknown',
    });
    await controller.revoke();

    expect(client.revoke.mock.calls).toEqual([
      [issued.codeId, csrf],
      [issued.codeId, csrf],
    ]);
    expect(controller.getSnapshot()).toMatchObject({
      display: { kind: 'inactive' },
      notice: 'already-inactive',
    });
  });

  it('取り消せるコードがなければ送らない', async () => {
    const { controller, client, dependencies } = setup(null);
    await controller.revoke();
    expect(dependencies.inspectSession).not.toHaveBeenCalled();
    expect(client.revoke).not.toHaveBeenCalled();
  });
});

describe('コピー', () => {
  it('押したときだけ、表示中の原値をClipboardへ書く', async () => {
    const { controller, dependencies } = setup();
    await controller.issue();
    expect(dependencies.writeClipboard).not.toHaveBeenCalled();

    await controller.copy();

    expect(dependencies.writeClipboard).toHaveBeenCalledExactlyOnceWith(
      issued.code,
    );
    expect(controller.getSnapshot().notice).toBe('copied');
  });

  it('Clipboardへ書けなければ、手でのコピーを案内する', async () => {
    const { controller } = setup(null, {
      writeClipboard: vi.fn().mockRejectedValue(new Error('denied')),
    });
    await controller.issue();

    await controller.copy();

    expect(controller.getSnapshot().notice).toBe('copy-failed');
  });

  it('原値を表示していなければ書かない', async () => {
    const { controller, dependencies } = setup(issuedStatus());
    await controller.copy();
    expect(dependencies.writeClipboard).not.toHaveBeenCalled();
  });
});

describe('古い表示の消去', () => {
  it('期限までのTimerを1つだけ置き、到達したら原値を消す', async () => {
    const { controller, active } = setup();
    await controller.issue();

    expect(active().map((timer) => timer.delay)).toEqual([600_000]);
    active()[0].callback();

    expect(controller.getSnapshot()).toEqual({
      display: { kind: 'inactive' },
      phase: 'idle',
      notice: 'expired',
    });
    expect(active()).toHaveLength(0);
  });

  it('期限を過ぎて届いた発行結果は、すぐに消すTimerにする', async () => {
    const { controller, active } = setup(null, {
      now: () => Date.parse(issued.expiresAt) + 1,
    });
    await controller.issue();
    expect(active().map((timer) => timer.delay)).toEqual([0]);
  });

  it('状態確認で別のコードと分かったら原値を消し、Timerを付け替える', async () => {
    const other = '1a2b3c4d-5e6f-4a1b-9c2d-3e4f5a6b7c8d';
    const { controller, client, timers } = setup();
    await controller.issue();
    client.inspect.mockResolvedValueOnce({
      status: 'ok',
      value: {
        codeId: other,
        state: 'ISSUED',
        expiresAt: '2026-12-18T01:20:00.000Z',
      },
    });

    await controller.refresh();

    expect(controller.getSnapshot()).toMatchObject({
      display: { kind: 'issued', codeId: other },
      notice: 'stale',
    });
    expect(timers.map((timer) => [timer.delay, timer.cancelled])).toEqual([
      [600_000, true],
      [1_200_000, false],
    ]);
  });

  it('実行中の状態確認は1つにまとめる', async () => {
    const pending = deferred<RecipientCodeResult<RecipientCodeStatus | null>>();
    const { controller, client } = setup();
    client.inspect.mockReturnValueOnce(pending.promise);

    const first = controller.refresh();
    await controller.refresh();
    pending.resolve({ status: 'ok', value: null });
    await first;

    expect(client.inspect).toHaveBeenCalledTimes(1);
  });

  it('発行より前に始めた状態確認の結果は、発行した表示を消さない', async () => {
    const pending = deferred<RecipientCodeResult<RecipientCodeStatus | null>>();
    const { controller, client } = setup();
    client.inspect.mockReturnValueOnce(pending.promise);

    const refresh = controller.refresh();
    await controller.issue();
    pending.resolve({ status: 'ok', value: null });
    await refresh;

    expect(controller.getSnapshot()).toMatchObject({
      display: { kind: 'shown', codeId: issued.codeId },
      notice: 'issued',
    });
  });

  it('取消より前に始めた状態確認の結果は、取消の結果を上書きしない', async () => {
    const pending = deferred<RecipientCodeResult<RecipientCodeStatus | null>>();
    const { controller, client } = setup(issuedStatus());
    client.inspect.mockReturnValueOnce(pending.promise);

    const refresh = controller.refresh();
    await controller.revoke();
    pending.resolve({ status: 'ok', value: issuedStatus() });
    await refresh;

    expect(controller.getSnapshot()).toEqual({
      display: { kind: 'inactive' },
      phase: 'idle',
      notice: 'revoked',
    });
  });

  it('状態確認の失敗は表示を変えず、未認証だけログイン画面へ移す', async () => {
    const { controller, client, dependencies } = setup();
    await controller.issue();
    const before = controller.getSnapshot();
    client.inspect.mockResolvedValueOnce({ status: 'unavailable' });

    await controller.refresh();
    expect(controller.getSnapshot()).toBe(before);

    client.inspect.mockResolvedValueOnce({ status: 'authentication-required' });
    await controller.refresh();
    expect(dependencies.onAuthenticationRequired).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().display).toEqual({
      kind: 'issued',
      codeId: issued.codeId,
      expiresAt: issued.expiresAt,
    });
  });

  it('外している間（pagehide・bfcache）は状態確認をせず、付け直すと離れていた間の変化を反映する', async () => {
    const { controller, client } = setup();
    await controller.issue();

    controller.detach();
    expect(controller.getSnapshot().display).toEqual({
      kind: 'issued',
      codeId: issued.codeId,
      expiresAt: issued.expiresAt,
    });
    await controller.refresh();
    expect(client.inspect).not.toHaveBeenCalled();

    controller.attach();
    client.inspect.mockResolvedValueOnce({
      status: 'ok',
      value: { ...issuedStatus(), state: 'CONSUMED' },
    });
    await controller.refresh();
    expect(controller.getSnapshot().display).toEqual({ kind: 'consumed' });
  });

  it('外した後（unmount）は原値を消してTimerを止め、遅れて届いた発行結果も原値なしで持つ', async () => {
    const pending = deferred<RecipientCodeResult<IssuedRecipientCode>>();
    const { controller, client, active } = setup(issuedStatus());
    expect(active()).toHaveLength(1);
    client.issue.mockReturnValueOnce(pending.promise);

    const issuing = controller.issue();
    controller.detach();
    pending.resolve({
      status: 'ok',
      value: { ...issued, codeId: '1a2b3c4d-5e6f-4a1b-9c2d-3e4f5a6b7c8d' },
    });
    await issuing;

    expect(controller.getSnapshot()).toEqual({
      display: {
        kind: 'issued',
        codeId: '1a2b3c4d-5e6f-4a1b-9c2d-3e4f5a6b7c8d',
        expiresAt: issued.expiresAt,
      },
      phase: 'idle',
      notice: 'none',
    });
    expect(active()).toHaveLength(0);
  });

  it('付け直すと（StrictModeの再実行）、期限のTimerを置き直す', () => {
    const { controller, active } = setup(issuedStatus());
    controller.detach();
    controller.attach();
    expect(active()).toHaveLength(1);
  });

  it('SSR中とHydration中はServerの状態を返す', async () => {
    const { controller } = setup(issuedStatus());
    await controller.issue();
    expect(controller.getServerSnapshot()).toEqual({
      display: {
        kind: 'issued',
        codeId: issued.codeId,
        expiresAt: issued.expiresAt,
      },
      phase: 'idle',
      notice: 'none',
    });
  });
});
