import { describe, expect, it } from 'vitest';

import {
  ActorSubject,
  CloseIntentId,
  Group,
  GroupId,
  InvitationId,
  ParticipantId,
  UtcInstant,
  type GroupCloseContext,
} from '../domain/group.js';
import {
  judgeExpenseChange,
  judgeExpenseDetailViewing,
  judgeExpenseRegistration,
  judgeExpenseViewing,
} from './expense-membership.js';
import {
  judgeSettlementOperation,
  judgeSettlementViewing,
} from './settlement-membership.js';

const owner = ActorSubject.from('expense-383-owner');
const member = ActorSubject.from('expense-383-member');
const invited = ActorSubject.from('expense-383-invited');
const stranger = ActorSubject.from('expense-383-stranger');
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (day: number) => UtcInstant.from(new Date(Date.UTC(2026, 11, day)));
const closeIntentId = CloseIntentId.from(uuid(900));

const join = (group: Group, subject: ActorSubject, n: number): Group =>
  group
    .inviteParticipant({
      actorSubject: owner,
      targetSubject: subject,
      invitationId: InvitationId.from(uuid(100 + n)),
      createdAt: at(1),
    })
    .group.acceptInvitation({
      actorSubject: subject,
      invitationId: InvitationId.from(uuid(100 + n)),
      participantId: ParticipantId.from(uuid(n)),
      acceptedAt: at(2),
    }).group;

const alone = Group.create({
  id: GroupId.from(uuid(500)),
  creatorSubject: owner,
  initialParticipantId: ParticipantId.from(uuid(1)),
  createdAt: at(1),
});
const active = join(alone, member, 2).inviteParticipant({
  actorSubject: owner,
  targetSubject: invited,
  invitationId: InvitationId.from(uuid(199)),
  createdAt: at(2),
}).group;
const left = active.leave({
  actorSubject: member,
  participantId: ParticipantId.from(uuid(2)),
  leftAt: at(3),
}).group;
/** Ownerがownerからmemberへ交代したGroup。 */
const transferred = active.transferOwnership({
  actorSubject: owner,
  targetParticipantId: ParticipantId.from(uuid(2)),
}).group;
const closing = active.startClosing({
  actorSubject: owner,
  closeIntentId,
  cutoff: at(3),
}).group;
const canceling = closing.reserveClosingCancellation({
  actorSubject: owner,
  closeIntentId,
}).group;
const archived = (['ExpenseRecording', 'Settlement'] as GroupCloseContext[])
  .reduce(
    (group, context) =>
      group.recordCloseFenceReceipt({
        kind: 'CloseFenceInstalled',
        groupId: group.id,
        closeIntentId,
        context,
        cutoff: at(3),
        fenceVersion: 1,
        eligible: true,
        completedAt: at(3),
      }).group,
    closing,
  )
  .archive({ actorSubject: owner, closeIntentId, archivedAt: at(4) }).group;

const notAvailable = { kind: 'NotAvailable' };

describe('judgeExpenseRegistration', () => {
  it('ActiveなGroupのActive参加者には、全員の参照と参加順だけを参加順に返す', () => {
    const expected = {
      kind: 'Confirmed',
      participants: [
        { participantId: uuid(1), joinOrder: 1 },
        { participantId: uuid(2), joinOrder: 2 },
      ],
    };

    expect(judgeExpenseRegistration(active, owner)).toEqual(expected);
    expect(judgeExpenseRegistration(active, member)).toEqual(expected);
  });

  it('1人のGroupと上限の4人のGroupでも全員を返す', () => {
    const full = [3, 4].reduce(
      (group, n) => join(group, ActorSubject.from(`expense-383-${n}`), n),
      join(alone, member, 2),
    );

    expect(judgeExpenseRegistration(alone, owner)).toEqual({
      kind: 'Confirmed',
      participants: [{ participantId: uuid(1), joinOrder: 1 }],
    });
    expect(judgeExpenseRegistration(full, member)).toEqual({
      kind: 'Confirmed',
      participants: [1, 2, 3, 4].map((n) => ({
        participantId: uuid(n),
        joinOrder: n,
      })),
    });
  });

  it('退出した参加者を含めず、再参加した人は新しい参照と参加順で返す', () => {
    expect(judgeExpenseRegistration(left, owner)).toEqual({
      kind: 'Confirmed',
      participants: [{ participantId: uuid(1), joinOrder: 1 }],
    });
    expect(judgeExpenseRegistration(join(left, member, 7), member)).toEqual({
      kind: 'Confirmed',
      participants: [
        { participantId: uuid(1), joinOrder: 1 },
        { participantId: uuid(7), joinOrder: 3 },
      ],
    });
  });

  it.each([
    ['参加していない人', active, stranger],
    ['招待中の人', active, invited],
    ['退出した人', left, member],
    ['Closing中のOwner', closing, owner],
    ['Closing中の参加者', closing, member],
    ['終了の取消中のOwner', canceling, owner],
    ['ArchivedのownerAtArchive', archived, owner],
    ['Archivedの元参加者', archived, member],
  ])('%sは、理由を持たないNotAvailableにする', (_, group, actor) => {
    expect(judgeExpenseRegistration(group, actor)).toEqual(notAvailable);
  });
});

