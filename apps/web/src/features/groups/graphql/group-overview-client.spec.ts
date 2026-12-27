import { describe, expect, it, vi } from 'vitest';
import { createGroupOverviewClient } from './group-overview-client';

const groupId = '11111111-1111-4111-8111-111111111111';
const input = {
  groupId,
  invitationId: 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  expectedVersion: 3,
  operationId: '7c1f0a52-3a4c-4f7e-9d1b-2f5e6a7b8c9d',
};
const overview = {
  groupId,
  version: 3,
  lifecycle: 'ACTIVE',
  myRole: 'PARTICIPANT',
  activeParticipantCount: 2,
  createdAt: '2026-11-20T01:02:03.004Z',
  joinedAt: '2026-11-20T01:02:03.004Z',
  deleteEligibleAt: null,
  pendingInvitations: null,
};
const sent = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>) => {
  const [target, init] = fetcher.mock.calls[0];
  return {
    target,
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)) as unknown,
  };
};

describe('Group概要と取消の同一Origin Client', () => {
  it('概要はCSRF Tokenなしで相対/graphqlへ送る', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: { group: overview } }));

    expect(await createGroupOverviewClient(fetcher).load(groupId)).toEqual({
      status: 'ok',
      value: overview,
    });
    const request = sent(fetcher);
    expect(request.target).toBe('/graphql');
    expect(request.headers.has('x-csrf-token')).toBe(false);
    expect(request.body).toEqual({
      query: expect.stringContaining('query GroupOverview'),
      operationName: 'GroupOverview',
      variables: { groupId },
    });
  });

  it('取消は4つの入力だけをCSRF Token付きで送る', async () => {
    const value = { groupId, invitationId: input.invitationId };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: { cancelInvitation: value } }));

    expect(
      await createGroupOverviewClient(fetcher).cancelInvitation(
        input,
        'synthetic-csrf',
      ),
    ).toEqual({ status: 'ok', value });
    const request = sent(fetcher);
    expect(request.headers.get('x-csrf-token')).toBe('synthetic-csrf');
    expect(request.body).toEqual({
      query: expect.stringContaining('mutation CancelInvitation'),
      operationName: 'CancelInvitation',
      variables: { input },
    });
  });

  it.each([
    [
      '別のGroup',
      {
        groupId: '22222222-2222-4222-8222-222222222222',
        invitationId: input.invitationId,
      },
    ],
    [
      '別の招待',
      { groupId, invitationId: '33333333-3333-4333-8333-333333333333' },
    ],
  ])('要求と違う%sの取消結果は、成功にせず結果不明にする', async (_, value) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: { cancelInvitation: value } }));
    expect(
      await createGroupOverviewClient(fetcher).cancelInvitation(input, 'csrf'),
    ).toEqual({ status: 'unavailable' });
  });

  it('通信断を診断なしの結果不明にする', async () => {
    const client = createGroupOverviewClient(
      vi.fn<typeof fetch>().mockRejectedValue(new TypeError('synthetic-csrf')),
    );
    expect(await client.load(groupId)).toEqual({ status: 'unavailable' });
    expect(await client.cancelInvitation(input, 'synthetic-csrf')).toEqual({
      status: 'unavailable',
    });
  });
});
