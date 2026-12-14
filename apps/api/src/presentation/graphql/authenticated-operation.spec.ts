import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedActor } from '../../shared/application/authentication/authentication-ports.js';
import type {
  InvitationRate,
  InvitationRateDecision,
} from '../../shared/application/authentication/invitation-rate-ports.js';
import { createAuthenticationTransactionScopes } from '../../shared/infrastructure/authentication/postgres/authentication-transaction-scopes.js';
import {
  createAuthenticatedOperation,
  type GraphQLAuthenticationService,
} from './authenticated-operation.js';
import { PublicGraphQLError } from './public-graphql-error.js';

const secret = (n: number) => Buffer.alloc(32, n).toString('base64url');
const actor: AuthenticatedActor = {
  actorSubject: '00000000-0000-4000-8000-000000000317',
  absoluteExpiresAt: 604_801_000,
  csrf: secret(5),
};
const query = { operation: { operation: 'query' } } as const;
const mutation = { operation: { operation: 'mutation' } } as const;

/** 実Scope Adapterでlease内serialize・commit後返却を模す偽Service。 */
const leaseService = (
  outcome:
    'authenticated' | 'unauthenticated' | 'commit-fails' = 'authenticated',
) => {
  const events: string[] = [];
  const calls = vi.fn<(secret: unknown, usage: string) => void>();
  const withAuthenticatedActor: GraphQLAuthenticationService['withAuthenticatedActor'] =
    async (sessionSecret, usage, callback) => {
      calls(sessionSecret, usage);
      events.push(`lease:${usage}`);
      if (outcome === 'unauthenticated') return { status: 'unauthenticated' };
      const lease = createAuthenticationTransactionScopes().open({
        query: () =>
          Promise.resolve({
            rows: [],
            rowCount: 0,
            command: 'SELECT',
            oid: 0,
            fields: [],
          }),
      });
      try {
        const value = await callback(actor, lease.scope);
        lease.seal();
        lease.assertResult(value);
        lease.assertCommittable();
        if (outcome === 'commit-fails') {
          events.push('auth-commit-failed');
          return { status: 'unavailable' };
        }
        events.push('auth-commit');
        return { status: 'authenticated', value };
      } catch {
        events.push('auth-rollback');
        return { status: 'unavailable' };
      } finally {
        lease.close();
      }
    };
  const service: GraphQLAuthenticationService & { calls: typeof calls } = {
    withAuthenticatedActor,
    calls,
  };
  return { service, events };
};
const security = {
  equalSecrets: vi.fn((left: string, right: string) => left === right),
};
const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(PublicGraphQLError);
    return (error as PublicGraphQLError).code;
  }
  throw new Error('公開Errorを期待した');
};

