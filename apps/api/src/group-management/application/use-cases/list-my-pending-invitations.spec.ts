import { describe, expect, it, vi } from 'vitest';

import {
  ActorSubject,
  CloseIntentId,
  Group,
  GroupId,
  InvitationId,
  ParticipantId,
  UtcInstant,
  type GroupSnapshot,
  type InvitationSnapshot,
  type ParticipantSnapshot,
} from '../../domain/group.js';
import type { LoadedGroup } from '../group-repository.js';
import type {
  MyPendingInvitationCandidateReadResult,
  MyPendingInvitationListIntegrityAlertPort,
  MyPendingInvitationListReadPort,
} from '../my-pending-invitation-list-read-port.js';
import {
  MY_PENDING_INVITATION_CANDIDATE_LIMIT,
  MY_PENDING_INVITATION_LIST_LIMIT,
  MyPendingInvitationListApplicationError,
  MyPendingInvitationQueryService,
} from './list-my-pending-invitations.js';

const me = ActorSubject.from('actor-me');
const other = ActorSubject.from('actor-other');
const third = ActorSubject.from('actor-third');

const at = (iso: string) => UtcInstant.from(new Date(iso));
const NOW = '2026-11-05T00:00:00.000Z';
const groupIdOf = (n: number) =>
  GroupId.from(`00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`);
const invitationIdOf = (n: number) =>
  InvitationId.from(
    `00000000-0000-4000-a000-${n.toString(16).padStart(12, '0')}`,
  );

const participant = (
  id: string,
  subject: ActorSubject,
  joinOrder: number,
  leftAt: string | null = null,
): ParticipantSnapshot => ({
  id: ParticipantId.from(id),
  subject,
  joinOrder,
  joinedAt: at('2026-10-01T00:00:00.000Z'),
  status: leftAt === null ? 'Active' : 'Left',
  leftAt: leftAt === null ? null : at(leftAt),
});

/** Ownerの`p-1`が発行した招待。期限は作成の7日後（Domainの不変条件）。 */
const invitation = (
  n: number,
  target: ActorSubject,
  createdAt: string,
  status: InvitationSnapshot['status'] = 'Pending',
): InvitationSnapshot => ({
  id: invitationIdOf(n),
  targetSubject: target,
  issuerParticipantId: ParticipantId.from('p-1'),
  createdAt: at(createdAt),
  expiryAt: at(createdAt).plusDays(7),
  status,
  resultingParticipantId: null,
});

const snapshot = (
  id: GroupId,
  invitations: readonly InvitationSnapshot[],
  participants: readonly ParticipantSnapshot[] = [participant('p-1', other, 1)],
): GroupSnapshot => ({
  id,
  status: 'Active',
  ownerParticipantId: ParticipantId.from('p-1'),
  participants,
  invitations,
  accessPolicyVersion: 1,
  closing: null,
  ownerAtArchiveParticipantId: null,
  archivedAt: null,
  deleteEligibleAt: null,
});

const loaded = (group: Group, version = 3): LoadedGroup => ({
  group,
  version,
});

const activeGroup = (
  n: number,
  invitations: readonly InvitationSnapshot[],
  participants?: readonly ParticipantSnapshot[],
) => Group.restore(snapshot(groupIdOf(n), invitations, participants));

const closingGroup = (n: number, invitations: readonly InvitationSnapshot[]) =>
  Group.restore({
    ...snapshot(groupIdOf(n), invitations),
    status: 'Closing',
    closing: {
      closeIntentId: CloseIntentId.from('11111111-1111-4111-8111-111111111111'),
      cutoff: at('2026-11-04T00:00:00.000Z'),
      phase: 'Fencing',
      fenceReceipts: [],
      unfenceReceipts: [],
    },
  });

const read = (
  groups: readonly LoadedGroup[],
  moreCandidates = false,
): MyPendingInvitationCandidateReadResult => ({
  kind: 'Read',
  groups,
  moreCandidates,
});

