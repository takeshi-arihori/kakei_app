import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createApp, type CreateAppOptions } from './app.js';

describe('Hono API', () => {
  const app = createApp();

  it('GET /healthでLivenessを返す', async () => {
    const response = await app.request('/health');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'ok' });
  });

  it('POST /graphqlでAPI疎通状態を返す', async () => {
    const response = await app.request('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-kakei-request': '1' },
      body: JSON.stringify({
        query: 'query ApiStatus { apiStatus { status } }',
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      data: { apiStatus: { status: 'ok' } },
    });
  });

  describe('Group ManagementのGraphQL能力（#312）', () => {
    const myGroups = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-kakei-request': '1',
        cookie: 'kakei_dev_auth_session=session',
      },
      body: JSON.stringify({ query: '{ myGroups { hasMore } }' }),
    };
    const withLease = (
      groupManagement?: CreateAppOptions['groupManagement'],
      expenseRecording?: CreateAppOptions['expenseRecording'],
    ) => {
      const calls: string[] = [];
      const configured = createApp({
        graphql: {
          origin: 'http://localhost:3000',
          profile: 'local-development',
          service: {
            withAuthenticatedActor: (_secret, usage) => {
              calls.push(usage);
              return Promise.resolve({ status: 'unauthenticated' });
            },
          },
          security: {
            createRequestId: () => randomUUID(),
            equalSecrets: () => false,
          },
        },
        groupManagement,
        expenseRecording,
      });
      return { configured, calls };
    };
    const codeOf = async (response: Response) => {
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        errors: { extensions: { code: string } }[];
      };
      return body.errors[0]?.extensions.code;
    };

    it('通常main（能力なし）ではmyGroupsをSERVICE_UNAVAILABLEで封鎖する', async () => {
      expect(await codeOf(await app.request('/graphql', myGroups))).toBe(
        'SERVICE_UNAVAILABLE',
      );
    });

    it('Use Case未注入なら認証能力があってもleaseを開かずSERVICE_UNAVAILABLE', async () => {
      const { configured, calls } = withLease();
      expect(await codeOf(await configured.request('/graphql', myGroups))).toBe(
        'SERVICE_UNAVAILABLE',
      );
      expect(calls).toEqual([]);
    });

    it('注入したUse Caseは認証lease（activity）の後ろに接続される', async () => {
      const { configured, calls } = withLease({
        commands: { createGroup: () => Promise.reject(new Error('unused')) },
        queries: { listMyGroups: () => Promise.reject(new Error('unused')) },
      });
      expect(await codeOf(await configured.request('/graphql', myGroups))).toBe(
        'AUTHENTICATION_REQUIRED',
      );
      expect(calls).toEqual(['activity']);
    });

    const pendingInvitations = {
      ...myGroups,
      body: JSON.stringify({ query: '{ myPendingInvitations { hasMore } }' }),
    };
    const unused = () => Promise.reject(new Error('unused'));
    const recipientInvitations = {
      codeEntries: { create: unused },
      pendingInvitations: { listMyPendingInvitations: unused },
      acceptances: { accept: unused },
    };

    it('通常mainと招待の組が未注入の構成では、本人Pending一覧をleaseを開かずに封鎖する（#337。注入は開発Compositionだけ、#338）', async () => {
      expect(
        await codeOf(await app.request('/graphql', pendingInvitations)),
      ).toBe('SERVICE_UNAVAILABLE');
      const { configured, calls } = withLease({
        commands: { createGroup: unused },
        queries: { listMyGroups: unused },
      });
      expect(
        await codeOf(await configured.request('/graphql', pendingInvitations)),
      ).toBe('SERVICE_UNAVAILABLE');
      expect(calls).toEqual([]);
    });

    it('通常mainではコード入力・受諾・取消のMutationを照合先のないOriginとして実行前に403で拒否する（#337、#360）', async () => {
      const ids = {
        groupId: '3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
        expectedVersion: 1,
        operationId: '7d3f6c2a-1b4e-4f8a-9c0d-2e5f6a7b8c9d',
      };
      for (const [query, input] of [
        [
          'mutation M($input: CreateInvitationFromRecipientCodeInput!) { createInvitationFromRecipientCode(input: $input) { groupId } }',
          { ...ids, code: Buffer.alloc(32, 7).toString('base64url') },
        ],
        [
          'mutation M($input: AcceptInvitationInput!) { acceptInvitation(input: $input) { groupId } }',
          { ...ids, invitationId: '9c8b7a6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d' },
        ],
        [
          'mutation M($input: CancelInvitationInput!) { cancelInvitation(input: $input) { groupId } }',
          { ...ids, invitationId: '9c8b7a6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d' },
        ],
      ] as const) {
        const response = await app.request('/graphql', {
          ...myGroups,
          headers: {
            ...myGroups.headers,
            origin: 'http://localhost:3000',
            'x-csrf-token': Buffer.alloc(32, 5).toString('base64url'),
          },
          body: JSON.stringify({ query, variables: { input } }),
        });
        expect(response.status).toBe(403);
        const body = (await response.json()) as {
          errors: { extensions: { code: string } }[];
        };
        expect(body.errors[0]?.extensions.code).toBe('REQUEST_REJECTED');
      }
    });

    const overview = {
      ...myGroups,
      body: JSON.stringify({
        query:
          '{ group(groupId: "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d") { version } }',
      }),
    };

    it('通常mainと概要・取消の組が未注入の構成では、Group概要をleaseを開かずに封鎖する（#360）', async () => {
      expect(await codeOf(await app.request('/graphql', overview))).toBe(
        'SERVICE_UNAVAILABLE',
      );
      const { configured, calls } = withLease({
        commands: { createGroup: unused },
        queries: { listMyGroups: unused },
        recipientInvitations,
      });
      expect(await codeOf(await configured.request('/graphql', overview))).toBe(
        'SERVICE_UNAVAILABLE',
      );
      expect(calls).toEqual([]);
    });

    it('注入した概要・取消の組は、招待Rateがなくても認証leaseの後ろに接続される（#360）', async () => {
      const { configured, calls } = withLease({
        commands: { createGroup: unused },
        queries: { listMyGroups: unused },
        ownerInvitations: {
          overviews: { getGroupOverview: unused },
          cancellations: { cancel: unused },
        },
      });
      expect(await codeOf(await configured.request('/graphql', overview))).toBe(
        'AUTHENTICATION_REQUIRED',
      );
      expect(calls).toEqual(['activity']);
    });

    it('招待の組を注入しても招待Rateがなければ、予約を素通りさせずleaseを開かない（#337）', async () => {
      const { configured, calls } = withLease({
        commands: { createGroup: unused },
        queries: { listMyGroups: unused },
        recipientInvitations,
      });
      expect(
        await codeOf(await configured.request('/graphql', pendingInvitations)),
      ).toBe('SERVICE_UNAVAILABLE');
      expect(calls).toEqual([]);
    });

    it('Expense Recordingは通常mainと未注入の構成で封鎖し、注入すると認証leaseの後ろに接続する（#388）', async () => {
      const expenses = {
        ...myGroups,
        body: JSON.stringify({
          query:
            '{ groupExpenses(groupId: "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d") { hasMore } }',
        }),
      };
      const closed = withLease();
      for (const target of [app, closed.configured])
        expect(await codeOf(await target.request('/graphql', expenses))).toBe(
          'SERVICE_UNAVAILABLE',
        );
      expect(closed.calls).toEqual([]);

      const opened = withLease(undefined, {
        registrations: { register: unused },
        lists: { list: unused },
      });
      expect(
        await codeOf(await opened.configured.request('/graphql', expenses)),
      ).toBe('AUTHENTICATION_REQUIRED');
      expect(opened.calls).toEqual(['activity']);
    });
  });

  describe('招待コード3操作のGraphQL能力（#335）', () => {
    const graphqlRequest = (
      query: string,
      headers: Record<string, string> = {},
    ) => ({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-kakei-request': '1',
        cookie: 'kakei_dev_auth_session=session',
        ...headers,
      },
      body: JSON.stringify({ query }),
    });
    const bodyOf = async (response: Response) =>
      (await response.json()) as {
        data?: unknown;
        errors: { extensions: { code: string } }[];
      };

    it('通常main（能力なし）ではmyRecipientCodeをSERVICE_UNAVAILABLEで封鎖する', async () => {
      const response = await app.request(
        '/graphql',
        graphqlRequest('{ myRecipientCode { codeId } }'),
      );

      expect(response.status).toBe(200);
      const body = await bodyOf(response);
      expect(body.errors[0]?.extensions.code).toBe('SERVICE_UNAVAILABLE');
      expect(body.data).toEqual({ myRecipientCode: null });
    });

    it('通常mainでは発行・取消のMutationを照合先のないOriginとして実行前に403で拒否する', async () => {
      for (const query of [
        'mutation { issueRecipientCode { codeId } }',
        'mutation { revokeRecipientCode(input: { codeId: "5b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e" }) { status } }',
      ]) {
        const response = await app.request(
          '/graphql',
          graphqlRequest(query, {
            origin: 'http://localhost:3000',
            'x-csrf-token': Buffer.alloc(32, 5).toString('base64url'),
          }),
        );
        expect(response.status).toBe(403);
        expect((await bodyOf(response)).errors[0]?.extensions.code).toBe(
          'REQUEST_REJECTED',
        );
      }
    });

    it('注入した能力は、GraphQLの本人性能力とともに専用leaseへ接続され、認証leaseを開かない', async () => {
      const calls: string[] = [];
      const configured = createApp({
        graphql: {
          origin: 'http://localhost:3000',
          profile: 'local-development',
          service: {
            withAuthenticatedActor: () => {
              calls.push('authenticated-operation');
              return Promise.resolve({ status: 'unauthenticated' });
            },
          },
          security: {
            createRequestId: () => randomUUID(),
            equalSecrets: () => false,
          },
        },
        recipientCodes: {
          sessions: {
            inspect: () => {
              calls.push('inspect');
              return Promise.resolve({ status: 'unauthenticated' });
            },
            issue: () => Promise.reject(new Error('unused')),
            revoke: () => Promise.reject(new Error('unused')),
          },
          clock: { now: () => 0 },
        },
      });

      const response = await configured.request(
        '/graphql',
        graphqlRequest('{ myRecipientCode { codeId } }', {
          cookie: `kakei_dev_auth_session=${Buffer.alloc(32, 9).toString('base64url')}`,
        }),
      );

      expect((await bodyOf(response)).errors[0]?.extensions.code).toBe(
        'AUTHENTICATION_REQUIRED',
      );
      expect(calls).toEqual(['inspect']);
    });
  });

  it('POST /graphqlはX-Kakei-Requestなしを403で拒否する（#304）', async () => {
    const response = await app.request('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'query ApiStatus { apiStatus { status } }',
      }),
    });

    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toMatchObject({
      errors: [{ extensions: { code: 'REQUEST_REJECTED' } }],
    });
  });

  describe('/graphqlの入口制限（#293）', () => {
    const apiStatusQuery = encodeURIComponent('{ apiStatus { status } }');

    it('GETはapiStatusでも405＋Allow: POSTで、GraphiQLのHTMLを返さない', async () => {
      for (const accept of ['application/json', 'text/html']) {
        const response = await app.request(`/graphql?query=${apiStatusQuery}`, {
          headers: { accept },
        });
        expect(response.status).toBe(405);
        expect(response.headers.get('allow')).toBe('POST');
        expect(response.headers.get('content-type')).toMatch(
          /^application\/json/,
        );
        expect(await response.text()).not.toMatch(/<html|graphiql/i);
      }
    });

    it('formの単純Requestは実行せず415を返す', async () => {
      const response = await app.request('/graphql', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-kakei-request': '1',
        },
        body: `query=${apiStatusQuery}`,
      });
      expect(response.status).toBe(415);
      await expect(response.json()).resolves.toMatchObject({
        errors: [{ extensions: { code: 'INVALID_REQUEST' } }],
      });
    });

    it('introspectionは400、成功を含む全Responseにno-store／nosniffを付ける', async () => {
      const rejected = await app.request('/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-kakei-request': '1' },
        body: JSON.stringify({ query: '{ __schema { types { name } } }' }),
      });
      expect(rejected.status).toBe(400);
      const accepted = await app.request('/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-kakei-request': '1' },
        body: JSON.stringify({ query: '{ apiStatus { status } }' }),
      });
      expect(accepted.status).toBe(200);
      for (const response of [rejected, accepted]) {
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      }
    });
  });

  describe('/graphqlのCORS（同一Origin方針）', () => {
    const otherOrigin = 'https://evil.example';
    const corsResponseHeaders = [
      'access-control-allow-origin',
      'access-control-allow-credentials',
      'access-control-allow-methods',
      'access-control-allow-headers',
    ];

    it('他Originからのpreflightを許可せずCORS Headerを返さない', async () => {
      const response = await app.request('/graphql', {
        method: 'OPTIONS',
        headers: {
          origin: otherOrigin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      });

      expect(response.status).toBe(405);
      for (const name of corsResponseHeaders)
        expect(response.headers.has(name), name).toBe(false);
    });

    it('他OriginのOrigin付きPOSTを403で拒否しCORS Headerを返さない', async () => {
      const response = await app.request('/graphql', {
        method: 'POST',
        headers: {
          origin: otherOrigin,
          'content-type': 'application/json',
          'x-kakei-request': '1',
        },
        body: JSON.stringify({
          query: 'query ApiStatus { apiStatus { status } }',
        }),
      });

      expect(response.status).toBe(403);

      for (const name of corsResponseHeaders)
        expect(response.headers.has(name), name).toBe(false);
    });

    it('GraphQL能力が未注入なら同一OriginのOrigin付きPOSTも照合先がなく403', async () => {
      const response = await app.request('/graphql', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
          'x-kakei-request': '1',
        },
        body: JSON.stringify({
          query: 'query ApiStatus { apiStatus { status } }',
        }),
      });

      expect(response.status).toBe(403);
    });

    it('同一Origin転送のOrigin付きPOSTは能力の設定Originと一致すれば成功しCORS Headerを返さない', async () => {
      const configured = createApp({
        graphql: {
          origin: 'http://localhost:3000',
          profile: 'local-development',
          service: {
            withAuthenticatedActor: () =>
              Promise.resolve({ status: 'unavailable' }),
          },
          security: {
            createRequestId: () => randomUUID(),
            equalSecrets: () => false,
          },
        },
      });
      const response = await configured.request('/graphql', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
          'x-kakei-request': '1',
        },
        body: JSON.stringify({
          query: 'query ApiStatus { apiStatus { status } }',
        }),
      });

      expect(response.status).toBe(200);
      for (const name of corsResponseHeaders)
        expect(response.headers.has(name), name).toBe(false);
      await expect(response.json()).resolves.toEqual({
        data: { apiStatus: { status: 'ok' } },
      });
    });
  });

  it.each([
    ['POST', '/auth/google/attempt'],
    ['POST', '/auth/google/login'],
    ['GET', '/auth/session'],
    ['POST', '/auth/logout'],
  ])(
    'Capability未設定の%s %sは認証を有効にせず503を返す',
    async (method, path) => {
      const response = await app.request(path, { method });
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toMatchObject({
        error: {
          code: 'AUTHENTICATION_UNAVAILABLE',
          requestId: expect.any(String) as unknown,
        },
      });
    },
  );
});