describe('AuthenticatedOperation', () => {
  it('Queryはactivity lease内で業務を実行し、認証commit後に値を返す', async () => {
    const { service, events } = leaseService();
    const operation = createAuthenticatedOperation({
      service,
      security,
      sessionSecret: secret(9),
      csrfToken: null,
    });

    const value = await operation.run(query, (current) => {
      events.push('business');
      expect(current).toEqual({ actorSubject: actor.actorSubject });
      return Promise.resolve({ groups: 1 });
    });

    expect(value).toEqual({ groups: 1 });
    expect(events).toEqual(['lease:activity', 'business', 'auth-commit']);
    expect(service.calls).toHaveBeenCalledWith(secret(9), 'activity');
  });

  it('業務へ渡すActorはactorSubjectだけで、CSRFや期限を含まない', async () => {
    const { service } = leaseService();
    const operation = createAuthenticatedOperation({
      service,
      security,
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });
    await operation.run(mutation, (current) => {
      expect(Object.keys(current)).toEqual(['actorSubject']);
      expect(Object.isFrozen(current)).toBe(true);
      return Promise.resolve(null);
    });
  });

  it('Mutationはlease内でCSRFを定数時間照合し、一致したときだけ業務を実行する', async () => {
    const { service, events } = leaseService();
    const operation = createAuthenticatedOperation({
      service,
      security,
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });

    await expect(
      operation.run(mutation, () => {
        events.push('business');
        return Promise.resolve('created');
      }),
    ).resolves.toBe('created');
    expect(security.equalSecrets).toHaveBeenCalledWith(actor.csrf, secret(5));
    expect(events).toEqual(['lease:activity', 'business', 'auth-commit']);
  });

  it('MutationのCSRF不一致は業務を実行せず、認証をrollbackしてREQUEST_REJECTED', async () => {
    const { service, events } = leaseService();
    const work = vi.fn();
    const operation = createAuthenticatedOperation({
      service,
      security,
      sessionSecret: secret(9),
      csrfToken: secret(6),
    });

    await expect(code(operation.run(mutation, work))).resolves.toBe(
      'REQUEST_REJECTED',
    );
    expect(work).not.toHaveBeenCalled();
    expect(events).toEqual(['lease:activity', 'auth-rollback']);
  });

  it.each([null, 'short', `${secret(5)}x`])(
    'MutationのCSRF欠落・形式不正(%s)はleaseを開かずREQUEST_REJECTED',
    async (csrfToken) => {
      const { service } = leaseService();
      const operation = createAuthenticatedOperation({
        service,
        security,
        sessionSecret: secret(9),
        csrfToken,
      });

      await expect(code(operation.run(mutation, vi.fn()))).resolves.toBe(
        'REQUEST_REJECTED',
      );
      expect(service.calls).not.toHaveBeenCalled();
    },
  );

  it('本人性なしはAUTHENTICATION_REQUIRED、業務は実行しない', async () => {
    const { service } = leaseService('unauthenticated');
    const work = vi.fn();
    const operation = createAuthenticatedOperation({
      service,
      security,
      sessionSecret: undefined,
      csrfToken: null,
    });

    await expect(code(operation.run(query, work))).resolves.toBe(
      'AUTHENTICATION_REQUIRED',
    );
    expect(work).not.toHaveBeenCalled();
  });

  it('業務の公開Errorは認証commit後にそのまま返す', async () => {
    const { service, events } = leaseService();
    const operation = createAuthenticatedOperation({
      service,
      security,
      sessionSecret: secret(9),
      csrfToken: null,
    });

    await expect(
      code(
        operation.run(query, () =>
          Promise.reject(new PublicGraphQLError('NOT_FOUND')),
        ),
      ),
    ).resolves.toBe('NOT_FOUND');
    expect(events).toEqual(['lease:activity', 'auth-commit']);
  });

  it('業務の予期しない例外は認証をrollbackしSERVICE_UNAVAILABLE（原因を返さない）', async () => {
    const { service, events } = leaseService();
    const operation = createAuthenticatedOperation({
      service,
      security,
      sessionSecret: secret(9),
      csrfToken: null,
    });

    await expect(
      code(operation.run(query, () => Promise.reject(new Error('SQL secret')))),
    ).resolves.toBe('SERVICE_UNAVAILABLE');
    expect(events).toEqual(['lease:activity', 'auth-rollback']);
  });

  it('業務commit後に認証commitが失敗したら結果不明としてSERVICE_UNAVAILABLE', async () => {
    const { service, events } = leaseService('commit-fails');
    const operation = createAuthenticatedOperation({
      service,
      security,
      sessionSecret: secret(9),
      csrfToken: null,
    });

    await expect(
      code(
        operation.run(query, () => {
          events.push('business-commit');
          return Promise.resolve('value');
        }),
      ),
    ).resolves.toBe('SERVICE_UNAVAILABLE');
    expect(events).toEqual([
      'lease:activity',
      'business-commit',
      'auth-commit-failed',
    ]);
  });

  it('能力が注入されていなければleaseを開かずSERVICE_UNAVAILABLE', async () => {
    const operation = createAuthenticatedOperation({
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });
    const work = vi.fn();

    await expect(code(operation.run(mutation, work))).resolves.toBe(
      'SERVICE_UNAVAILABLE',
    );
    expect(work).not.toHaveBeenCalled();
  });

  it('Query／Mutation以外の実行種別は業務を実行しない', async () => {
    const { service } = leaseService();
    const operation = createAuthenticatedOperation({
      service,
      security,
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });

    await expect(
      code(
        operation.run({ operation: { operation: 'subscription' } }, vi.fn()),
      ),
    ).resolves.toBe('SERVICE_UNAVAILABLE');
    expect(service.calls).not.toHaveBeenCalled();
  });
});

