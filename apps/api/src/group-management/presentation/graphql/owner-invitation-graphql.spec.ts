import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  PUBLIC_ROOT_FIELDS,
  createGraphQLEntry,
} from '../../../presentation/graphql/graphql-entry.js';
import type { GraphQLAuthenticationService } from '../../../presentation/graphql/authenticated-operation.js';
import { PublicGraphQLError } from '../../../presentation/graphql/public-graphql-error.js';
import { createGraphQLSchema } from '../../../presentation/graphql/schema.js';
import type { AuthenticatedActor } from '../../../shared/application/authentication/authentication-ports.js';
import type { InvitationRate } from '../../../shared/application/authentication/invitation-rate-ports.js';
import { createAuthenticationTransactionScopes } from '../../../shared/infrastructure/authentication/postgres/authentication-transaction-scopes.js';
import {
  ActorSubject,
  GroupId,
  InvitationId,
  ParticipantId,
  UtcInstant,
} from '../../domain/group.js';
import {
  OwnerInvitationCancellationApplicationError,
  type OwnerInvitationCancellationApplicationErrorCode,
} from '../../application/use-cases/cancel-owner-invitation.js';
import {
  GroupOverviewApplicationError,
  type GroupOverview,
  type GroupOverviewApplicationErrorCode,
} from '../../application/use-cases/get-group-overview.js';
import type {
  GroupManagementGraphQLUseCases,
  OwnerInvitationGraphQLUseCases,
} from './group-management-resolvers.js';

const origin = 'http://localhost:3000';
const cookieName = 'kakei_dev_auth_session';
const secret = (n: number) => Buffer.alloc(32, n).toString('base64url');
const actor: AuthenticatedActor = {
  actorSubject: '00000000-0000-4000-8000-000000000360',
  absoluteExpiresAt: 604_801_000,
  csrf: secret(5),
};
const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const groupId = '3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const invitationId = '9c8b7a6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';
const olderInvitationId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e';
const ownerParticipantId = '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b';
const memberParticipantId = '2f3e4d5c-6b7a-4879-9a0b-1c2d3e4f5a6b';
const operationId = '7d3f6c2a-1b4e-4f8a-9c0d-2e5f6a7b8c9d';
const int32Max = 2 ** 31 - 1;

type PublicCode = ConstructorParameters<typeof PublicGraphQLError>[0];

const getGroupOverview =
  vi.fn<OwnerInvitationGraphQLUseCases['overviews']['getGroupOverview']>();
const cancel =
  vi.fn<OwnerInvitationGraphQLUseCases['cancellations']['cancel']>();
const listMyGroups =
  vi.fn<GroupManagementGraphQLUseCases['queries']['listMyGroups']>();
const createGroup =
  vi.fn<GroupManagementGraphQLUseCases['commands']['createGroup']>();
/** Group ManagementのUse Case。`null`なら概要と取消の組を注入しない。 */
const useCases = (
  ownerInvitations: OwnerInvitationGraphQLUseCases | null = {
    overviews: { getGroupOverview },
    cancellations: { cancel },
  },
): GroupManagementGraphQLUseCases => ({
  commands: { createGroup },
  queries: { listMyGroups },
  ...(ownerInvitations ? { ownerInvitations } : {}),
});

afterEach(() => {
  getGroupOverview.mockReset();
  cancel.mockReset();
  listMyGroups.mockReset();
  createGroup.mockReset();
});

const setup = (
  options: {
    useCases?: GroupManagementGraphQLUseCases | null;
    authCommit?: 'ok' | 'fail';
    rate?: boolean;
  } = {},
) => {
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
  const reserve = vi.fn<InvitationRate['reserve']>(() =>
    Promise.resolve({ status: 'limited' }),
  );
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
      // 予約すれば必ず超過するRate。概要・取消が予約しないこと（ADR 5A）を結果でも確かめる。
      ...(options.rate === false ? {} : { rate: { reserve } }),
    },
  });
  return { handler, lease, order, reserve };
};

const session = { cookie: `${cookieName}=${secret(9)}` };
const withoutSession = { origin, 'x-csrf-token': secret(5) };
const mutationHeaders = { ...session, ...withoutSession };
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

