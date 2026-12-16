import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  PUBLIC_ROOT_FIELDS,
  createGraphQLEntry,
} from '../../../presentation/graphql/graphql-entry.js';
import type { GraphQLAuthenticationService } from '../../../presentation/graphql/authenticated-operation.js';
import { PublicGraphQLError } from '../../../presentation/graphql/public-graphql-error.js';
import { createGraphQLSchema } from '../../../presentation/graphql/schema.js';
import type { AuthenticatedActor } from '../../../shared/application/authentication/authentication-ports.js';
import type { AuthenticationSerializedValue } from '../../../shared/application/authentication/authentication-transaction-scope.js';
import type {
  InvitationRate,
  InvitationRateOperation,
} from '../../../shared/application/authentication/invitation-rate-ports.js';
import { RecipientCodeSecret } from '../../../shared/application/authentication/recipient-code-input.js';
import {
  isSessionCredential,
  openSessionCredential,
} from '../../../shared/application/authentication/session-credential.js';
import { createAuthenticationTransactionScopes } from '../../../shared/infrastructure/authentication/postgres/authentication-transaction-scopes.js';
import {
  ActorSubject,
  GroupId,
  InvitationId,
  ParticipantId,
  UtcInstant,
} from '../../domain/group.js';
import { GroupCommandApplicationError } from '../../application/group-command-service.js';
import {
  RecipientInvitationAcceptanceApplicationError,
  type RecipientInvitationAcceptanceApplicationErrorCode,
} from '../../application/use-cases/accept-recipient-invitation.js';
import {
  MyPendingInvitationListApplicationError,
  type MyPendingInvitation,
  type MyPendingInvitationList,
} from '../../application/use-cases/list-my-pending-invitations.js';
import type {
  GroupManagementGraphQLUseCases,
  RecipientInvitationGraphQLUseCases,
} from './group-management-resolvers.js';
import type { CodeEntryRejectionStatus } from './group-public-error.js';

const origin = 'http://localhost:3000';
const cookieName = 'kakei_dev_auth_session';
const secret = (n: number) => Buffer.alloc(32, n).toString('base64url');
const actor: AuthenticatedActor = {
  actorSubject: '00000000-0000-4000-8000-000000000337',
  absoluteExpiresAt: 604_801_000,
  csrf: secret(5),
};
const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const groupId = '3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const invitationId = '9c8b7a6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';
const operationId = '7d3f6c2a-1b4e-4f8a-9c0d-2e5f6a7b8c9d';
const code = secret(7);
const int32Max = 2 ** 31 - 1;

type PublicCode = ConstructorParameters<typeof PublicGraphQLError>[0];
type Invitations = RecipientInvitationGraphQLUseCases;

const create = vi.fn<Invitations['codeEntries']['create']>();
const listMyPendingInvitations =
  vi.fn<Invitations['pendingInvitations']['listMyPendingInvitations']>();
const accept = vi.fn<Invitations['acceptances']['accept']>();
const createGroup =
  vi.fn<GroupManagementGraphQLUseCases['commands']['createGroup']>();
const listMyGroups =
  vi.fn<GroupManagementGraphQLUseCases['queries']['listMyGroups']>();
const invitations: Invitations = {
  codeEntries: { create },
  pendingInvitations: { listMyPendingInvitations },
  acceptances: { accept },
};
/** Group ManagementのUse Case。`null`なら招待の組を注入しない。 */
const useCases = (
  recipientInvitations: Invitations | null = invitations,
): GroupManagementGraphQLUseCases => ({
  commands: { createGroup },
  queries: { listMyGroups },
  ...(recipientInvitations ? { recipientInvitations } : {}),
});

afterEach(() => {
  create.mockReset();
  listMyPendingInvitations.mockReset();
  accept.mockReset();
  createGroup.mockReset();
  listMyGroups.mockReset();
});

/** 予約の呼出しを記録し、指定の判断を返す招待Rate。 */
const rateOf = (status: 'allowed' | 'limited' | 'throws' = 'allowed') => {
  const reserve = vi.fn<InvitationRate['reserve']>(() =>
    status === 'throws'
      ? Promise.reject(new Error('rate store down'))
      : Promise.resolve({ status }),
  );
  return { reserve };
};

