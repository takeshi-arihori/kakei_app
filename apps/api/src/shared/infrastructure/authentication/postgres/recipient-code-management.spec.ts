import { describe, expect, it, vi } from 'vitest';

import type { RecipientCodeSessionLeasePort } from '../../../application/authentication/recipient-code-ports.js';
import { SessionCredential } from '../../../application/authentication/session-credential.js';
import { createPostgresRecipientCodeStore } from './postgres-recipient-code-store.js';

const credential = () =>
  SessionCredential.parse(
    Buffer.alloc(32, 1).toString('base64url'),
    Buffer.alloc(32, 2).toString('base64url'),
  )!;

const setup = (
  leases: Pick<RecipientCodeSessionLeasePort, 'withActor' | 'inspectActor'>,
) => {
  const query = vi.fn();
  const generate = vi.fn(() => new Uint8Array(32));
  const allocate = vi.fn();
  const onAlert = vi.fn();
  const unavailable = () => Promise.reject(new Error('合成: 呼出し禁止'));
  const store = createPostgresRecipientCodeStore({
    leases,
    participants: { query },
    guard: vi.fn(),
    digests: {
      identity: unavailable,
      attemptCookie: unavailable,
      sessionCookie: unavailable,
      actorState: unavailable,
      verifyActorState: unavailable,
      auditActor: unavailable,
      auditAttempt: unavailable,
      auditSession: unavailable,
      deletedActor: unavailable,
    },
    crypto: {
      lookup: unavailable,
      verifyLookup: unavailable,
      recordMac: unavailable,
      verifyRecord: unavailable,
      checkRecord: unavailable,
      audit: unavailable,
    },
    entropy: {
      generate,
      codeId: () => '10000000-0000-4000-8000-000000000001',
    },
    stateKeys: { allocate },
    onAlert,
  });
  return { store, query, generate, allocate, onAlert };
};

describe('招待コード管理の本人性境界', () => {
  it('未認証なら秘密値/Record鍵を発行せず、コードSQLも実行しない', async () => {
    const f = setup({
      withActor: () => Promise.resolve({ status: 'unauthenticated' }),
      inspectActor: () => Promise.resolve({ status: 'unauthenticated' }),
    });
    expect(await f.store.issue(credential(), { now: () => 1000 })).toEqual({
      status: 'unauthenticated',
    });
    expect(f.generate).not.toHaveBeenCalled();
    expect(f.allocate).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
  });

  it.each(['issue', 'revoke'] as const)(
    'leaseのCSRF拒否（%s）はそのまま返し、拒否Auditを重ねずAlertも出さない',
    async (action) => {
      const inspectActor = vi.fn(() =>
        Promise.resolve({ status: 'unauthenticated' as const }),
      );
      const given = credential();
      const withActor = vi.fn(() =>
        Promise.resolve({ status: 'csrf-rejected' as const }),
      );
      const f = setup({ withActor, inspectActor });
      const clock = { now: () => 1000 };
      expect(
        action === 'issue'
          ? await f.store.issue(given, clock)
          : await f.store.revoke(
              given,
              '10000000-0000-4000-8000-000000000001',
              clock,
            ),
      ).toEqual({ status: 'csrf-rejected' });
      expect(withActor).toHaveBeenCalledTimes(1);
      expect((withActor.mock.calls[0] as unknown[])[0]).toBe(given);
      expect(inspectActor).not.toHaveBeenCalled();
      expect(f.onAlert).not.toHaveBeenCalled();
      expect(f.generate).not.toHaveBeenCalled();
      expect(f.allocate).not.toHaveBeenCalled();
      expect(f.query).not.toHaveBeenCalled();
    },
  );

  it.each(['issue', 'revoke', 'inspect'] as const)(
    'leaseのRate超過（%s）は操作ごとの予約名で受け、拒否Auditを重ねずAlertも出さない',
    async (action) => {
      const limited = () =>
        Promise.resolve({ status: 'rate-limited' as const });
      const withActor = vi.fn(limited);
      const inspectActor = vi.fn(limited);
      const f = setup({ withActor, inspectActor });
      const given = credential();
      const clock = { now: () => 1000 };
      expect(
        action === 'issue'
          ? await f.store.issue(given, clock)
          : action === 'revoke'
            ? await f.store.revoke(
                given,
                '10000000-0000-4000-8000-000000000001',
                clock,
              )
            : await f.store.inspect(given, clock),
      ).toEqual({ status: 'rate-limited' });
      const used = action === 'inspect' ? inspectActor : withActor;
      const other = action === 'inspect' ? withActor : inspectActor;
      expect(used).toHaveBeenCalledTimes(1);
      expect((used.mock.calls[0] as unknown[]).slice(0, 2)).toEqual([
        given,
        `recipient-code-${action}`,
      ]);
      expect(other).not.toHaveBeenCalled();
      expect(f.onAlert).not.toHaveBeenCalled();
      expect(f.generate).not.toHaveBeenCalled();
      expect(f.allocate).not.toHaveBeenCalled();
      expect(f.query).not.toHaveBeenCalled();
    },
  );

  it('結果不明の後の拒否Auditは、予約しない状態確認leaseで保存する', async () => {
    const withActor = vi.fn(() =>
      Promise.resolve({ status: 'unavailable' as const }),
    );
    const inspectActor = vi.fn(() =>
      Promise.resolve({ status: 'unavailable' as const }),
    );
    const f = setup({ withActor, inspectActor });
    expect(await f.store.issue(credential(), { now: () => 1000 })).toEqual({
      status: 'unavailable',
    });
    expect((withActor.mock.calls[0] as unknown[])[1]).toBe(
      'recipient-code-issue',
    );
    expect(inspectActor).toHaveBeenCalledTimes(1);
    expect((inspectActor.mock.calls[0] as unknown[])[1]).toBeNull();
    expect(f.onAlert).toHaveBeenCalledTimes(1);
  });
});