const overviewQuery = /* GraphQL */ `
  query Overview($groupId: ID!) {
    group(groupId: $groupId) {
      groupId
      version
      lifecycle
      myRole
      activeParticipantCount
      createdAt
      joinedAt
      deleteEligibleAt
      activeParticipants {
        participantId
        joinOrder
        isMe
        isOwner
      }
      pendingInvitations {
        items {
          invitationId
          invitedAt
          expiresAt
        }
        hasMore
      }
    }
  }
`;
const cancelMutation = /* GraphQL */ `
  mutation Cancel($input: CancelInvitationInput!) {
    cancelInvitation(input: $input) {
      groupId
      invitationId
    }
  }
`;
const overviewRequest = (
  headers: Record<string, string> = session,
  id: string = groupId,
) => post(overviewQuery, headers, { groupId: id });
const cancelInput = (overrides: Record<string, unknown> = {}) => ({
  input: {
    groupId,
    invitationId,
    expectedVersion: 4,
    operationId,
    ...overrides,
  },
});
const cancelRequest = (
  headers: Record<string, string> = mutationHeaders,
  overrides: Record<string, unknown> = {},
) => post(cancelMutation, headers, cancelInput(overrides));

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

const at = (iso: string) => UtcInstant.from(new Date(iso));
const overview = (overrides: Partial<GroupOverview> = {}): GroupOverview =>
  Object.freeze({
    groupId: GroupId.from(groupId),
    lifecycle: 'Active' as const,
    myRole: 'Owner' as const,
    activeParticipantCount: 2,
    createdAt: at('2026-12-01T00:00:00.000Z'),
    joinedAt: at('2026-12-02T03:04:05.678Z'),
    deleteEligibleAt: null,
    version: 7,
    activeParticipants: [
      {
        participantId: ParticipantId.from(ownerParticipantId),
        joinOrder: 1,
        isMe: false,
        isOwner: true,
      },
      {
        participantId: ParticipantId.from(memberParticipantId),
        joinOrder: 3,
        isMe: true,
        isOwner: false,
      },
    ],
    pendingInvitations: Object.freeze({
      items: [
        {
          invitationId: InvitationId.from(invitationId),
          invitedAt: at('2026-12-20T01:02:03.004Z'),
          expiresAt: at('2026-12-27T01:02:03.004Z'),
        },
        {
          invitationId: InvitationId.from(olderInvitationId),
          invitedAt: at('2026-12-19T00:00:00.000Z'),
          expiresAt: at('2026-12-26T00:00:00.000Z'),
        },
      ],
      hasMore: true,
    }),
    ...overrides,
  });
const joined = (joinOrder: number) => ({
  participantId: ParticipantId.from(memberParticipantId),
  joinOrder,
  isMe: true,
  isOwner: false,
});
const cancelled = () =>
  Object.freeze({
    groupId: GroupId.from(groupId),
    invitationId: InvitationId.from(invitationId),
  });

const invalidUuids = [
  ['大文字', groupId.toUpperCase()],
  ['UUIDv1', '3a1b2c3d-4e5f-1a6b-8c7d-9e0f1a2b3c4d'],
  ['variant不正', '3a1b2c3d-4e5f-4a6b-7c7d-9e0f1a2b3c4d'],
  ['前後空白', ` ${groupId}`],
  ['空', ''],
  ['UUIDでない', 'group-1'],
] as const;