const setup = (
  options: {
    useCases?: GroupManagementGraphQLUseCases | null;
    authCommit?: 'ok' | 'fail';
    rate?: ReturnType<typeof rateOf> | null;
  } = {},
) => {
  // 一覧・受諾の認証lease（activity）を記録する。コード入力は専用leaseなのでここを通らない。
  const lease = vi.fn<(sessionSecret: unknown, usage: string) => void>();
  const order: string[] = [];
  const withAuthenticatedActor: GraphQLAuthenticationService['withAuthenticatedActor'] =
    async (sessionSecret, usage, callback) => {
      lease(sessionSecret, usage);
      order.push('lease');
      if (sessionSecret === undefined) return { status: 'unauthenticated' };
      const scopes = createAuthenticationTransactionScopes().open({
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
        const value = await callback(actor, scopes.scope);
        scopes.seal();
        scopes.assertResult(value);
        scopes.assertCommittable();
        if (options.authCommit === 'fail') return { status: 'unavailable' };
        order.push('auth-commit');
        return { status: 'authenticated', value };
      } catch {
        order.push('auth-rollback');
        return { status: 'unavailable' };
      } finally {
        scopes.close();
      }
    };
  const rate = options.rate === undefined ? rateOf() : options.rate;
  const handler = createGraphQLEntry({
    schema: createGraphQLSchema(
      options.useCases === null
        ? {}
        : { groupManagement: options.useCases ?? useCases() },
    ),
    publicRootFields: PUBLIC_ROOT_FIELDS,
    capability: {
      origin,
      profile: 'local-development',
      service: { withAuthenticatedActor },
      security: {
        createRequestId: () => '6f1c2f8e-3b1a-4c5d-9e7f-0a1b2c3d4e5f',
        equalSecrets: (left, right) => left === right,
      },
      ...(rate ? { rate } : {}),
    },
  });
  // 未注入の構成でも「呼ばれていない」を同じ形で確かめられるよう、呼ばれないfakeを返す。
  const reserve = rate?.reserve ?? rateOf().reserve;
  return { handler, lease, order, reserve };
};

const session = { cookie: `${cookieName}=${secret(9)}` };
const mutationHeaders = { ...session, origin, 'x-csrf-token': secret(5) };
/** Session Cookieのない変更系Request。専用leaseより前の検査を、認証の結果と区別して確かめる。 */
const withoutSession = { origin, 'x-csrf-token': secret(5) };
const post = (
  query: string,
  headers: Record<string, string>,
  variables?: Record<string, unknown>,
): Request =>
  new Request('http://127.0.0.1:3001/graphql', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-kakei-request': '1',
      ...headers,
    },
    body: JSON.stringify(variables ? { query, variables } : { query }),
  });

const entryMutation = /* GraphQL */ `
  mutation Entry($input: CreateInvitationFromRecipientCodeInput!) {
    createInvitationFromRecipientCode(input: $input) {
      groupId
      invitationId
    }
  }
`;
const pendingQuery = /* GraphQL */ `
  query {
    myPendingInvitations {
      items {
        invitationId
        groupId
        groupVersion
        invitedAt
        expiresAt
        activeParticipantCount
      }
      hasMore
    }
  }
`;
const acceptMutation = /* GraphQL */ `
  mutation Accept($input: AcceptInvitationInput!) {
    acceptInvitation(input: $input) {
      groupId
    }
  }
`;

const readBody = async (response: Response) => {
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  return (await response.json()) as Record<string, unknown>;
};
/** 公開Errorの形（固定文・code・requestIdだけ、locations／pathなし）を確かめる。 */
const expectPublicError = async (
  response: Response,
  publicCode: PublicCode,
  status = 200,
) => {
  expect(response.status).toBe(status);
  const body = await readBody(response);
  expect(body).toEqual({
    errors: [
      {
        message: new PublicGraphQLError(publicCode).message,
        extensions: {
          code: publicCode,
          requestId: expect.stringMatching(uuidV4) as unknown,
        },
      },
    ],
    ...(status === 200 ? { data: null } : {}),
  });
  return JSON.stringify(body);
};

const entryInput = (overrides: Record<string, unknown> = {}) => ({
  input: { code, groupId, expectedVersion: 3, operationId, ...overrides },
});
const acceptInput = (overrides: Record<string, unknown> = {}) => ({
  input: {
    groupId,
    invitationId,
    expectedVersion: 4,
    operationId,
    ...overrides,
  },
});
/** 認証Scopeが確定した本文の代わり（Brandは型だけなので、Testでは本文だけを持たせる）。 */
const serialized = (body: string) =>
  ({ body }) as AuthenticationSerializedValue;
/** コード入力のUse Caseが確定する本文（内部の保存結果。`version`を含む）。 */
const createdBody = (overrides: Record<string, unknown> = {}) => ({
  status: 'authenticated' as const,
  value: serialized(
    JSON.stringify({
      kind: 'InvitationCreated',
      groupId,
      invitationId,
      version: 4,
      ...overrides,
    }),
  ),
});