describe('judgeExpenseViewing', () => {
  it.each([
    ['ActiveのOwner', active, owner],
    ['Activeの参加者', active, member],
    ['Closing中の参加者', closing, member],
    ['終了の取消中の参加者', canceling, member],
    ['ArchivedのownerAtArchive', archived, owner],
  ])('%sには、閲覧できる事実だけを返す', (_, group, actor) => {
    expect(judgeExpenseViewing(group, actor)).toEqual({ kind: 'Confirmed' });
  });

  it.each([
    ['参加していない人', active, stranger],
    ['招待中の人', active, invited],
    ['退出した人', left, member],
    ['Archivedの元参加者', archived, member],
  ])('%sは、理由を持たないNotAvailableにする', (_, group, actor) => {
    expect(judgeExpenseViewing(group, actor)).toEqual(notAvailable);
  });
});

// 支出の変更と精算の操作は、型を共有しないが、通す人と返す事実が同じである。
describe.each([
  ['judgeExpenseChange', judgeExpenseChange],
  ['judgeSettlementOperation', judgeSettlementOperation],
])('%s', (_name, judge) => {
  const confirmed = (
    n: number,
    joinOrder: number,
    isCurrentOwner: boolean,
  ) => ({
    kind: 'Confirmed',
    participantId: uuid(n),
    joinOrder,
    isCurrentOwner,
  });

  it.each([
    ['Owner', active, owner, confirmed(1, 1, true)],
    ['Owner以外の参加者', active, member, confirmed(2, 2, false)],
    ['交代した後の新しいOwner', transferred, member, confirmed(2, 2, true)],
    ['交代した後の前のOwner', transferred, owner, confirmed(1, 1, false)],
    ['再参加した人', join(left, member, 7), member, confirmed(7, 3, false)],
  ])(
    '%sには、本人の参照と参加順、現在のOwnerかだけを返す',
    (_, group, actor, expected) => {
      expect(judge(group, actor)).toEqual(expected);
    },
  );

  it.each([
    ['参加していない人', active, stranger],
    ['招待中の人', active, invited],
    ['退出した人', left, member],
    ['Closing中のOwner', closing, owner],
    ['Closing中の参加者', closing, member],
    ['終了の取消中のOwner', canceling, owner],
    ['ArchivedのownerAtArchive', archived, owner],
    ['Archivedの元参加者', archived, member],
  ])('%sは、理由を持たないNotAvailableにする', (_, group, actor) => {
    expect(judge(group, actor)).toEqual(notAvailable);
  });
});

describe('judgeExpenseDetailViewing', () => {
  it.each([
    ['ActiveのOwner', active, owner, true, true],
    ['Activeの参加者', active, member, false, true],
    ['交代した後の新しいOwner', transferred, member, true, true],
    ['交代した後の前のOwner', transferred, owner, false, true],
    ['Closing中のOwner', closing, owner, true, false],
    ['Closing中の参加者', closing, member, false, false],
    ['終了の取消中のOwner', canceling, owner, true, false],
    // Archivedには現在のOwnerがいない。
    ['ArchivedのownerAtArchive', archived, owner, false, false],
  ])(
    '%sには、現在のOwnerかとGroupがActiveかだけを返す',
    (_, group, actor, isCurrentOwner, isGroupActive) => {
      expect(judgeExpenseDetailViewing(group, actor)).toEqual({
        kind: 'Confirmed',
        isCurrentOwner,
        isGroupActive,
      });
    },
  );

  it.each([
    ['参加していない人', active, stranger],
    ['招待中の人', active, invited],
    ['退出した人', left, member],
    ['Archivedの元参加者', archived, member],
  ])('%sは、理由を持たないNotAvailableにする', (_, group, actor) => {
    expect(judgeExpenseDetailViewing(group, actor)).toEqual(notAvailable);
  });
});

describe('judgeSettlementViewing', () => {
  const confirmed = (
    n: number,
    joinOrder: number,
    isOwner: boolean,
    isGroupActive: boolean,
  ) => ({
    kind: 'Confirmed',
    participantId: uuid(n),
    joinOrder,
    isOwner,
    isGroupActive,
  });

  it.each([
    ['ActiveのOwner', active, owner, confirmed(1, 1, true, true)],
    ['Activeの参加者', active, member, confirmed(2, 2, false, true)],
    [
      '交代した後の新しいOwner',
      transferred,
      member,
      confirmed(2, 2, true, true),
    ],
    ['交代した後の前のOwner', transferred, owner, confirmed(1, 1, false, true)],
    [
      '再参加した人',
      join(left, member, 7),
      member,
      confirmed(7, 3, false, true),
    ],
    ['Closing中のOwner', closing, owner, confirmed(1, 1, true, false)],
    ['Closing中の参加者', closing, member, confirmed(2, 2, false, false)],
    ['終了の取消中のOwner', canceling, owner, confirmed(1, 1, true, false)],
    ['終了の取消中の参加者', canceling, member, confirmed(2, 2, false, false)],
    // 支出の詳細と違い、Archive後もOwnerの参照範囲を持つ（ADR #55 §4）。
    ['ArchivedのownerAtArchive', archived, owner, confirmed(1, 1, true, false)],
  ])(
    '%sには、本人の参照と参加順、Ownerか、GroupがActiveかだけを返す',
    (_, group, actor, expected) => {
      expect(judgeSettlementViewing(group, actor)).toEqual(expected);
    },
  );

  it.each([
    ['参加していない人', active, stranger],
    ['招待中の人', active, invited],
    ['退出した人', left, member],
    ['Archivedの元参加者', archived, member],
  ])('%sは、理由を持たないNotAvailableにする', (_, group, actor) => {
    expect(judgeSettlementViewing(group, actor)).toEqual(notAvailable);
  });
});