describe('Query.group（ADR group-overview-and-owner-invitation-cancel-contract §1〜§3・§8）', () => {
  it('CSRFなしの認証lease内でActorとgroupIdだけをQueryにし、要約・version・参加者一覧・Pending一覧を返す', async () => {
    getGroupOverview.mockResolvedValue(overview());
    const { handler, lease, order, reserve } = setup();

    // Server Component経路を想定し、Origin・CSRFを付けないQuery。
    const response = await handler(overviewRequest());

    expect(response.status).toBe(200);
    expect(await readBody(response)).toEqual({
      data: {
        group: {
          groupId,
          version: 7,
          lifecycle: 'ACTIVE',
          myRole: 'OWNER',
          activeParticipantCount: 2,
          createdAt: '2026-12-01T00:00:00.000Z',
          joinedAt: '2026-12-02T03:04:05.678Z',
          deleteEligibleAt: null,
          activeParticipants: [
            {
              participantId: ownerParticipantId,
              joinOrder: 1,
              isMe: false,
              isOwner: true,
            },
            {
              participantId: memberParticipantId,
              joinOrder: 3,
              isMe: true,
              isOwner: false,
            },
          ],
          pendingInvitations: {
            items: [
              {
                invitationId,
                invitedAt: '2026-12-20T01:02:03.004Z',
                expiresAt: '2026-12-27T01:02:03.004Z',
              },
              {
                invitationId: olderInvitationId,
                invitedAt: '2026-12-19T00:00:00.000Z',
                expiresAt: '2026-12-26T00:00:00.000Z',
              },
            ],
            hasMore: true,
          },
        },
      },
    });
    expect(lease).toHaveBeenCalledExactlyOnceWith(secret(9), 'activity');
    expect(order).toEqual(['lease', 'auth-commit']);
    expect(reserve).not.toHaveBeenCalled();
    expect(getGroupOverview).toHaveBeenCalledOnce();
    const [query] = getGroupOverview.mock.calls[0];
    expect(Object.keys(query).sort()).toEqual(['actorSubject', 'groupId']);
    expect(
      query.actorSubject.equals(ActorSubject.from(actor.actorSubject)),
    ).toBe(true);
    expect(query.groupId.equals(GroupId.from(groupId))).toBe(true);
  });

  it.each([
    ['Active', 'Participant', 'ACTIVE', 'PARTICIPANT', null],
    ['Closing', 'Owner', 'CLOSING', 'OWNER', null],
    ['Canceling', 'Participant', 'CANCELING', 'PARTICIPANT', null],
    ['Archived', 'Owner', 'ARCHIVED', 'OWNER', '2027-12-01T00:00:00.000Z'],
  ] as const)(
    '%sの%sで一覧がnullなら、Errorにせずnullのまま返す（GO-POST-2）',
    async (lifecycle, myRole, publicLifecycle, publicRole, deletable) => {
      getGroupOverview.mockResolvedValue(
        overview({
          lifecycle,
          myRole,
          deleteEligibleAt: deletable === null ? null : at(deletable),
          pendingInvitations: null,
        }),
      );
      const { handler } = setup();

      expect(await readBody(await handler(overviewRequest()))).toMatchObject({
        data: {
          group: {
            lifecycle: publicLifecycle,
            myRole: publicRole,
            deleteEligibleAt: deletable,
            pendingInvitations: null,
          },
        },
      });
    },
  );

  it('対象のPendingがなければ、nullと区別して空の一覧を返す', async () => {
    getGroupOverview.mockResolvedValue(
      overview({ pendingInvitations: { items: [], hasMore: false } }),
    );
    const { handler } = setup();

    expect(await readBody(await handler(overviewRequest()))).toMatchObject({
      data: { group: { pendingInvitations: { items: [], hasMore: false } } },
    });
  });

  it.each([
    'group(groupId: $groupId) { participants }',
    'group(groupId: $groupId) { participantId }',
    'group(groupId: $groupId) { activeParticipants { actorSubject } }',
    'group(groupId: $groupId) { activeParticipants { subject } }',
    'group(groupId: $groupId) { activeParticipants { status } }',
    'group(groupId: $groupId) { activeParticipants { joinedAt } }',
    'group(groupId: $groupId) { pendingInvitations { items { recipient } } }',
    'group(groupId: $groupId) { pendingInvitations { items { issuer } } }',
    'group(groupId: $groupId) { pendingInvitations { items { status } } }',
  ])(
    '宛先・発行者・Actor・履歴・状態はSDLに無い（%s、GO-INV-3）',
    async (selection) => {
      const { handler, lease } = setup();

      await expectPublicError(
        await handler(
          post(`query O($groupId: ID!) { ${selection} }`, session, { groupId }),
        ),
        'INVALID_REQUEST',
        400,
      );
      expect(lease).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['正しい', groupId],
    ['不正な', 'group-1'],
  ])(
    'Session Cookieがなければ、%sgroupIdでもAUTHENTICATION_REQUIRED（GO-PRE-1）',
    async (_label, id) => {
      const { handler } = setup();

      await expectPublicError(
        await handler(overviewRequest({}, id)),
        'AUTHENTICATION_REQUIRED',
      );
      expect(getGroupOverview).not.toHaveBeenCalled();
    },
  );

  it.each(invalidUuids)(
    'groupIdが%sなら、本人性の後にUse Caseを呼ばずINVALID_INPUT（GO-PRE-2）',
    async (_label, id) => {
      const { handler, lease } = setup();

      await expectPublicError(
        await handler(overviewRequest(session, id)),
        'INVALID_INPUT',
      );
      expect(lease).toHaveBeenCalledOnce();
      expect(getGroupOverview).not.toHaveBeenCalled();
    },
  );

  it.each<[GroupOverviewApplicationErrorCode, PublicCode]>([
    ['NOT_FOUND', 'NOT_FOUND'],
    ['UNAVAILABLE', 'SERVICE_UNAVAILABLE'],
  ])('Application Errorの%sは%sへ写像し、認証はcommitする', async (c, p) => {
    getGroupOverview.mockRejectedValue(
      new GroupOverviewApplicationError(c, `cause ${groupId}`),
    );
    const { handler, order } = setup();

    const body = await expectPublicError(await handler(overviewRequest()), p);
    expect(body).not.toContain(groupId);
    expect(body).not.toContain('cause');
    expect(order).toEqual(['lease', 'auth-commit']);
  });

  it.each([
    ['想定外例外', new TypeError('decrypt failed')],
    [
      '別のUse CaseのError',
      new OwnerInvitationCancellationApplicationError('NOT_FOUND', 'x'),
    ],
    [
      '未知のcode',
      new GroupOverviewApplicationError('toString' as never, 'decrypt'),
    ],
  ])('%sはSERVICE_UNAVAILABLEへmaskする', async (_label, error) => {
    getGroupOverview.mockRejectedValue(error);
    const { handler } = setup();

    const body = await expectPublicError(
      await handler(overviewRequest()),
      'SERVICE_UNAVAILABLE',
    );
    expect(body).not.toContain('decrypt');
  });

  it.each([
    ['版がIntを超える', { version: int32Max + 1 }],
    ['版が0', { version: 0 }],
    ['版が小数', { version: 1.5 }],
    ['参加者番号がIntを超える', { activeParticipants: [joined(int32Max + 1)] }],
    ['参加者番号が0', { activeParticipants: [joined(1), joined(0)] }],
    ['未知のlifecycle', { lifecycle: 'Deleted' as never }],
    ['未知のrole', { myRole: 'Admin' as never }],
  ])(
    '写像できない値（%s）なら一部だけ返さずSERVICE_UNAVAILABLE',
    async (_label, overrides) => {
      getGroupOverview.mockResolvedValue(overview(overrides));
      const { handler } = setup();

      const body = await expectPublicError(
        await handler(overviewRequest()),
        'SERVICE_UNAVAILABLE',
      );
      expect(body).not.toContain(groupId);
      expect(body).not.toContain(memberParticipantId);
    },
  );

  it('versionはIntの上限まで返す', async () => {
    getGroupOverview.mockResolvedValue(overview({ version: int32Max }));
    const { handler } = setup();

    expect(await readBody(await handler(overviewRequest()))).toMatchObject({
      data: { group: { version: int32Max } },
    });
  });
});