const at = (iso: string) => UtcInstant.from(new Date(iso));
const pending = (
  overrides: Partial<MyPendingInvitation> = {},
): MyPendingInvitation =>
  Object.freeze({
    invitationId: InvitationId.from(invitationId),
    groupId: GroupId.from(groupId),
    groupVersion: 5,
    invitedAt: at('2026-12-10T01:02:03.004Z'),
    expiresAt: at('2026-12-17T01:02:03.004Z'),
    activeParticipantCount: 2,
    ...overrides,
  });
const accepted = () =>
  Object.freeze({
    kind: 'InvitationAccepted' as const,
    groupId: GroupId.from(groupId),
    invitationId: InvitationId.from(invitationId),
    participantId: ParticipantId.from('participant-secret-9'),
    version: 6,
  });

const invalidUuids = [
  ['大文字', groupId.toUpperCase()],
  ['UUIDv1', '3a1b2c3d-4e5f-1a6b-8c7d-9e0f1a2b3c4d'],
  ['variant不正', '3a1b2c3d-4e5f-4a6b-7c7d-9e0f1a2b3c4d'],
  ['前後空白', ` ${groupId}`],
  ['空', ''],
  ['UUIDでない', 'group-1'],
] as const;
const invalidVersions = [0, -1] as const;
const invalidCodes = [
  ['42文字', code.slice(0, 42)],
  ['44文字', `${code}A`],
  ['padding', `${code.slice(0, 42)}=`],
  ['再Encodeと一致しない末尾', `${code.slice(0, 42)}B`],
  ['前後空白', ` ${code.slice(1)}`],
  ['空', ''],
] as const;