const setup = (
  result:
    | MyPendingInvitationCandidateReadResult
    | (() => Promise<MyPendingInvitationCandidateReadResult>),
  now: () => UtcInstant = () => at(NOW),
) => {
  const order: string[] = [];
  const readCandidates = vi.fn<
    MyPendingInvitationListReadPort['readCandidates']
  >(() => {
    order.push('read');
    return typeof result === 'function' ? result() : Promise.resolve(result);
  });
  const reportDeniedIndexHit = vi.fn<
    MyPendingInvitationListIntegrityAlertPort['reportDeniedIndexHit']
  >(() => Promise.resolve());
  const clock = vi.fn(() => {
    order.push('now');
    return now();
  });
  const service = new MyPendingInvitationQueryService(
    { readCandidates },
    { reportDeniedIndexHit },
    { now: clock },
  );
  return { service, readCandidates, reportDeniedIndexHit, clock, order };
};

const listMine = (service: MyPendingInvitationQueryService) =>
  service.listMyPendingInvitations({ actorSubject: me });

const expectUnavailable = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(MyPendingInvitationListApplicationError);
  const applicationError = error as MyPendingInvitationListApplicationError;
  expect(applicationError.code).toBe('UNAVAILABLE');
  // ErrorにActorやGroupの内容を載せない（PL-6）。
  expect(applicationError.message).not.toContain(me.value);
};