describe('Mutation.cancelInvitation（同ADR §4・§8・§10）', () => {
  it('lease内でCSRFを照合してから、Actorと入力のVOだけでCommandを作り、2つのIDだけを返す', async () => {
    cancel.mockResolvedValue(cancelled());
    const { handler, lease, order, reserve } = setup();

    const response = await handler(cancelRequest());

    expect(response.status).toBe(200);
    expect(await readBody(response)).toEqual({
      data: { cancelInvitation: { groupId, invitationId } },
    });
    expect(lease).toHaveBeenCalledExactlyOnceWith(secret(9), 'activity');
    expect(order).toEqual(['lease', 'auth-commit']);
    expect(reserve).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    const [command] = cancel.mock.calls[0];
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
    expect(command.groupId.value).toBe(groupId);
    expect(command.invitationId.value).toBe(invitationId);
    expect(command.operationId.value).toBe(operationId);
    expect(command.expectedVersion).toBe(4);
  });

  it('結果のversionも、InputのactorSubjectもSDLに無い', async () => {
    const { handler, lease } = setup();

    await expectPublicError(
      await handler(
        post(
          `mutation C($input: CancelInvitationInput!) {
            cancelInvitation(input: $input) { groupId version }
          }`,
          mutationHeaders,
          cancelInput(),
        ),
      ),
      'INVALID_REQUEST',
      400,
    );
    await expectPublicError(
      await handler(cancelRequest(mutationHeaders, { actorSubject: 'other' })),
      'INVALID_REQUEST',
      400,
    );
    expect(lease).not.toHaveBeenCalled();
  });

  it.each([
    ['正しい入力', {}],
    ['形式不正', { groupId: 'group-1' }],
  ])(
    'Session Cookieがなければ、%sでもAUTHENTICATION_REQUIRED（OC-PRE-1）',
    async (_label, overrides) => {
      const { handler } = setup();

      await expectPublicError(
        await handler(cancelRequest(withoutSession, overrides)),
        'AUTHENTICATION_REQUIRED',
      );
      expect(cancel).not.toHaveBeenCalled();
    },
  );

  it('CSRFがSessionと一致しなければ、入力検査より先にREQUEST_REJECTEDで認証をrollbackする', async () => {
    const { handler, order } = setup();

    await expectPublicError(
      await handler(
        cancelRequest(
          { ...mutationHeaders, 'x-csrf-token': secret(6) },
          { groupId: 'group-1' },
        ),
      ),
      'REQUEST_REJECTED',
    );
    expect(cancel).not.toHaveBeenCalled();
    expect(order).toEqual(['lease', 'auth-rollback']);
  });

  it.each([
    ['CSRFなし', { ...session, origin }],
    ['Originなし', { ...session, 'x-csrf-token': secret(5) }],
  ])('%sは実行前の403で、leaseを開かない', async (_label, headers) => {
    const { handler, lease } = setup();

    await expectPublicError(
      await handler(cancelRequest(headers)),
      'REQUEST_REJECTED',
      403,
    );
    expect(lease).not.toHaveBeenCalled();
  });

  it.each(
    (['groupId', 'invitationId', 'operationId'] as const).flatMap((field) =>
      invalidUuids.map(([label, value]) => [field, label, value] as const),
    ),
  )(
    '%sが%sなら、本人性とCSRFの後にUse Caseを呼ばずINVALID_INPUT（OC-PRE-2）',
    async (field, _label, value) => {
      const { handler, lease } = setup();

      await expectPublicError(
        await handler(cancelRequest(mutationHeaders, { [field]: value })),
        'INVALID_INPUT',
      );
      expect(lease).toHaveBeenCalledOnce();
      expect(cancel).not.toHaveBeenCalled();
    },
  );

  it.each([0, -1])(
    'expectedVersionが%iならINVALID_INPUT（OC-PRE-2）',
    async (expectedVersion) => {
      const { handler } = setup();

      await expectPublicError(
        await handler(cancelRequest(mutationHeaders, { expectedVersion })),
        'INVALID_INPUT',
      );
      expect(cancel).not.toHaveBeenCalled();
    },
  );

  it.each([1, int32Max])(
    'expectedVersionが受理範囲の端（%i）なら、そのままCommandへ渡す',
    async (expectedVersion) => {
      cancel.mockResolvedValue(cancelled());
      const { handler } = setup();

      expect(
        await readBody(
          await handler(cancelRequest(mutationHeaders, { expectedVersion })),
        ),
      ).toEqual({ data: { cancelInvitation: { groupId, invitationId } } });
      expect(cancel.mock.calls[0][0].expectedVersion).toBe(expectedVersion);
    },
  );

  it('Intの範囲を超えるexpectedVersionは入口のINVALID_REQUESTでleaseを開かない', async () => {
    const { handler, lease } = setup();

    await expectPublicError(
      await handler(
        cancelRequest(mutationHeaders, { expectedVersion: int32Max + 1 }),
      ),
      'INVALID_REQUEST',
      400,
    );
    expect(lease).not.toHaveBeenCalled();
  });

  it.each<[OwnerInvitationCancellationApplicationErrorCode, PublicCode]>([
    ['NOT_FOUND', 'NOT_FOUND'],
    ['CONFLICT', 'CONFLICT'],
    ['OPERATION_MISMATCH', 'OPERATION_MISMATCH'],
    ['INVALID_EXPECTED_VERSION', 'INVALID_INPUT'],
    ['UNAVAILABLE', 'SERVICE_UNAVAILABLE'],
  ])('Application Errorの%sは%sへ写像し、認証はcommitする', async (c, p) => {
    cancel.mockRejectedValue(
      new OwnerInvitationCancellationApplicationError(c, `cause ${groupId}`),
    );
    const { handler, order } = setup();

    const body = await expectPublicError(await handler(cancelRequest()), p);
    expect(body).not.toContain(groupId);
    expect(body).not.toContain('cause');
    expect(order).toEqual(['lease', 'auth-commit']);
  });

  it.each([
    ['想定外例外', new Error('database password=hunter2')],
    [
      '別のUse CaseのError',
      new GroupOverviewApplicationError('NOT_FOUND', 'hunter2'),
    ],
    [
      '未知のcode',
      new OwnerInvitationCancellationApplicationError(
        'toString' as never,
        'hunter2',
      ),
    ],
  ])('%sはSERVICE_UNAVAILABLEへmaskする', async (_label, error) => {
    cancel.mockRejectedValue(error);
    const { handler } = setup();

    const body = await expectPublicError(
      await handler(cancelRequest()),
      'SERVICE_UNAVAILABLE',
    );
    expect(body).not.toContain('hunter2');
  });

  it('業務成功後に認証commitが失敗したら結果不明としてSERVICE_UNAVAILABLE', async () => {
    cancel.mockResolvedValue(cancelled());
    const { handler } = setup({ authCommit: 'fail' });

    const body = await expectPublicError(
      await handler(cancelRequest()),
      'SERVICE_UNAVAILABLE',
    );
    expect(body).not.toContain(invitationId);
  });

  it('同じ入力の再送は、期待版を変えずUse Caseへ渡し、確定した同じ結果を返す（OC-POST-2）', async () => {
    cancel.mockResolvedValue(cancelled());
    const { handler } = setup();

    const first = await readBody(await handler(cancelRequest()));
    const second = await readBody(await handler(cancelRequest()));

    expect(second).toEqual(first);
    expect(
      cancel.mock.calls.map(([c]) => [c.operationId.value, c.expectedVersion]),
    ).toEqual([
      [operationId, 4],
      [operationId, 4],
    ]);
  });
});

