import { describe, expect, it } from 'vitest';
import {
  parseAcceptInvitation,
  parseMyPendingInvitations,
  readPendingInvitationResponse,
} from './pending-invitation-response';

const invitation = {
  invitationId: 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  groupId: '11111111-1111-4111-8111-111111111111',
  groupVersion: 3,
  invitedAt: '2026-12-20T01:02:03.004Z',
  expiresAt: '2026-12-27T01:02:03.004Z',
  activeParticipantCount: 2,
};
const list = (items: unknown, hasMore: unknown = false) => ({
  myPendingInvitations: { items, hasMore },
});

describe('本人Pending一覧と受諾の応答の検査', () => {
  it('契約の6項目だけを、APIの順のまま受け入れる', () => {
    const other = {
      ...invitation,
      invitationId: 'cd34ab12-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
    };
    expect(
      parseMyPendingInvitations(
        list([{ ...invitation, ownerName: '契約外' }, other], true),
      ),
    ).toEqual({ items: [invitation, other], hasMore: true });
    expect(parseMyPendingInvitations(list([]))).toEqual({
      items: [],
      hasMore: false,
    });
  });

  it('20件まで受け入れ、21件は契約外にする', () => {
    const items = (length: number) =>
      list(Array.from({ length }, () => invitation));
    expect(parseMyPendingInvitations(items(20))?.items).toHaveLength(20);
    expect(parseMyPendingInvitations(items(21))).toBeUndefined();
  });

  it.each<[string, unknown]>([
    ['dataがnull', null],
    ['一覧がnull', { myPendingInvitations: null }],
    ['itemsが配列でない', list({})],
    ['hasMoreが真偽値でない', list([], 'false')],
    ['項目がObjectでない', list([null])],
    ...(
      [
        ['invitationId', 'AB12CD34-5E6F-4A7B-8C9D-0E1F2A3B4C5D'],
        ['groupId', 'not-a-uuid'],
        ['groupVersion', 0],
        ['groupVersion', 1.5],
        ['groupVersion', '3'],
        ['groupVersion', Number.MAX_SAFE_INTEGER],
        ['invitedAt', '2026-12-20T10:02:03.004+09:00'],
        ['expiresAt', '2026-02-30T00:00:00.000Z'],
        ['activeParticipantCount', -1],
        ['activeParticipantCount', null],
      ] as const
    ).map(([field, value]): [string, unknown] => [
      `${field}が${String(value)}`,
      list([invitation, { ...invitation, [field]: value }]),
    ]),
  ])('%sなら、一部だけを使わず一覧全体を契約外にする', (_, data) => {
    expect(parseMyPendingInvitations(data)).toBeUndefined();
  });

  it('受諾の結果は、小文字UUIDv4のgroupIdだけを受け入れる', () => {
    const { groupId } = invitation;
    expect(
      parseAcceptInvitation({ acceptInvitation: { groupId, version: 9 } }),
    ).toEqual({ groupId });
    for (const data of [
      null,
      {},
      { acceptInvitation: null },
      { acceptInvitation: { groupId: 'x' } },
    ])
      expect(parseAcceptInvitation(data)).toBeUndefined();
  });

  it.each([
    ['AUTHENTICATION_REQUIRED', 'authentication-required'],
    ['REQUEST_REJECTED', 'rejected'],
    ['INVALID_REQUEST', 'rejected'],
    ['INVALID_INPUT', 'rejected'],
    ['OPERATION_MISMATCH', 'rejected'],
    ['NOT_FOUND', 'not-found'],
    ['CONFLICT', 'conflict'],
    ['RATE_LIMITED', 'rate-limited'],
    ['SERVICE_UNAVAILABLE', 'unavailable'],
    ['UNKNOWN_CODE', 'unavailable'],
  ])('公開Error %sを%sへ分類する', async (code, status) => {
    expect(
      await readPendingInvitationResponse(
        Response.json({
          errors: [{ message: '固定文', extensions: { code } }],
          data: null,
        }),
        parseAcceptInvitation,
      ),
    ).toEqual({ status });
  });
});