describe('MyPendingInvitationQueryService.listMyPendingInvitations', () => {
  it('宛先本人と候補の上限50件を読取Portへ渡し、Clockは読取の後に読む', async () => {
    const { service, readCandidates, order } = setup(read([]));

    await listMine(service);

    expect(MY_PENDING_INVITATION_CANDIDATE_LIMIT).toBe(50);
    expect(MY_PENDING_INVITATION_LIST_LIMIT).toBe(20);
    expect(readCandidates).toHaveBeenCalledTimes(1);
    expect(readCandidates.mock.calls[0]?.[0].recipientSubject).toBe(me);
    expect(readCandidates.mock.calls[0]?.[0].limit).toBe(50);
    expect(order).toEqual(['read', 'now']);
  });

  it('候補がなければ空の一覧を返し、通知しない', async () => {
    const { service, reportDeniedIndexHit } = setup(read([]));

    await expect(listMine(service)).resolves.toEqual({
      items: [],
      hasMore: false,
    });
    expect(reportDeniedIndexHit).not.toHaveBeenCalled();
  });

  it('自分宛てのPendingを、ADR §6の6項目だけで返す', async () => {
    const group = activeGroup(1, [
      invitation(1, me, '2026-11-02T00:00:00.000Z'),
    ]);
    const { service } = setup(read([loaded(group, 7)]));

    const list = await listMine(service);

    expect(list.hasMore).toBe(false);
    expect(list.items).toHaveLength(1);
    const [item] = list.items;
    expect(Object.keys(item ?? {}).sort()).toEqual([
      'activeParticipantCount',
      'expiresAt',
      'groupId',
      'groupVersion',
      'invitationId',
      'invitedAt',
    ]);
    expect(item?.invitationId.equals(invitationIdOf(1))).toBe(true);
    expect(item?.groupId.equals(groupIdOf(1))).toBe(true);
    expect(item?.groupVersion).toBe(7);
    expect(item?.invitedAt.value).toBe('2026-11-02T00:00:00.000Z');
    expect(item?.expiresAt.value).toBe('2026-11-09T00:00:00.000Z');
    expect(item?.activeParticipantCount).toBe(1);
    expect(Object.isFrozen(list)).toBe(true);
    expect(Object.isFrozen(list.items)).toBe(true);
    expect(Object.isFrozen(item)).toBe(true);
  });

  it('同じGroupの自分宛てPendingはそれぞれ1件として返し、他人宛てと終端の招待は返さない', async () => {
    const group = activeGroup(
      1,
      [
        invitation(1, me, '2026-11-02T00:00:00.000Z'),
        invitation(2, other, '2026-11-02T00:00:00.000Z'),
        invitation(3, me, '2026-11-03T00:00:00.000Z'),
        invitation(4, me, '2026-11-01T00:00:00.000Z', 'Cancelled'),
        invitation(5, third, '2026-11-04T00:00:00.000Z'),
      ],
      [participant('p-1', other, 1), participant('p-2', third, 2)],
    );
    const { service, reportDeniedIndexHit } = setup(read([loaded(group)]));

    const list = await listMine(service);

    expect(list.items.map(({ invitationId }) => invitationId.value)).toEqual([
      invitationIdOf(3).value,
      invitationIdOf(1).value,
    ]);
    expect(
      list.items.map(({ activeParticipantCount }) => activeParticipantCount),
    ).toEqual([2, 2]);
    expect(reportDeniedIndexHit).not.toHaveBeenCalled();
  });

  it('期限の時刻ちょうど以降のPendingは黙って除き、直前のPendingは返す', async () => {
    // 2026-10-29作成の期限は11-05 00:00（NOWと同時刻）。
    const group = activeGroup(1, [
      invitation(1, me, '2026-10-29T00:00:00.000Z'),
      invitation(2, me, '2026-10-28T00:00:00.000Z'),
      invitation(3, me, '2026-10-29T00:00:00.001Z'),
    ]);
    const { service, reportDeniedIndexHit } = setup(read([loaded(group)]));

    const list = await listMine(service);

    expect(list.items.map(({ invitationId }) => invitationId.value)).toEqual([
      invitationIdOf(3).value,
    ]);
    expect(reportDeniedIndexHit).not.toHaveBeenCalled();
  });

  it('自分宛てのPendingが期限切れだけのGroupは、不整合として通知せずに除く', async () => {
    const group = activeGroup(1, [
      invitation(1, me, '2026-10-20T00:00:00.000Z'),
    ]);
    const { service, reportDeniedIndexHit } = setup(read([loaded(group)]));

    await expect(listMine(service)).resolves.toEqual({
      items: [],
      hasMore: false,
    });
    expect(reportDeniedIndexHit).not.toHaveBeenCalled();
  });

  it.each([
    [
      'GroupがActiveでない',
      () => closingGroup(2, [invitation(1, me, '2026-11-02T00:00:00.000Z')]),
    ],
    [
      '自分がActive Participantである',
      () =>
        activeGroup(
          2,
          [invitation(1, me, '2026-11-02T00:00:00.000Z')],
          [participant('p-1', other, 1), participant('p-2', me, 2)],
        ),
    ],
    [
      '自分宛ての招待が取消済みだけ',
      () =>
        activeGroup(2, [
          invitation(1, me, '2026-11-02T00:00:00.000Z', 'Cancelled'),
        ]),
    ],
    [
      'Pendingが他人宛てだけ',
      () => activeGroup(2, [invitation(1, other, '2026-11-02T00:00:00.000Z')]),
    ],
  ])(
    '%sGroupは、groupIdだけを通知して除き、他のGroupは返す',
    async (_, denied) => {
      const valid = activeGroup(1, [
        invitation(9, me, '2026-11-02T00:00:00.000Z'),
      ]);
      const { service, reportDeniedIndexHit } = setup(
        read([loaded(valid), loaded(denied())]),
      );

      const list = await listMine(service);

      expect(list.items.map(({ groupId }) => groupId.value)).toEqual([
        groupIdOf(1).value,
      ]);
      expect(reportDeniedIndexHit).toHaveBeenCalledTimes(1);
      const [signal] = reportDeniedIndexHit.mock.calls[0] ?? [];
      expect(Object.keys(signal ?? {})).toEqual(['groupId']);
      expect(signal?.groupId.equals(groupIdOf(2))).toBe(true);
    },
  );

  it('Leftの旧Participantが宛先なら、Active Participantでないので返す', async () => {
    const group = activeGroup(
      1,
      [invitation(1, me, '2026-11-03T00:00:00.000Z')],
      [
        participant('p-1', other, 1),
        participant('p-2', me, 2, '2026-11-02T00:00:00.000Z'),
      ],
    );
    const { service } = setup(read([loaded(group)]));

    const list = await listMine(service);

    expect(list.items).toHaveLength(1);
    expect(list.items[0]?.activeParticipantCount).toBe(1);
  });

  it('Groupをまたいで招待の新しい順に並べ、同時刻はinvitationIdの昇順にする', async () => {
    const first = activeGroup(1, [
      invitation(4, me, '2026-11-02T00:00:00.000Z'),
      invitation(1, me, '2026-11-04T00:00:00.000Z'),
    ]);
    const second = activeGroup(2, [
      invitation(3, me, '2026-11-02T00:00:00.000Z'),
      invitation(2, me, '2026-11-03T00:00:00.000Z'),
    ]);
    const { service } = setup(read([loaded(first), loaded(second)]));

    const list = await listMine(service);

    expect(list.items.map(({ invitationId }) => invitationId.value)).toEqual([
      invitationIdOf(1).value,
      invitationIdOf(2).value,
      invitationIdOf(3).value,
      invitationIdOf(4).value,
    ]);
  });

  it.each([
    [20, false],
    [21, true],
  ])(
    '自分宛てが%i件なら最大20件を返し、続きありは%s',
    async (count, hasMore) => {
      const groups = Array.from({ length: count }, (_, index) =>
        loaded(
          activeGroup(index + 1, [
            invitation(
              index + 1,
              me,
              new Date(Date.UTC(2026, 10, 2, 0, 0, index)).toISOString(),
            ),
          ]),
        ),
      );
      const { service } = setup(read(groups));

      const list = await listMine(service);

      expect(list.items).toHaveLength(20);
      expect(list.hasMore).toBe(hasMore);
      // 最も古い招待（index 0）が、21件のときだけ切り捨てられる。
      expect(
        list.items.some(({ invitationId }) =>
          invitationId.equals(invitationIdOf(1)),
        ),
      ).toBe(!hasMore);
    },
  );

  it('索引の候補が上限を超えていれば、返す件数が少なくても続きありを返す', async () => {
    const group = activeGroup(1, [
      invitation(1, me, '2026-11-02T00:00:00.000Z'),
    ]);
    const { service } = setup(read([loaded(group)], true));

    await expect(listMine(service)).resolves.toMatchObject({ hasMore: true });
  });

  describe('障害と契約違反は一覧全体をUNAVAILABLEにする（PL-6）', () => {
    it('読取PortのUnavailable', async () => {
      const { service, clock } = setup({ kind: 'Unavailable' });

      await expectUnavailable(listMine(service));
      expect(clock).not.toHaveBeenCalled();
    });

    it('読取Portの例外は元の例外を外へ出さない', async () => {
      const { service } = setup(() =>
        Promise.reject(new Error(`database down for ${me.value}`)),
      );

      await expectUnavailable(listMine(service));
    });

    it('候補上限を超える件数', async () => {
      const groups = Array.from(
        { length: MY_PENDING_INVITATION_CANDIDATE_LIMIT + 1 },
        (_, index) => loaded(activeGroup(index + 1, [])),
      );
      const { service } = setup(read(groups));

      await expectUnavailable(listMine(service));
    });

    it('同じGroupの重複', async () => {
      const group = activeGroup(1, [
        invitation(1, me, '2026-11-02T00:00:00.000Z'),
      ]);
      const { service } = setup(read([loaded(group), loaded(group)]));

      await expectUnavailable(listMine(service));
    });

    it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
      '不正な版%s',
      async (version) => {
        const group = activeGroup(1, [
          invitation(1, me, '2026-11-02T00:00:00.000Z'),
        ]);
        const { service } = setup(read([loaded(group, version)]));

        await expectUnavailable(listMine(service));
      },
    );

    it('候補の超過有無が真偽値でない', async () => {
      const { service } = setup({
        kind: 'Read',
        groups: [],
        moreCandidates: 'yes' as unknown as boolean,
      });

      await expectUnavailable(listMine(service));
    });

    it('Clockの失敗', async () => {
      const { service } = setup(read([]), () => {
        throw new Error('clock unavailable');
      });

      await expectUnavailable(listMine(service));
    });

    it('通知の失敗', async () => {
      const denied = activeGroup(1, [
        invitation(1, other, '2026-11-02T00:00:00.000Z'),
      ]);
      const { service, reportDeniedIndexHit } = setup(read([loaded(denied)]));
      reportDeniedIndexHit.mockRejectedValueOnce(new Error('sink down'));

      await expectUnavailable(listMine(service));
    });
  });
});