describe('Mutation.createInvitationFromRecipientCode（ADR recipient-invitation-public-contract §2・§3）', () => {
  it('専用leaseへCSRF付きhandleと固定した入力だけを渡し、groupIdとinvitationIdだけを返す', async () => {
    create.mockResolvedValue(createdBody());
    const { handler, lease, reserve } = setup();

    const response = await handler(
      post(entryMutation, mutationHeaders, entryInput()),
    );

    expect(response.status).toBe(200);
    expect(await readBody(response)).toEqual({
      data: { createInvitationFromRecipientCode: { groupId, invitationId } },
    });
    // 共通の認証leaseを入れ子にせず、予約は専用leaseに任せる（1 Requestにつき1回）。
    expect(lease).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledOnce();
    const [command] = create.mock.calls[0];
    expect(Object.keys(command).sort()).toEqual([
      'code',
      'credential',
      'expectedVersion',
      'groupId',
      'operationId',
    ]);
    expect(Object.isFrozen(command)).toBe(true);
    expect(isSessionCredential(command.credential)).toBe(true);
    expect(openSessionCredential(command.credential)).toEqual({
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });
    expect(command.code).toBeInstanceOf(RecipientCodeSecret);
    expect(Buffer.from(command.code.copyBytes()).toString('base64url')).toBe(
      code,
    );
    expect(command.groupId.equals(GroupId.from(groupId))).toBe(true);
    expect(command.operationId.value).toBe(operationId);
    expect(command.expectedVersion).toBe(3);
  });

  it('成功本文の`version`はSDLに無く、選択するとINVALID_REQUESTでleaseを呼ばない', async () => {
    const { handler } = setup();

    await expectPublicError(
      await handler(
        post(
          `mutation Entry($input: CreateInvitationFromRecipientCodeInput!) {
            createInvitationFromRecipientCode(input: $input) { groupId version }
          }`,
          mutationHeaders,
          entryInput(),
        ),
      ),
      'INVALID_REQUEST',
      400,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('InputにActor等を持たせられない（未知fieldはINVALID_REQUEST）', async () => {
    const { handler } = setup();

    await expectPublicError(
      await handler(
        post(
          entryMutation,
          mutationHeaders,
          entryInput({ actorSubject: 'someone-else' }),
        ),
      ),
      'INVALID_REQUEST',
      400,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it.each(invalidCodes)(
    'コードが%sなら、未認証でもleaseより前にINVALID_INPUT（IC-PRE-2）',
    async (_label, value) => {
      const { handler } = setup();

      const body = await expectPublicError(
        // Cookieなしでも形式不正を先に返す（形式は公開情報）。
        await handler(
          post(entryMutation, withoutSession, entryInput({ code: value })),
        ),
        'INVALID_INPUT',
      );
      expect(create).not.toHaveBeenCalled();
      if (value.length > 0) expect(body).not.toContain(value.trim());
    },
  );

  it.each(invalidUuids)(
    'groupIdが%sなら、未認証でもleaseより前にINVALID_INPUT',
    async (_label, value) => {
      const { handler } = setup();

      await expectPublicError(
        await handler(
          post(entryMutation, withoutSession, entryInput({ groupId: value })),
        ),
        'INVALID_INPUT',
      );
      expect(create).not.toHaveBeenCalled();
    },
  );

  it.each(invalidUuids)(
    'operationIdが%sなら、未認証でもleaseより前にINVALID_INPUT',
    async (_label, value) => {
      const { handler } = setup();

      await expectPublicError(
        await handler(
          post(
            entryMutation,
            withoutSession,
            entryInput({ operationId: value.replace(groupId, operationId) }),
          ),
        ),
        'INVALID_INPUT',
      );
      expect(create).not.toHaveBeenCalled();
    },
  );

  it.each(invalidVersions)(
    'expectedVersionが%sなら、未認証でもleaseより前にINVALID_INPUT',
    async (value) => {
      const { handler } = setup();

      await expectPublicError(
        await handler(
          post(
            entryMutation,
            withoutSession,
            entryInput({ expectedVersion: value }),
          ),
        ),
        'INVALID_INPUT',
      );
      expect(create).not.toHaveBeenCalled();
    },
  );

  it.each([1, int32Max])(
    'expectedVersionが受理範囲の端（%i）なら、そのままCommandへ渡す',
    async (value) => {
      create.mockResolvedValue(createdBody());
      const { handler } = setup();

      expect(
        await readBody(
          await handler(
            post(
              entryMutation,
              mutationHeaders,
              entryInput({ expectedVersion: value }),
            ),
          ),
        ),
      ).toEqual({
        data: { createInvitationFromRecipientCode: { groupId, invitationId } },
      });
      expect(create).toHaveBeenCalledOnce();
      expect(create.mock.calls[0][0].expectedVersion).toBe(value);
    },
  );

  it('Intの範囲を超えるexpectedVersionは入口のINVALID_REQUESTでleaseを呼ばない', async () => {
    const { handler } = setup();

    await expectPublicError(
      await handler(
        post(
          entryMutation,
          mutationHeaders,
          entryInput({ expectedVersion: int32Max + 1 }),
        ),
      ),
      'INVALID_REQUEST',
      400,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('Session CookieがなければAUTHENTICATION_REQUIREDで専用leaseを呼ばない', async () => {
    const { handler } = setup();

    await expectPublicError(
      await handler(
        post(
          entryMutation,
          { origin, 'x-csrf-token': secret(5) },
          entryInput(),
        ),
      ),
      'AUTHENTICATION_REQUIRED',
    );
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    ['unauthenticated', 'AUTHENTICATION_REQUIRED'],
    ['unavailable', 'SERVICE_UNAVAILABLE'],
    ['csrf-rejected', 'REQUEST_REJECTED'],
    ['rate-limited', 'RATE_LIMITED'],
  ] as const)(
    '専用leaseの共通結果%sは%sへ写像する',
    async (status, publicCode) => {
      create.mockResolvedValue({ status });
      const { handler } = setup();

      await expectPublicError(
        await handler(post(entryMutation, mutationHeaders, entryInput())),
        publicCode,
      );
    },
  );

  it.each([
    ['unavailable-to-actor', 'NOT_FOUND'],
    ['conflict', 'CONFLICT'],
    ['operation-mismatch', 'OPERATION_MISMATCH'],
  ] as const)(
    '業務拒否%sは%sへ写像する（取消と違いNOT_FOUNDを公開する、ADR §3）',
    async (status, publicCode) => {
      create.mockResolvedValue({ status });
      const { handler } = setup();

      const body = await expectPublicError(
        await handler(post(entryMutation, mutationHeaders, entryInput())),
        publicCode,
      );
      expect(body).not.toContain(groupId);
      expect(body).not.toContain(code);
    },
  );

  it('公開Errorへ写す業務拒否の型は、#333の型付き拒否の3値と一致する（追加・綴りの誤りを型で検出する）', () => {
    expectTypeOf<CodeEntryRejectionStatus>().toEqualTypeOf<
      'unavailable-to-actor' | 'conflict' | 'operation-mismatch'
    >();
  });

  it('想定外の結果はSERVICE_UNAVAILABLE', async () => {
    create.mockResolvedValue({ status: 'replayed' } as never);
    const { handler } = setup();

    await expectPublicError(
      await handler(post(entryMutation, mutationHeaders, entryInput())),
      'SERVICE_UNAVAILABLE',
    );
  });

  it.each([
    ['JSONでない', serialized('{')],
    [
      '別の種類',
      serialized(
        JSON.stringify({
          kind: 'InvitationAccepted',
          groupId,
          invitationId,
          version: 4,
        }),
      ),
    ],
    ['入力と別のGroup', createdBody({ groupId: invitationId }).value],
  ])(
    '確定本文が想定外の形（%s）ならSERVICE_UNAVAILABLE',
    async (_label, value) => {
      create.mockResolvedValue({ status: 'authenticated', value });
      const { handler } = setup();

      const body = await expectPublicError(
        await handler(post(entryMutation, mutationHeaders, entryInput())),
        'SERVICE_UNAVAILABLE',
      );
      expect(body).not.toContain(invitationId);
    },
  );

  it.each([
    ['Application Error', new GroupCommandApplicationError('UNAVAILABLE', 'x')],
    ['想定外例外', new Error('database password=hunter2')],
  ])('Use Caseの%sはSERVICE_UNAVAILABLEへmaskする', async (_label, error) => {
    create.mockRejectedValue(error);
    const { handler } = setup();

    const body = await expectPublicError(
      await handler(post(entryMutation, mutationHeaders, entryInput())),
      'SERVICE_UNAVAILABLE',
    );
    expect(body).not.toContain('hunter2');
  });

  it('同じoperationIdの再送はUse Caseが確定した同じ結果を返す', async () => {
    create.mockResolvedValue(createdBody());
    const { handler } = setup();

    const bodies = [];
    for (let i = 0; i < 2; i += 1)
      bodies.push(
        await readBody(
          await handler(post(entryMutation, mutationHeaders, entryInput())),
        ),
      );

    expect(bodies[0]).toEqual(bodies[1]);
    expect(create.mock.calls.map(([c]) => c.operationId.value)).toEqual([
      operationId,
      operationId,
    ]);
  });
});

describe('Query.myPendingInvitations（ADR §2・§5・§6）', () => {
  it('lease内でCSRFなしに1回予約してからActorだけをQueryにし、最小項目だけを返す', async () => {
    const list: MyPendingInvitationList = Object.freeze({
      items: [
        pending(),
        pending({
          invitationId: InvitationId.from(
            '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e',
          ),
          groupId: GroupId.from('1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4f'),
          groupVersion: int32Max,
          invitedAt: at('2026-12-09T00:00:00.000Z'),
          expiresAt: at('2026-12-16T00:00:00.000Z'),
          activeParticipantCount: 3,
        }),
      ],
      hasMore: true,
    });
    listMyPendingInvitations.mockResolvedValue(list);
    const { handler, lease, reserve } = setup();

    // Server Component経路を想定し、Origin・CSRFを付けないQuery。
    const response = await handler(post(pendingQuery, session));

    expect(await readBody(response)).toEqual({
      data: {
        myPendingInvitations: {
          items: [
            {
              invitationId,
              groupId,
              groupVersion: 5,
              invitedAt: '2026-12-10T01:02:03.004Z',
              expiresAt: '2026-12-17T01:02:03.004Z',
              activeParticipantCount: 2,
            },
            {
              invitationId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e',
              groupId: '1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4f',
              groupVersion: int32Max,
              invitedAt: '2026-12-09T00:00:00.000Z',
              expiresAt: '2026-12-16T00:00:00.000Z',
              activeParticipantCount: 3,
            },
          ],
          hasMore: true,
        },
      },
    });
    expect(lease).toHaveBeenCalledExactlyOnceWith(secret(9), 'activity');
    expect(reserve).toHaveBeenCalledExactlyOnceWith(
      'pending-invitation-list' satisfies InvitationRateOperation,
      actor.actorSubject,
    );
    expect(listMyPendingInvitations).toHaveBeenCalledOnce();
    const [query] = listMyPendingInvitations.mock.calls[0];
    expect(Object.keys(query)).toEqual(['actorSubject']);
    expect(
      query.actorSubject.equals(ActorSubject.from(actor.actorSubject)),
    ).toBe(true);
  });

  it('空の一覧はErrorにしない', async () => {
    listMyPendingInvitations.mockResolvedValue({ items: [], hasMore: false });
    const { handler } = setup();

    expect(await readBody(await handler(post(pendingQuery, session)))).toEqual({
      data: { myPendingInvitations: { items: [], hasMore: false } },
    });
  });

  it('Session CookieがなければAUTHENTICATION_REQUIREDで予約もUse Caseも呼ばない', async () => {
    const { handler, reserve } = setup();

    await expectPublicError(
      await handler(post(pendingQuery, {})),
      'AUTHENTICATION_REQUIRED',
    );
    expect(reserve).not.toHaveBeenCalled();
    expect(listMyPendingInvitations).not.toHaveBeenCalled();
  });

  it('予算超過はRATE_LIMITEDで、Use Caseを呼ばず認証をrollbackする', async () => {
    const { handler, order } = setup({ rate: rateOf('limited') });

    await expectPublicError(
      await handler(post(pendingQuery, session)),
      'RATE_LIMITED',
    );
    expect(listMyPendingInvitations).not.toHaveBeenCalled();
    expect(order).toEqual(['lease', 'auth-rollback']);
  });

  it('招待Rateが未注入なら認証leaseを開かずSERVICE_UNAVAILABLE（無制限にしない）', async () => {
    const { handler, lease } = setup({ rate: null });

    await expectPublicError(
      await handler(post(pendingQuery, session)),
      'SERVICE_UNAVAILABLE',
    );
    expect(lease).not.toHaveBeenCalled();
    expect(listMyPendingInvitations).not.toHaveBeenCalled();
  });

  it.each([
    [
      'Application Error',
      new MyPendingInvitationListApplicationError(
        'UNAVAILABLE',
        `x ${groupId}`,
      ),
    ],
    ['想定外例外', new TypeError('decrypt failed')],
  ])('一覧の%sはSERVICE_UNAVAILABLE（NOT_FOUNDを使わない）', async (_l, e) => {
    listMyPendingInvitations.mockRejectedValue(e);
    const { handler } = setup();

    const body = await expectPublicError(
      await handler(post(pendingQuery, session)),
      'SERVICE_UNAVAILABLE',
    );
    expect(body).not.toContain(groupId);
    expect(body).not.toContain('decrypt');
  });

  it.each([
    ['版がIntを超える', { groupVersion: int32Max + 1 }],
    ['版が0', { groupVersion: 0 }],
    ['版が小数', { groupVersion: 1.5 }],
    ['人数が負', { activeParticipantCount: -1 }],
    ['人数がIntを超える', { activeParticipantCount: int32Max + 1 }],
  ])(
    '写像できない値（%s）を含む一覧は一部だけ返さずSERVICE_UNAVAILABLE',
    async (_label, overrides) => {
      listMyPendingInvitations.mockResolvedValue({
        items: [
          pending({
            invitationId: InvitationId.from(
              '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e',
            ),
          }),
          pending(overrides),
        ],
        hasMore: false,
      });
      const { handler } = setup();

      const body = await expectPublicError(
        await handler(post(pendingQuery, session)),
        'SERVICE_UNAVAILABLE',
      );
      expect(body).not.toContain('0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e');
    },
  );
});

describe('Mutation.acceptInvitation（ADR §2・§3・§5）', () => {
  it('lease内でCSRFを照合し1回予約してから、Actorと入力のVOだけでCommandを作りgroupIdだけを返す', async () => {
    accept.mockResolvedValue(accepted());
    const { handler, lease, reserve } = setup();

    const response = await handler(
      post(acceptMutation, mutationHeaders, acceptInput()),
    );

    expect(await readBody(response)).toEqual({
      data: { acceptInvitation: { groupId } },
    });
    expect(lease).toHaveBeenCalledExactlyOnceWith(secret(9), 'activity');
    expect(reserve).toHaveBeenCalledExactlyOnceWith(
      'invitation-accept' satisfies InvitationRateOperation,
      actor.actorSubject,
    );
    expect(accept).toHaveBeenCalledOnce();
    const [command] = accept.mock.calls[0];
    expect(Object.keys(command).sort()).toEqual([
      'actorSubject',
      'expectedVersion',
      'groupId',
      'invitationId',
      'operationId',
    ]);
    expect(
      command.actorSubject.equals(ActorSubject.from(actor.actorSubject)),
    ).toBe(true);
    expect(command.groupId.equals(GroupId.from(groupId))).toBe(true);
    expect(command.invitationId.equals(InvitationId.from(invitationId))).toBe(
      true,
    );
    expect(command.operationId.value).toBe(operationId);
    expect(command.expectedVersion).toBe(4);
  });

  it('participantId・versionはSDLに無く、選択するとINVALID_REQUEST', async () => {
    const { handler, lease } = setup();
    for (const field of ['participantId', 'version', 'invitationId']) {
      await expectPublicError(
        await handler(
          post(
            `mutation Accept($input: AcceptInvitationInput!) {
              acceptInvitation(input: $input) { groupId ${field} }
            }`,
            mutationHeaders,
            acceptInput(),
          ),
        ),
        'INVALID_REQUEST',
        400,
      );
    }
    expect(lease).not.toHaveBeenCalled();
  });

  it.each([
    ['groupId', invalidUuids],
    ['invitationId', invalidUuids],
    ['operationId', invalidUuids],
  ] as const)(
    '%sの形式不正は本人性・CSRF・予約の後にINVALID_INPUT（予算を消費する）',
    async (field, values) => {
      for (const [, value] of values) {
        const { handler, lease, reserve } = setup();

        await expectPublicError(
          await handler(
            post(
              acceptMutation,
              mutationHeaders,
              acceptInput({ [field]: value }),
            ),
          ),
          'INVALID_INPUT',
        );
        expect(lease).toHaveBeenCalledOnce();
        expect(reserve).toHaveBeenCalledOnce();
      }
      expect(accept).not.toHaveBeenCalled();
    },
  );

  it.each(invalidVersions)(
    'expectedVersionが%sなら予約の後にINVALID_INPUT',
    async (value) => {
      const { handler, reserve } = setup();

      await expectPublicError(
        await handler(
          post(
            acceptMutation,
            mutationHeaders,
            acceptInput({ expectedVersion: value }),
          ),
        ),
        'INVALID_INPUT',
      );
      expect(reserve).toHaveBeenCalledOnce();
      expect(accept).not.toHaveBeenCalled();
    },
  );

  it.each([1, int32Max])(
    'expectedVersionが受理範囲の端（%i）なら、そのままCommandへ渡す',
    async (value) => {
      accept.mockResolvedValue(accepted());
      const { handler } = setup();

      expect(
        await readBody(
          await handler(
            post(
              acceptMutation,
              mutationHeaders,
              acceptInput({ expectedVersion: value }),
            ),
          ),
        ),
      ).toEqual({ data: { acceptInvitation: { groupId } } });
      expect(accept).toHaveBeenCalledOnce();
      expect(accept.mock.calls[0][0].expectedVersion).toBe(value);
    },
  );

  it('形式不正でもSession CookieがなければAUTHENTICATION_REQUIREDで予約しない', async () => {
    const { handler, reserve } = setup();

    await expectPublicError(
      await handler(
        post(
          acceptMutation,
          { origin, 'x-csrf-token': secret(5) },
          acceptInput({ groupId: 'group-1' }),
        ),
      ),
      'AUTHENTICATION_REQUIRED',
    );
    expect(reserve).not.toHaveBeenCalled();
  });

  it('CSRFがSessionと一致しなければREQUEST_REJECTEDで予約もUse Caseも呼ばない', async () => {
    const { handler, reserve } = setup();

    await expectPublicError(
      await handler(
        post(
          acceptMutation,
          { ...mutationHeaders, 'x-csrf-token': secret(6) },
          acceptInput(),
        ),
      ),
      'REQUEST_REJECTED',
    );
    expect(reserve).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });

  it.each([
    ['limited', 'RATE_LIMITED'],
    ['throws', 'SERVICE_UNAVAILABLE'],
  ] as const)('予約が%sならUse Caseを呼ばず%s', async (status, publicCode) => {
    const { handler, order } = setup({ rate: rateOf(status) });

    await expectPublicError(
      await handler(post(acceptMutation, mutationHeaders, acceptInput())),
      publicCode,
    );
    expect(accept).not.toHaveBeenCalled();
    expect(order).toEqual(['lease', 'auth-rollback']);
  });

  it.each<[RecipientInvitationAcceptanceApplicationErrorCode, PublicCode]>([
    ['NOT_FOUND', 'NOT_FOUND'],
    ['CONFLICT', 'CONFLICT'],
    ['OPERATION_MISMATCH', 'OPERATION_MISMATCH'],
    ['INVALID_EXPECTED_VERSION', 'INVALID_INPUT'],
    ['UNAVAILABLE', 'SERVICE_UNAVAILABLE'],
  ])('Application Errorの%sは%sへ写像し、認証はcommitする', async (c, p) => {
    accept.mockRejectedValue(
      new RecipientInvitationAcceptanceApplicationError(c, `cause ${groupId}`),
    );
    const { handler, order } = setup();

    const body = await expectPublicError(
      await handler(post(acceptMutation, mutationHeaders, acceptInput())),
      p,
    );
    expect(body).not.toContain(groupId);
    expect(body).not.toContain('cause');
    expect(order).toEqual(['lease', 'auth-commit']);
  });

  it('想定外例外はSERVICE_UNAVAILABLEへmaskし原因を出さない', async () => {
    accept.mockRejectedValue(new Error('database password=hunter2'));
    const { handler } = setup();

    const body = await expectPublicError(
      await handler(post(acceptMutation, mutationHeaders, acceptInput())),
      'SERVICE_UNAVAILABLE',
    );
    expect(body).not.toContain('hunter2');
  });

  it('業務成功後に認証commitが失敗したら結果不明としてSERVICE_UNAVAILABLE', async () => {
    accept.mockResolvedValue(accepted());
    const { handler } = setup({ authCommit: 'fail' });

    const body = await expectPublicError(
      await handler(post(acceptMutation, mutationHeaders, acceptInput())),
      'SERVICE_UNAVAILABLE',
    );
    expect(body).not.toContain(groupId);
  });
});

describe('招待の公開経路の能力が未注入の構成（通常mainは未注入。注入は開発Compositionだけ、#338）', () => {
  const requests = (): [string, () => Request][] => [
    ['コード入力', () => post(entryMutation, mutationHeaders, entryInput())],
    ['一覧', () => post(pendingQuery, session)],
    ['受諾', () => post(acceptMutation, mutationHeaders, acceptInput())],
  ];

  it.each([
    ['Group Management全体が未注入', null],
    ['招待の組だけが未注入', useCases(null)],
  ] as const)(
    '%sなら3 fieldはどのleaseも予約も開かずSERVICE_UNAVAILABLE',
    async (_label, injected) => {
      for (const [, request] of requests()) {
        const { handler, lease, reserve } = setup({ useCases: injected });

        await expectPublicError(
          await handler(request()),
          'SERVICE_UNAVAILABLE',
        );
        expect(lease).not.toHaveBeenCalled();
        expect(reserve).not.toHaveBeenCalled();
      }
      expect(create).not.toHaveBeenCalled();
      expect(listMyPendingInvitations).not.toHaveBeenCalled();
      expect(accept).not.toHaveBeenCalled();
    },
  );

  it('招待の組だけが未注入でも、既存のmyGroupsは従来どおり認証leaseの後ろで動く', async () => {
    listMyGroups.mockResolvedValue({ items: [], hasMore: false });
    const { handler, lease, reserve } = setup({ useCases: useCases(null) });

    expect(
      await readBody(await handler(post('{ myGroups { hasMore } }', session))),
    ).toEqual({ data: { myGroups: { hasMore: false } } });
    expect(lease).toHaveBeenCalledExactlyOnceWith(secret(9), 'activity');
    expect(reserve).not.toHaveBeenCalled();
  });

  it('未注入でもコード入力の形式検査より先に封鎖する', async () => {
    const { handler } = setup({ useCases: useCases(null) });

    await expectPublicError(
      await handler(
        post(entryMutation, mutationHeaders, entryInput({ code: 'short' })),
      ),
      'SERVICE_UNAVAILABLE',
    );
  });

  it('新しいfieldは未認証公開の許可Listに入れない', () => {
    expect([...PUBLIC_ROOT_FIELDS]).toEqual(['Query.apiStatus']);
  });
});

describe('新しいfieldの入口制限（認証付きtop-level field 1、Mutation 1）', () => {
  const nothingCalled = (
    lease: ReturnType<typeof setup>['lease'],
    reserve: ReturnType<typeof setup>['reserve'],
  ) => {
    expect(lease).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(listMyPendingInvitations).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
    expect(listMyGroups).not.toHaveBeenCalled();
  };

  it.each([
    [
      '他の認証付きfieldと同時',
      '{ myPendingInvitations { hasMore } myGroups { hasMore } }',
    ],
    [
      'aliasで2回',
      '{ a: myPendingInvitations { hasMore } b: myPendingInvitations { hasMore } }',
    ],
  ])(
    '本人Pending一覧を%sに選ぶと400 INVALID_REQUESTで、leaseも予約も開かない',
    async (_label, query) => {
      const { handler, lease, reserve } = setup();

      await expectPublicError(
        await handler(post(query, session)),
        'INVALID_REQUEST',
        400,
      );
      nothingCalled(lease, reserve);
    },
  );

  it.each([
    [
      'コード入力と受諾',
      /* GraphQL */ `
        mutation Both(
          $entry: CreateInvitationFromRecipientCodeInput!
          $accept: AcceptInvitationInput!
        ) {
          createInvitationFromRecipientCode(input: $entry) {
            groupId
          }
          acceptInvitation(input: $accept) {
            groupId
          }
        }
      `,
      { entry: entryInput().input, accept: acceptInput().input },
    ],
    [
      'aliasで2回のコード入力',
      /* GraphQL */ `
        mutation Twice($entry: CreateInvitationFromRecipientCodeInput!) {
          a: createInvitationFromRecipientCode(input: $entry) {
            groupId
          }
          b: createInvitationFromRecipientCode(input: $entry) {
            groupId
          }
        }
      `,
      { entry: entryInput().input },
    ],
  ])(
    '%sを1文書に並べると400 INVALID_REQUESTで、専用leaseも認証leaseも開かない',
    async (_label, query, variables) => {
      const { handler, lease, reserve } = setup();

      await expectPublicError(
        await handler(post(query, mutationHeaders, variables)),
        'INVALID_REQUEST',
        400,
      );
      nothingCalled(lease, reserve);
    },
  );
});
