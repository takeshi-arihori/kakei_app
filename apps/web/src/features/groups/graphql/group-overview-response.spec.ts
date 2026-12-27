import { describe, expect, it } from 'vitest';
import {
  parseCancelInvitation,
  parseGroupOverview,
  readGroupOverviewResponse,
} from './group-overview-response';

const invitation = {
  invitationId: 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  invitedAt: '2026-12-20T01:02:03.004Z',
  expiresAt: '2026-12-27T01:02:03.004Z',
};
const overview = {
  groupId: '11111111-1111-4111-8111-111111111111',
  version: 3,
  lifecycle: 'ACTIVE',
  myRole: 'OWNER',
  activeParticipantCount: 2,
  createdAt: '2026-11-20T01:02:03.004Z',
  joinedAt: '2026-11-20T01:02:03.004Z',
  deleteEligibleAt: null,
  pendingInvitations: { items: [invitation], hasMore: false },
};
const invitations = (count: number) =>
  Array.from({ length: count }, (_, n) => ({
    ...invitation,
    invitationId: `ab12cd34-5e6f-4a7b-8c9d-${String(n).padStart(12, '0')}`,
  }));
const failure = (code: string) =>
  Response.json({
    errors: [{ message: 'x', extensions: { code } }],
    data: null,
  });

describe('Group概要の応答の検査', () => {
  it('契約どおりの概要を、契約にないFieldを落として返す', () => {
    expect(
      parseGroupOverview({
        group: {
          ...overview,
          ownerActorId: 'secret',
          pendingInvitations: {
            items: [{ ...invitation, recipientActorId: 'secret' }],
            hasMore: false,
          },
        },
      }),
    ).toEqual(overview);
  });

  it('一覧を見せない相手への概要（null）と、上限の20件を受け入れる', () => {
    expect(
      parseGroupOverview({ group: { ...overview, pendingInvitations: null } }),
    ).toEqual({ ...overview, pendingInvitations: null });
    const full = { items: invitations(20), hasMore: true };
    expect(
      parseGroupOverview({ group: { ...overview, pendingInvitations: full } })
        ?.pendingInvitations,
    ).toEqual(full);
  });

  it.each<[string, unknown]>([
    ['dataなし', null],
    ['groupがnull', { group: null }],
    ['version 0', { group: { ...overview, version: 0 } }],
    ['versionが小数', { group: { ...overview, version: 1.5 } }],
    [
      '+1するとsafe integerを超えるversion',
      { group: { ...overview, version: Number.MAX_SAFE_INTEGER } },
    ],
    ['未知のlifecycle', { group: { ...overview, lifecycle: 'OTHER' } }],
    ['一覧のFieldなし', { group: { ...overview, pendingInvitations: {} } }],
    [
      '省略された一覧',
      { group: { ...overview, pendingInvitations: undefined } },
    ],
    [
      '21件の一覧',
      {
        group: {
          ...overview,
          pendingInvitations: { items: invitations(21), hasMore: true },
        },
      },
    ],
    ...(
      [
        ['invitationId', 'AB12CD34-5E6F-4A7B-8C9D-0E1F2A3B4C5D'],
        ['invitedAt', '2026-12-20'],
        ['expiresAt', null],
      ] as const
    ).map(([field, value]): [string, unknown] => [
      `不正な${field}`,
      {
        group: {
          ...overview,
          pendingInvitations: {
            items: [{ ...invitation, [field]: value }],
            hasMore: false,
          },
        },
      },
    ]),
  ])('%sを契約外として扱う', (_, data) => {
    expect(parseGroupOverview(data)).toBeUndefined();
  });
});

describe('招待取消の応答の検査', () => {
  const result = {
    groupId: overview.groupId,
    invitationId: invitation.invitationId,
  };
  it('groupIdとinvitationIdだけを返す', () => {
    expect(
      parseCancelInvitation({ cancelInvitation: { ...result, version: 9 } }),
    ).toEqual(result);
  });
  it.each([
    [null],
    [{ cancelInvitation: null }],
    [{ cancelInvitation: { ...result, invitationId: 'x' } }],
    [{ cancelInvitation: { invitationId: result.invitationId } }],
  ])('契約外の%jを受け入れない', (data) => {
    expect(parseCancelInvitation(data)).toBeUndefined();
  });
});

describe('Group概要・取消の公開Errorの分類（ADR §10）', () => {
  it.each([
    ['AUTHENTICATION_REQUIRED', 'authentication-required'],
    ['REQUEST_REJECTED', 'rejected'],
    ['INVALID_REQUEST', 'rejected'],
    ['INVALID_INPUT', 'invalid-input'],
    ['NOT_FOUND', 'not-found'],
    ['CONFLICT', 'conflict'],
    ['OPERATION_MISMATCH', 'operation-mismatch'],
    ['SERVICE_UNAVAILABLE', 'unavailable'],
    ['RATE_LIMITED', 'unavailable'],
    ['constructor', 'unavailable'],
  ])('%sを%sにする', async (code, status) => {
    expect(
      await readGroupOverviewResponse(failure(code), parseGroupOverview),
    ).toEqual({ status });
  });
});
