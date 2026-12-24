import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { PoolConfig } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { GraphQLAuthenticationService } from '../src/presentation/graphql/authenticated-operation.js';
import type { InvitationRate } from '../src/shared/application/authentication/invitation-rate-ports.js';
import { createAuthenticationHttpSecurity } from '../src/shared/infrastructure/authentication/authentication-http-security.js';
import { createDevelopmentBusinessPool } from './development-business-pool.js';
import { createGroupManagementDevelopmentUseCases } from './group-management-development-composition.js';
import { createGroupManagementDevelopmentKeys } from './group-management-development-keys.js';

/** 接続を常に拒否する、pgのClient互換の最小Fake。DBへ接続しない。 */
class RefusingClient extends EventEmitter {
  connect(callback: (error?: Error) => void) {
    setImmediate(() => callback(new Error('synthetic/refused')));
  }
  isConnected() {
    return false;
  }
  end(callback?: () => void) {
    callback?.();
    return Promise.resolve();
  }
}

/** 共有認証と同じ43文字の形式（32 byteのbase64url。最後の6 bitのうち下位2 bitが0）。 */
const secret = () => {
  const bytes = randomBytes(32);
  return bytes.toString('base64url');
};

describe('開発Compositionの/graphqlからGroup Managementまでの接続取得失敗（#314 DC-6）', () => {
  it('createGroup・myGroups・概要・取消（#361）は業務接続を取得できないとSERVICE_UNAVAILABLEになり、認証leaseをrollbackする', async () => {
    const business = createDevelopmentBusinessPool({
      databaseUrl: 'postgresql://user@127.0.0.1:5432/synthetic_auth_dev',
      client: RefusingClient as unknown as PoolConfig['Client'],
    });
    const keys = createGroupManagementDevelopmentKeys();
    const csrf = secret();
    const outcomes: string[] = [];
    // 共有認証の契約（Callbackの例外はrollbackしてunavailable）を模すFake。
    const service: GraphQLAuthenticationService = {
      async withAuthenticatedActor(_secret, _usage, callback) {
        try {
          const value = await callback(
            {
              actorSubject: 'synthetic-314-actor',
              csrf,
              absoluteExpiresAt: Date.now() + 60_000,
            },
            { serialize: (v: unknown) => JSON.stringify(v) } as never,
          );
          outcomes.push('commit');
          return { status: 'authenticated', value };
        } catch {
          outcomes.push('rollback');
          return { status: 'unavailable' };
        }
      },
    };
    const alert = vi.fn();
    const app = createApp({
      graphql: {
        origin: 'http://localhost:3000',
        profile: 'local-development',
        service: business.guard(service),
        security: createAuthenticationHttpSecurity(),
      },
      groupManagement: createGroupManagementDevelopmentUseCases({
        pool: business.pool,
        keys,
        onIntegrityAlert: alert,
        onOverviewIntegrityAlert: alert,
      }),
    });
    const send = async (query: string) => {
      const response = await app.request('/graphql', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost:3000',
          'X-Kakei-Request': '1',
          'Content-Type': 'application/json',
          Cookie: 'kakei_dev_auth_session=' + secret(),
          'X-CSRF-Token': csrf,
        },
        body: JSON.stringify({ query }),
      });
      return (await response.json()) as {
        data?: unknown;
        errors?: { extensions?: { code?: string } }[];
      };
    };
    try {
      for (const query of [
        'mutation { createGroup(input: { operationId: "' +
          randomUUID() +
          '" }) { groupId } }',
        'query { myGroups { items { groupId } hasMore } }',
        'query { group(groupId: "' + randomUUID() + '") { groupId } }',
        'mutation { cancelInvitation(input: { groupId: "' +
          randomUUID() +
          '", invitationId: "' +
          randomUUID() +
          '", expectedVersion: 1, operationId: "' +
          randomUUID() +
          '" }) { groupId } }',
      ]) {
        const body = await send(query);
        expect(body.errors?.map((e) => e.extensions?.code)).toEqual([
          'SERVICE_UNAVAILABLE',
        ]);
        expect(JSON.stringify(body)).not.toMatch(/synthetic|refused/);
      }
      // どのOperationも業務接続の取得失敗で認証leaseをrollbackした。
      expect(outcomes).toEqual(Array(4).fill('rollback'));
      expect(alert).not.toHaveBeenCalled();
    } finally {
      keys.dispose();
      await business.end();
    }
  });

  it('招待の一覧・受諾も、予約の後に業務接続を取得できないとSERVICE_UNAVAILABLEになり、認証leaseをrollbackする（#338）', async () => {
    const business = createDevelopmentBusinessPool({
      databaseUrl: 'postgresql://user@127.0.0.1:5432/synthetic_auth_dev',
      client: RefusingClient as unknown as PoolConfig['Client'],
    });
    const keys = createGroupManagementDevelopmentKeys();
    const csrf = secret();
    const outcomes: string[] = [];
    const service: GraphQLAuthenticationService = {
      async withAuthenticatedActor(_secret, _usage, callback) {
        try {
          const value = await callback(
            {
              actorSubject: 'synthetic-338-actor',
              csrf,
              absoluteExpiresAt: Date.now() + 60_000,
            },
            { serialize: (v: unknown) => JSON.stringify(v) } as never,
          );
          outcomes.push('commit');
          return { status: 'authenticated', value };
        } catch {
          outcomes.push('rollback');
          return { status: 'unavailable' };
        }
      },
    };
    const reserve = vi.fn<InvitationRate['reserve']>(() =>
      Promise.resolve({ status: 'allowed' }),
    );
    const create = vi.fn();
    const pendingAlert = vi.fn();
    const app = createApp({
      graphql: {
        origin: 'http://localhost:3000',
        profile: 'local-development',
        service: business.guard(service),
        security: createAuthenticationHttpSecurity(),
        rate: { reserve },
      },
      groupManagement: createGroupManagementDevelopmentUseCases({
        pool: business.pool,
        keys,
        onIntegrityAlert: vi.fn(),
        onOverviewIntegrityAlert: pendingAlert,
        invitations: {
          codeEntries: { create },
          onIntegrityAlert: pendingAlert,
        },
      }),
    });
    const send = async (query: string) => {
      const response = await app.request('/graphql', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost:3000',
          'X-Kakei-Request': '1',
          'Content-Type': 'application/json',
          Cookie: 'kakei_dev_auth_session=' + secret(),
          'X-CSRF-Token': csrf,
        },
        body: JSON.stringify({ query }),
      });
      return (await response.json()) as {
        errors?: { extensions?: { code?: string } }[];
      };
    };
    try {
      for (const query of [
        'query { myPendingInvitations { items { invitationId } hasMore } }',
        'mutation { acceptInvitation(input: { groupId: "' +
          randomUUID() +
          '", invitationId: "' +
          randomUUID() +
          '", expectedVersion: 1, operationId: "' +
          randomUUID() +
          '" }) { groupId } }',
      ]) {
        const body = await send(query);
        expect(body.errors?.map((e) => e.extensions?.code)).toEqual([
          'SERVICE_UNAVAILABLE',
        ]);
        expect(JSON.stringify(body)).not.toMatch(/synthetic|refused/);
      }
      // 予約は認証leaseの中で業務接続より前に行い、業務接続の取得失敗でleaseをrollbackした。
      expect(reserve.mock.calls.map(([operation]) => operation)).toEqual([
        'pending-invitation-list',
        'invitation-accept',
      ]);
      expect(outcomes).toEqual(['rollback', 'rollback']);
      expect(create).not.toHaveBeenCalled();
      expect(pendingAlert).not.toHaveBeenCalled();
    } finally {
      keys.dispose();
      await business.end();
    }
  });
});
