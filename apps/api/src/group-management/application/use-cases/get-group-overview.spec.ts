import { describe, expect, it, vi } from 'vitest';

import {
  ActorSubject,
  CloseIntentId,
  Group,
  GroupId,
  InvitationId,
  ParticipantId,
  UtcInstant,
  type GroupClosePhase,
  type GroupSnapshot,
  type InvitationSnapshot,
  type ParticipantSnapshot,
} from '../../domain/group.js';
import type {
  GroupOverviewIntegrityAlertPort,
  GroupOverviewReadPort,
  GroupOverviewReadResult,
} from '../group-overview-read-port.js';
import {
  GROUP_OVERVIEW_PENDING_INVITATION_LIMIT,
  GroupOverviewApplicationError,
  GroupOverviewQueryService,
} from './get-group-overview.js';

const me = ActorSubject.from('actor-me');
const other = ActorSubject.from('actor-other');
const third = ActorSubject.from('actor-third');

const at = (iso: string) => UtcInstant.from(new Date(iso));
const NOW = '2026-12-10T00:00:00.000Z';
const GROUP_ID = GroupId.from('00000000-0000-4000-8000-000000000001');
const ANOTHER_GROUP_ID = GroupId.from('00000000-0000-4000-8000-000000000002');
const invitationIdOf = (n: number) =>
  InvitationId.from(
    `00000000-0000-4000-a000-${n.toString(16).padStart(12, '0')}`,
  );

const participant = (
  id: string,
  subject: ActorSubject,
  joinOrder: number,
  joinedAt: string,
  leftAt: string | null = null,
): ParticipantSnapshot => ({
  id: ParticipantId.from(id),
  subject,
  joinOrder,
  joinedAt: at(joinedAt),
  status: leftAt === null ? 'Active' : 'Left',
  leftAt: leftAt === null ? null : at(leftAt),
});

/** `issuer`が発行した招待。期限は作成の7日後（Domainの不変条件）。 */
const invitation = (
  n: number,
  createdAt: string,
  status: InvitationSnapshot['status'] = 'Pending',
  issuer = 'p-1',
  target: ActorSubject = third,
): InvitationSnapshot => ({
  id: invitationIdOf(n),
  targetSubject: target,
  issuerParticipantId: ParticipantId.from(issuer),
  createdAt: at(createdAt),
  expiryAt: at(createdAt).plusDays(7),
  status,
  resultingParticipantId: null,
});

/** 既定は`me`がOwnerの`p-1`、`other`が参加者の`p-2`。 */
const activeSnapshot = (
  overrides: Partial<GroupSnapshot> = {},
): GroupSnapshot => ({
  id: GROUP_ID,
  status: 'Active',
  ownerParticipantId: ParticipantId.from('p-1'),
  participants: [
    participant('p-1', me, 1, '2026-11-01T00:00:00.000Z'),
    participant('p-2', other, 2, '2026-11-02T00:00:00.000Z'),
  ],
  invitations: [],
  accessPolicyVersion: 1,
  closing: null,
  ownerAtArchiveParticipantId: null,
  archivedAt: null,
  deleteEligibleAt: null,
  ...overrides,
});

const activeGroup = (overrides: Partial<GroupSnapshot> = {}) =>
  Group.restore(activeSnapshot(overrides));

const closingGroup = (phase: GroupClosePhase) =>
  Group.restore(
    activeSnapshot({
      status: 'Closing',
      invitations: [invitation(1, '2026-12-09T00:00:00.000Z')],
      closing: {
        closeIntentId: CloseIntentId.from(
          '11111111-1111-4111-8111-111111111111',
        ),
        cutoff: at('2026-12-08T00:00:00.000Z'),
        phase,
        fenceReceipts: [],
        unfenceReceipts: [],
      },
    }),
  );

const ARCHIVED_AT = at('2026-12-05T00:00:00.000Z');
const archivedGroup = (ownerAtArchive: ActorSubject) =>
  Group.restore(
    activeSnapshot({
      status: 'Archived',
      ownerParticipantId: null,
      participants: [
        participant('p-1', ownerAtArchive, 1, '2026-11-01T00:00:00.000Z'),
        participant(
          'p-2',
          ownerAtArchive.equals(me) ? other : me,
          2,
          '2026-11-02T00:00:00.000Z',
        ),
      ],
      ownerAtArchiveParticipantId: ParticipantId.from('p-1'),
      archivedAt: ARCHIVED_AT,
      deleteEligibleAt: ARCHIVED_AT.plusCalendarYearInTokyo(),
    }),
  );