describe('概要と取消の封鎖・入口制限・Rate（同ADR §5・§8）', () => {
  it.each([
    ['Group Management全体が未注入', null],
    ['概要と取消の組だけが未注入', useCases(null)],
  ] as const)(
    '%sなら、形式不正でもleaseを開かずSERVICE_UNAVAILABLE',
    async (_label, injected) => {
      for (const request of [
        overviewRequest(),
        overviewRequest(session, 'group-1'),
        cancelRequest(),
        cancelRequest(mutationHeaders, { groupId: 'group-1' }),
      ]) {
        const { handler, lease } = setup({ useCases: injected });

        await expectPublicError(await handler(request), 'SERVICE_UNAVAILABLE');
        expect(lease).not.toHaveBeenCalled();
      }
    },
  );

  it('概要と取消の組だけが未注入でも、既存のmyGroupsは従来どおり動く', async () => {
    listMyGroups.mockResolvedValue({ items: [], hasMore: false });
    const { handler } = setup({ useCases: useCases(null) });

    expect(
      await readBody(await handler(post('{ myGroups { hasMore } }', session))),
    ).toEqual({ data: { myGroups: { hasMore: false } } });
  });

  it('招待Rateが未注入の構成でも、概要と取消は予約せずに動く（5A）', async () => {
    getGroupOverview.mockResolvedValue(overview());
    cancel.mockResolvedValue(cancelled());
    const { handler } = setup({ rate: false });

    expect(await readBody(await handler(overviewRequest()))).toHaveProperty(
      'data.group.groupId',
      groupId,
    );
    expect(await readBody(await handler(cancelRequest()))).toHaveProperty(
      'data.cancelInvitation.invitationId',
      invitationId,
    );
  });

  it('新しいfieldは未認証公開の許可Listに入れない', () => {
    expect([...PUBLIC_ROOT_FIELDS]).toEqual(['Query.apiStatus']);
  });

  it.each([
    [
      '概要とmyGroups',
      'query Q($groupId: ID!) { group(groupId: $groupId) { version } myGroups { hasMore } }',
      { groupId },
    ],
    [
      'aliasで2件の概要',
      'query Q($groupId: ID!) { a: group(groupId: $groupId) { version } b: group(groupId: $groupId) { version } }',
      { groupId },
    ],
    [
      'aliasで2回の取消',
      'mutation M($input: CancelInvitationInput!) { a: cancelInvitation(input: $input) { groupId } b: cancelInvitation(input: $input) { groupId } }',
      cancelInput(),
    ],
  ])(
    '%sを1文書に並べると400 INVALID_REQUESTでleaseを開かない',
    async (_label, query, variables) => {
      const { handler, lease } = setup();

      await expectPublicError(
        await handler(post(query, mutationHeaders, variables)),
        'INVALID_REQUEST',
        400,
      );
      expect(lease).not.toHaveBeenCalled();
    },
  );
});