describe('AuthenticatedOperationの招待Rate予約（ADR recipient-invitation-public-contract §7）', () => {
  /**
   * 予約を記録し、指定の判断を返す偽のRate。予約の引数は呼出し後に`reserve.mock.calls`で確かめる
   * （ここでassertすると、失敗が予約の障害として吸収されるため）。
   */
  const fakeRate = (
    events: string[],
    decision: InvitationRateDecision['status'] | 'throws' = 'allowed',
  ) => {
    const reserve = vi.fn<InvitationRate['reserve']>((operation) => {
      events.push(`reserve:${operation}`);
      if (decision === 'throws')
        return Promise.reject(new Error('rate db down'));
      return Promise.resolve({ status: decision });
    });
    return { reserve };
  };

  it('受諾（Mutation）はlease内のCSRF照合の後、業務の前に予約する', async () => {
    const { service, events } = leaseService();
    const rate = fakeRate(events);
    const csrf = vi.fn((left: string, right: string) => {
      events.push('csrf');
      return left === right;
    });
    const operation = createAuthenticatedOperation({
      service,
      security: { equalSecrets: csrf },
      rate,
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });

    await expect(
      operation.run(
        mutation,
        () => {
          events.push('business');
          return Promise.resolve('accepted');
        },
        'invitation-accept',
      ),
    ).resolves.toBe('accepted');
    expect(events).toEqual([
      'lease:activity',
      'csrf',
      'reserve:invitation-accept',
      'business',
      'auth-commit',
    ]);
    // 予算のKeyはClientの値ではなく、lease内で確かめた本人のactorSubject。
    expect(rate.reserve).toHaveBeenCalledExactlyOnceWith(
      'invitation-accept',
      actor.actorSubject,
    );
  });

  it('一覧（Query）はCSRFを照合せず、本人性の確立後・業務の前に予約する', async () => {
    const { service, events } = leaseService();
    const rate = fakeRate(events);
    const operation = createAuthenticatedOperation({
      service,
      security,
      rate,
      sessionSecret: secret(9),
      csrfToken: null,
    });

    await operation.run(
      query,
      () => {
        events.push('business');
        return Promise.resolve([]);
      },
      'pending-invitation-list',
    );
    expect(events).toEqual([
      'lease:activity',
      'reserve:pending-invitation-list',
      'business',
      'auth-commit',
    ]);
    expect(rate.reserve).toHaveBeenCalledExactlyOnceWith(
      'pending-invitation-list',
      actor.actorSubject,
    );
  });

  it('CSRF不一致では予約せず業務も実行しない（本人の予算を減らさせない）', async () => {
    const { service, events } = leaseService();
    const rate = fakeRate(events);
    const work = vi.fn();
    const operation = createAuthenticatedOperation({
      service,
      security,
      rate,
      sessionSecret: secret(9),
      csrfToken: secret(6),
    });

    await expect(
      code(operation.run(mutation, work, 'invitation-accept')),
    ).resolves.toBe('REQUEST_REJECTED');
    expect(rate.reserve).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
    expect(events).toEqual(['lease:activity', 'auth-rollback']);
  });

  it('本人性がなければ予約しない', async () => {
    const { service, events } = leaseService('unauthenticated');
    const rate = fakeRate(events);
    const operation = createAuthenticatedOperation({
      service,
      security,
      rate,
      sessionSecret: undefined,
      csrfToken: null,
    });

    await expect(
      code(operation.run(query, vi.fn(), 'pending-invitation-list')),
    ).resolves.toBe('AUTHENTICATION_REQUIRED');
    expect(rate.reserve).not.toHaveBeenCalled();
  });

  it.each([
    ['limited', 'RATE_LIMITED'],
    ['unavailable', 'SERVICE_UNAVAILABLE'],
    ['throws', 'SERVICE_UNAVAILABLE'],
  ] as const)(
    '予約が%sなら業務を実行せず、認証leaseをrollbackして%s',
    async (decision, expected) => {
      const { service, events } = leaseService();
      const rate = fakeRate(events, decision);
      const work = vi.fn();
      const operation = createAuthenticatedOperation({
        service,
        security,
        rate,
        sessionSecret: secret(9),
        csrfToken: secret(5),
      });

      await expect(
        code(operation.run(mutation, work, 'invitation-accept')),
      ).resolves.toBe(expected);
      expect(work).not.toHaveBeenCalled();
      expect(rate.reserve).toHaveBeenCalledExactlyOnceWith(
        'invitation-accept',
        actor.actorSubject,
      );
      // rollbackなのでidleを延長せず、allow Auditも書かない。
      expect(events).toEqual([
        'lease:activity',
        'reserve:invitation-accept',
        'auth-rollback',
      ]);
    },
  );

  it('予約の判断が想定外の形なら業務を実行せずSERVICE_UNAVAILABLE', async () => {
    const { service, events } = leaseService();
    const work = vi.fn();
    const operation = createAuthenticatedOperation({
      service,
      security,
      rate: {
        reserve: () =>
          Promise.resolve({ status: 'ok' } as unknown as {
            status: 'allowed';
          }),
      },
      sessionSecret: secret(9),
      csrfToken: null,
    });

    await expect(
      code(operation.run(query, work, 'pending-invitation-list')),
    ).resolves.toBe('SERVICE_UNAVAILABLE');
    expect(work).not.toHaveBeenCalled();
    expect(events).toEqual(['lease:activity', 'auth-rollback']);
  });

  it('予約を求めたのにRate能力が未注入なら、leaseを開かずSERVICE_UNAVAILABLE', async () => {
    const { service } = leaseService();
    const work = vi.fn();
    const operation = createAuthenticatedOperation({
      service,
      security,
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });

    await expect(
      code(operation.run(mutation, work, 'invitation-accept')),
    ).resolves.toBe('SERVICE_UNAVAILABLE');
    expect(service.calls).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
  });

  it('予約を指定しない業務（既存のcreateGroup・myGroups）はRateを呼ばない', async () => {
    const { service, events } = leaseService();
    const rate = fakeRate(events);
    const operation = createAuthenticatedOperation({
      service,
      security,
      rate,
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });

    await operation.run(mutation, () => Promise.resolve('created'));
    await operation.run(query, () => Promise.resolve('listed'));
    expect(rate.reserve).not.toHaveBeenCalled();
  });

  it('予約できる操作は一覧・受諾だけに型で限る', () => {
    const operation = createAuthenticatedOperation({
      sessionSecret: secret(9),
      csrfToken: null,
    });
    // `run`の第3引数の型をそのまま使い、`run`のSignatureが広がったら使われない指示としてtypecheckで落とす。
    const reserveFor = (reservation: Parameters<typeof operation.run>[2]) =>
      operation.run(query, vi.fn(), reservation).catch(() => {});
    // コード3操作とコード入力は専用lease内で予約するので、ここでは指定できない。
    // @ts-expect-error 発行は専用leaseで予約する
    void reserveFor('recipient-code-issue');
    // @ts-expect-error 状態確認は専用leaseで予約する
    void reserveFor('recipient-code-inspect');
    // @ts-expect-error 取消は専用leaseで予約する
    void reserveFor('recipient-code-revoke');
    // @ts-expect-error コード入力は専用leaseで予約する
    void reserveFor('recipient-code-use');
  });
});