const read = (group: Group, version = 7): GroupOverviewReadResult => ({
  kind: 'Read',
  group,
  version,
});

const setup = (
  result: GroupOverviewReadResult | (() => Promise<GroupOverviewReadResult>),
  now: () => UtcInstant = () => at(NOW),
) => {
  const order: string[] = [];
  const readForViewer = vi.fn<GroupOverviewReadPort['readForViewer']>(() => {
    order.push('read');
    return typeof result === 'function' ? result() : Promise.resolve(result);
  });
  const reportDeniedIndexHit = vi.fn<
    GroupOverviewIntegrityAlertPort['reportDeniedIndexHit']
  >(() => {
    order.push('alert');
    return Promise.resolve();
  });
  const clock = vi.fn(() => {
    order.push('now');
    return now();
  });
  const service = new GroupOverviewQueryService(
    { readForViewer },
    { reportDeniedIndexHit },
    { now: clock },
  );
  const get = (actorSubject: ActorSubject = me, groupId = GROUP_ID) =>
    service.getGroupOverview({ actorSubject, groupId });
  return { get, readForViewer, reportDeniedIndexHit, clock, order };
};

const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the overview to be rejected');
};

const expectFailure = async (
  promise: Promise<unknown>,
  code: GroupOverviewApplicationError['code'],
) => {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(GroupOverviewApplicationError);
  expect((error as GroupOverviewApplicationError).code).toBe(code);
  return error as GroupOverviewApplicationError;
};

const pendingIdsOf = (
  overview: Awaited<ReturnType<ReturnType<typeof setup>['get']>>,
) =>
  overview.pendingInvitations?.items.map(
    ({ invitationId }) => invitationId.value,
  );

/** 一覧を比較できる値へ写す。項目が増えたら検出できるよう、Keyは絞らない。 */
const participantsOf = (
  overview: Awaited<ReturnType<ReturnType<typeof setup>['get']>>,
) =>
  overview.activeParticipants.map(({ participantId, ...rest }) => ({
    participantId: participantId.value,
    ...rest,
  }));

describe('GroupOverviewQueryService.getGroupOverview', () => {
  it('asks the read port once for the requested Group and the actor', async () => {
    const { get, readForViewer } = setup(read(activeGroup()));

    await get();

    expect(readForViewer).toHaveBeenCalledTimes(1);
    expect(readForViewer).toHaveBeenCalledWith({
      groupId: GROUP_ID,
      actorSubject: me,
    });
  });

  describe('summary for each kind of viewer (GO-POST-1)', () => {
    it('returns the seven summary items and the fixed version to the current Owner of an active Group', async () => {
      const { get } = setup(read(activeGroup(), 12));

      const overview = await get();

      expect(overview).toMatchObject({
        lifecycle: 'Active',
        myRole: 'Owner',
        activeParticipantCount: 2,
        deleteEligibleAt: null,
        version: 12,
      });
      expect(overview.groupId.equals(GROUP_ID)).toBe(true);
      expect(overview.createdAt.value).toBe('2026-11-01T00:00:00.000Z');
      expect(overview.joinedAt.value).toBe('2026-11-01T00:00:00.000Z');
      expect(Object.keys(overview).sort()).toEqual(
        [
          'activeParticipantCount',
          'activeParticipants',
          'createdAt',
          'deleteEligibleAt',
          'groupId',
          'joinedAt',
          'lifecycle',
          'myRole',
          'pendingInvitations',
          'version',
        ].sort(),
      );
    });

    it('returns the summary without a pending list to a non-owner Participant', async () => {
      const { get } = setup(
        read(
          activeGroup({
            invitations: [invitation(1, '2026-12-09T00:00:00.000Z')],
          }),
        ),
      );

      const overview = await get(other);

      expect(overview).toMatchObject({
        lifecycle: 'Active',
        myRole: 'Participant',
        pendingInvitations: null,
      });
      expect(overview.createdAt.value).toBe('2026-11-01T00:00:00.000Z');
      expect(overview.joinedAt.value).toBe('2026-11-02T00:00:00.000Z');
    });

    it.each([
      ['Fencing', 'Closing'],
      ['Canceling', 'Canceling'],
    ] as const)(
      'returns a %s Group as %s without a pending list even to the Owner',
      async (phase, lifecycle) => {
        const { get } = setup(read(closingGroup(phase)));

        const overview = await get();

        expect(overview).toMatchObject({
          lifecycle,
          myRole: 'Owner',
          pendingInvitations: null,
        });
      },
    );

    it('returns an archived Group to the owner at archive with its delete eligibility and no pending list', async () => {
      const { get } = setup(read(archivedGroup(me)));

      const overview = await get();

      expect(overview).toMatchObject({
        lifecycle: 'Archived',
        myRole: 'Owner',
        pendingInvitations: null,
      });
      expect(overview.deleteEligibleAt?.value).toBe(
        ARCHIVED_AT.plusCalendarYearInTokyo().value,
      );
    });

    it('uses the new active Participant of a rejoined actor and ignores the left one', async () => {
      const { get } = setup(
        read(
          activeGroup({
            ownerParticipantId: ParticipantId.from('p-1'),
            participants: [
              participant('p-1', other, 1, '2026-11-01T00:00:00.000Z'),
              participant(
                'p-2',
                me,
                2,
                '2026-11-02T00:00:00.000Z',
                '2026-11-03T00:00:00.000Z',
              ),
              participant('p-3', me, 3, '2026-11-04T00:00:00.000Z'),
            ],
          }),
        ),
      );

      const overview = await get();

      expect(overview.myRole).toBe('Participant');
      expect(overview.joinedAt.value).toBe('2026-11-04T00:00:00.000Z');
    });
  });

  describe('active participants (ADR manual-expense-public-contract §2)', () => {
    const p1 = { participantId: 'p-1', joinOrder: 1 };
    const p2 = { participantId: 'p-2', joinOrder: 2 };

    it.each([
      ['the Owner', me, true],
      ['a non-owner Participant', other, false],
    ] as const)(
      'returns only the four items, marking the viewer and the Owner, to %s',
      async (_label, viewer, viewerIsOwner) => {
        const { get } = setup(read(activeGroup()));

        expect(participantsOf(await get(viewer))).toEqual([
          { ...p1, isMe: viewerIsOwner, isOwner: true },
          { ...p2, isMe: !viewerIsOwner, isOwner: false },
        ]);
      },
    );

    it('orders by join order regardless of the stored order, the viewer and the Owner', async () => {
      const { get } = setup(
        read(
          activeGroup({
            ownerParticipantId: ParticipantId.from('p-2'),
            participants: [
              participant('p-10', me, 10, '2026-11-10T00:00:00.000Z'),
              participant('p-2', third, 2, '2026-11-02T00:00:00.000Z'),
              participant('p-1', other, 1, '2026-11-01T00:00:00.000Z'),
            ],
          }),
        ),
      );

      expect(participantsOf(await get())).toEqual([
        { ...p1, isMe: false, isOwner: false },
        { ...p2, isMe: false, isOwner: true },
        { participantId: 'p-10', joinOrder: 10, isMe: true, isOwner: false },
      ]);
    });

    it('omits Participants who left and lists a rejoined actor once as the new Participant', async () => {
      const left = '2026-11-03T00:00:00.000Z';
      const { get } = setup(
        read(
          activeGroup({
            participants: [
              participant('p-1', other, 1, '2026-11-01T00:00:00.000Z'),
              participant('p-2', me, 2, '2026-11-02T00:00:00.000Z', left),
              participant('p-3', third, 3, '2026-11-02T00:00:00.000Z', left),
              participant('p-4', me, 4, '2026-11-04T00:00:00.000Z'),
            ],
          }),
        ),
      );

      const overview = await get();

      expect(participantsOf(overview)).toEqual([
        { ...p1, isMe: false, isOwner: true },
        { participantId: 'p-4', joinOrder: 4, isMe: true, isOwner: false },
      ]);
      expect(overview.activeParticipantCount).toBe(2);
    });

    it.each(['Fencing', 'Canceling'] as const)(
      'returns the same list to a non-owner Participant while closing (%s)',
      async (phase) => {
        const { get } = setup(read(closingGroup(phase)));

        expect(participantsOf(await get(other))).toEqual([
          { ...p1, isMe: false, isOwner: true },
          { ...p2, isMe: true, isOwner: false },
        ]);
      },
    );

    it('returns the Participants active at archive and marks the owner at archive as the Owner', async () => {
      const { get } = setup(read(archivedGroup(me)));

      const overview = await get();

      expect(participantsOf(overview)).toEqual([
        { ...p1, isMe: true, isOwner: true },
        { ...p2, isMe: false, isOwner: false },
      ]);
      expect(overview.activeParticipantCount).toBe(2);
    });

    it('returns a frozen list of frozen items', async () => {
      const { get } = setup(read(activeGroup()));

      const { activeParticipants } = await get();

      expect(Object.isFrozen(activeParticipants)).toBe(true);
      expect(activeParticipants.every((item) => Object.isFrozen(item))).toBe(
        true,
      );
    });
  });

  describe('pending invitations for the current Owner (GO-POST-2, GO-INV-3)', () => {
    it('returns only the invitation ID, the invitation time and the expiry of each pending invitation', async () => {
      const { get } = setup(
        read(
          activeGroup({
            invitations: [invitation(1, '2026-12-09T00:00:00.000Z')],
          }),
        ),
      );

      const overview = await get();

      expect(overview.pendingInvitations?.hasMore).toBe(false);
      const [item] = overview.pendingInvitations?.items ?? [];
      expect(Object.keys(item ?? {}).sort()).toEqual([
        'expiresAt',
        'invitationId',
        'invitedAt',
      ]);
      expect(item?.invitationId.value).toBe(invitationIdOf(1).value);
      expect(item?.invitedAt.value).toBe('2026-12-09T00:00:00.000Z');
      expect(item?.expiresAt.value).toBe('2026-12-16T00:00:00.000Z');
    });

    it('returns an empty list without more when the Owner has no pending invitation', async () => {
      const { get } = setup(read(activeGroup()));

      const overview = await get();

      expect(overview.pendingInvitations).toEqual({
        items: [],
        hasMore: false,
      });
    });

    it('keeps an invitation one millisecond before its expiry and drops one at its expiry', async () => {
      const { get } = setup(
        read(
          activeGroup({
            invitations: [
              // 期限 2026-12-10T00:00:00.001Z（NOWの1ms後）
              invitation(1, '2026-12-03T00:00:00.001Z'),
              // 期限 2026-12-10T00:00:00.000Z（NOWちょうど）
              invitation(2, '2026-12-03T00:00:00.000Z'),
            ],
          }),
        ),
      );

      expect(pendingIdsOf(await get())).toEqual([invitationIdOf(1).value]);
    });

    it('drops cancelled, consumed (accepted) and expired invitations', async () => {
      const { get } = setup(
        read(
          activeGroup({
            participants: [
              participant('p-1', me, 1, '2026-11-01T00:00:00.000Z'),
              participant('p-2', other, 2, '2026-12-09T12:00:00.000Z'),
            ],
            invitations: [
              invitation(1, '2026-12-09T00:00:00.000Z', 'Cancelled'),
              {
                ...invitation(2, '2026-12-09T00:00:00.000Z', 'Consumed'),
                targetSubject: other,
                resultingParticipantId: ParticipantId.from('p-2'),
              },
              invitation(3, '2026-12-09T00:00:00.000Z', 'Expired'),
              invitation(4, '2026-12-08T00:00:00.000Z'),
            ],
          }),
        ),
      );

      expect(pendingIdsOf(await get())).toEqual([invitationIdOf(4).value]);
    });

    it('orders by invitation time descending and breaks ties by invitation ID ascending', async () => {
      const { get } = setup(
        read(
          activeGroup({
            invitations: [
              invitation(3, '2026-12-08T00:00:00.000Z'),
              invitation(2, '2026-12-09T00:00:00.000Z'),
              invitation(5, '2026-12-07T00:00:00.000Z'),
              invitation(1, '2026-12-09T00:00:00.000Z'),
            ],
          }),
        ),
      );

      expect(pendingIdsOf(await get())).toEqual(
        [1, 2, 3, 5].map((n) => invitationIdOf(n).value),
      );
    });

    const pendingInvitations = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        invitation(
          index + 1,
          new Date(Date.parse(NOW) - (index + 1) * 60_000).toISOString(),
        ),
      );

    it('returns exactly 20 pending invitations without more', async () => {
      const { get } = setup(
        read(activeGroup({ invitations: pendingInvitations(20) })),
      );

      const overview = await get();

      expect(GROUP_OVERVIEW_PENDING_INVITATION_LIMIT).toBe(20);
      expect(overview.pendingInvitations?.items).toHaveLength(20);
      expect(overview.pendingInvitations?.hasMore).toBe(false);
    });

    it('returns the newest 20 and reports more when a 21st pending invitation exists', async () => {
      const { get } = setup(
        read(activeGroup({ invitations: pendingInvitations(21) })),
      );

      const overview = await get();

      expect(pendingIdsOf(overview)).toEqual(
        Array.from(
          { length: 20 },
          (_, index) => invitationIdOf(index + 1).value,
        ),
      );
      expect(overview.pendingInvitations?.hasMore).toBe(true);
    });

    it('does not report more when the 21st invitation is not pending', async () => {
      const invitations = pendingInvitations(21);
      const last = invitations[20];
      if (last === undefined) {
        throw new Error('fixture');
      }
      invitations[20] = { ...last, status: 'Cancelled' };
      const { get } = setup(read(activeGroup({ invitations })));

      const overview = await get();

      expect(overview.pendingInvitations?.items).toHaveLength(20);
      expect(overview.pendingInvitations?.hasMore).toBe(false);
    });

    it('shows invitations issued by a former Owner to the current Owner after an ownership transfer', async () => {
      const { get } = setup(
        read(
          activeGroup({
            ownerParticipantId: ParticipantId.from('p-2'),
            participants: [
              participant('p-1', other, 1, '2026-11-01T00:00:00.000Z'),
              participant('p-2', me, 2, '2026-11-02T00:00:00.000Z'),
            ],
            invitations: [
              invitation(1, '2026-12-09T00:00:00.000Z', 'Pending', 'p-1'),
            ],
          }),
        ),
      );

      const overview = await get();

      expect(overview.myRole).toBe('Owner');
      expect(pendingIdsOf(overview)).toEqual([invitationIdOf(1).value]);
    });

    it('does not show the pending list to a former Owner after an ownership transfer', async () => {
      const { get } = setup(
        read(
          activeGroup({
            ownerParticipantId: ParticipantId.from('p-2'),
            invitations: [invitation(1, '2026-12-09T00:00:00.000Z')],
          }),
        ),
      );

      const overview = await get();

      expect(overview.myRole).toBe('Participant');
      expect(overview.pendingInvitations).toBeNull();
    });

    it('builds the version and the pending list from the same fixed Group the port returned (GO-INV-2)', async () => {
      const { get } = setup(
        read(
          activeGroup({
            invitations: [invitation(9, '2026-12-09T00:00:00.000Z')],
          }),
          41,
        ),
      );

      const overview = await get();

      expect(overview.version).toBe(41);
      expect(pendingIdsOf(overview)).toEqual([invitationIdOf(9).value]);
    });
  });

  describe('order of the steps', () => {
    it('reads the clock exactly once after the read port and the re-authorization', async () => {
      const { get, clock, order } = setup(read(activeGroup()));

      await get(other);

      expect(clock).toHaveBeenCalledTimes(1);
      expect(order).toEqual(['read', 'now']);
    });

    it('returns a frozen overview and a frozen pending list', async () => {
      const { get } = setup(
        read(
          activeGroup({
            invitations: [invitation(1, '2026-12-09T00:00:00.000Z')],
          }),
        ),
      );

      const overview = await get();

      expect(Object.isFrozen(overview)).toBe(true);
      expect(Object.isFrozen(overview.pendingInvitations)).toBe(true);
      expect(Object.isFrozen(overview.pendingInvitations?.items)).toBe(true);
      expect(Object.isFrozen(overview.pendingInvitations?.items[0])).toBe(true);
    });
  });

  describe('not found without telling absence from no access (GO-FAIL-1, GO-FAIL-2)', () => {
    it('fails as not found without alert or clock when the index has no row for the actor', async () => {
      const { get, reportDeniedIndexHit, clock } = setup({
        kind: 'NotIndexed',
      });

      await expectFailure(get(), 'NOT_FOUND');
      expect(reportDeniedIndexHit).not.toHaveBeenCalled();
      expect(clock).not.toHaveBeenCalled();
    });

    it.each([
      [
        'a left Participant',
        activeGroup({
          participants: [
            participant('p-1', other, 1, '2026-11-01T00:00:00.000Z'),
            participant(
              'p-2',
              me,
              2,
              '2026-11-02T00:00:00.000Z',
              '2026-11-03T00:00:00.000Z',
            ),
          ],
        }),
      ],
      [
        'a non-member who only has a pending invitation',
        activeGroup({
          participants: [
            participant('p-1', other, 1, '2026-11-01T00:00:00.000Z'),
          ],
          invitations: [
            invitation(1, '2026-12-09T00:00:00.000Z', 'Pending', 'p-1', me),
          ],
        }),
      ],
      ['a non-owner Participant of an archived Group', archivedGroup(other)],
    ])(
      'alerts only the Group ID and fails as not found for %s whose index row remains',
      async (_, group) => {
        const { get, reportDeniedIndexHit, clock, order } = setup(read(group));

        await expectFailure(get(), 'NOT_FOUND');
        expect(reportDeniedIndexHit).toHaveBeenCalledTimes(1);
        expect(reportDeniedIndexHit).toHaveBeenCalledWith({
          groupId: GROUP_ID,
        });
        expect(
          Object.keys(reportDeniedIndexHit.mock.calls[0]?.[0] ?? {}),
        ).toEqual(['groupId']);
        expect(clock).not.toHaveBeenCalled();
        expect(order).toEqual(['read', 'alert']);
      },
    );

    it('uses the same code and message for a missing index row and a denied index hit', async () => {
      const notIndexed = await expectFailure(
        setup({ kind: 'NotIndexed' }).get(),
        'NOT_FOUND',
      );
      const denied = await expectFailure(
        setup(read(activeGroup())).get(third),
        'NOT_FOUND',
      );

      expect(denied.message).toBe(notIndexed.message);
      expect(denied.name).toBe(notIndexed.name);
    });
  });

  describe('unavailable as a whole (GO-FAIL-3)', () => {
    it('fails when the read port is unavailable', async () => {
      const { get, reportDeniedIndexHit, clock } = setup({
        kind: 'Unavailable',
      });

      await expectFailure(get(), 'UNAVAILABLE');
      expect(reportDeniedIndexHit).not.toHaveBeenCalled();
      expect(clock).not.toHaveBeenCalled();
    });

    it('fails without keeping the original error when the read port throws', async () => {
      const { get } = setup(() =>
        Promise.reject(new Error(`secret ${GROUP_ID.value} actor-me`)),
      );

      const error = await expectFailure(get(), 'UNAVAILABLE');
      expect(error.cause).toBeUndefined();
      expect(error.message).not.toContain(GROUP_ID.value);
      expect(error.message).not.toContain('actor-me');
    });

    it('fails when the read port returns an unknown kind', async () => {
      const { get } = setup({
        kind: 'Other',
      } as unknown as GroupOverviewReadResult);

      await expectFailure(get(), 'UNAVAILABLE');
    });

    it('fails without alert when the read port returns another Group', async () => {
      const { get, reportDeniedIndexHit } = setup(
        read(activeGroup({ id: ANOTHER_GROUP_ID })),
      );

      await expectFailure(get(), 'UNAVAILABLE');
      expect(reportDeniedIndexHit).not.toHaveBeenCalled();
    });

    it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, '3'])(
      'fails when the read port returns the invalid version %s',
      async (version) => {
        const { get } = setup(read(activeGroup(), version as number));

        await expectFailure(get(), 'UNAVAILABLE');
      },
    );

    it('fails when reporting a denied index hit fails', async () => {
      const { get, reportDeniedIndexHit } = setup(read(activeGroup()));
      reportDeniedIndexHit.mockRejectedValueOnce(new Error('sink down'));

      const error = await expectFailure(get(third), 'UNAVAILABLE');
      expect(error.cause).toBeUndefined();
    });

    it('fails when the clock fails', async () => {
      const { get } = setup(read(activeGroup()), () => {
        throw new Error('clock down');
      });

      await expectFailure(get(), 'UNAVAILABLE');
    });

    it('fails instead of omitting the creation time when no Participant has join order 1', async () => {
      const { get } = setup(
        read(
          activeGroup({
            participants: [
              participant('p-1', me, 2, '2026-11-01T00:00:00.000Z'),
            ],
          }),
        ),
      );

      await expectFailure(get(), 'UNAVAILABLE');
    });
  });
});
