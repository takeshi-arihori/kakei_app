import { describe, expect, it } from 'vitest';

import {
  ActorSubject,
  CloseIntentId,
  Group,
  GroupId,
  InvitationId,
  ParticipantId,
  UtcInstant,
  type ParticipantSnapshot,
} from '../../domain/group.js';
import { GroupCommandService } from '../group-command-service.js';
import {
  CommandFingerprint,
  OperationId,
  type CommitGroupRequest,
  type FindOperationResult,
  type GroupCommandResult,
  type GroupRepository,
  type LoadedGroup,
} from '../group-repository.js';
import type {
  RecipientInvitationAcceptanceDecision,
  RecipientInvitationAcceptanceOutcome,
  RecipientInvitationAcceptancePort,
} from '../recipient-invitation-acceptance-port.js';
import {
  RecipientInvitationAcceptanceApplicationError,
  RecipientInvitationAcceptanceService,
  type AcceptRecipientInvitationCommand,
} from './accept-recipient-invitation.js';

const instant = (value: string): UtcInstant => UtcInstant.from(new Date(value));
const createdAt = instant('2026-11-01T00:00:00.000Z');
const invitedAt = instant('2026-11-02T00:00:00.000Z');
/** 招待の期限（作成の7日後）。 */
const expiryAt = instant('2026-11-09T00:00:00.000Z');
const acceptedAt = instant('2026-11-05T00:00:00.000Z');

const owner = ActorSubject.from('owner-353');
const me = ActorSubject.from('recipient-353');
const other = ActorSubject.from('other-353');
const groupId = GroupId.from('00000000-0000-4000-8000-000000000353');
const myInvitation = InvitationId.from('00000000-0000-4000-a000-000000000001');
const othersInvitation = InvitationId.from(
  '00000000-0000-4000-a000-000000000002',
);
const newParticipant = ParticipantId.from('p-new-353');
const operationId = OperationId.from('operation-353');

const groupWithMyInvitation = (): Group =>
  Group.create({
    id: groupId,
    initialParticipantId: ParticipantId.from('p-owner'),
    creatorSubject: owner,
    createdAt,
  }).inviteParticipant({
    actorSubject: owner,
    invitationId: myInvitation,
    targetSubject: me,
    createdAt: invitedAt,
  }).group;

const activeParticipant = (
  id: string,
  subject: ActorSubject,
  joinOrder: number,
): ParticipantSnapshot => ({
  id: ParticipantId.from(id),
  subject,
  joinedAt: createdAt,
  joinOrder,
  status: 'Active',
  leftAt: null,
});

const command = (
  overrides: Partial<AcceptRecipientInvitationCommand> = {},
): AcceptRecipientInvitationCommand => ({
  actorSubject: me,
  operationId,
  groupId,
  invitationId: myInvitation,
  expectedVersion: 2,
  ...overrides,
});

const fingerprintOf = (expectedVersion = 2, invitationId = myInvitation) =>
  CommandFingerprint.from(
    JSON.stringify([
      'AcceptInvitation',
      groupId.value,
      invitationId.value,
      expectedVersion,
    ]),
  );

const acceptedResult = (
  overrides: Partial<
    Extract<GroupCommandResult, { kind: 'InvitationAccepted' }>
  > = {},
): GroupCommandResult => ({
  kind: 'InvitationAccepted',
  groupId,
  invitationId: myInvitation,
  participantId: newParticipant,
  version: 3,
  ...overrides,
});

type AcceptInput = Parameters<
  RecipientInvitationAcceptancePort['acceptAsRecipient']
>[0];

/**
 * 受諾PortのFake。`locked`を設定すると、事前認可を通ったものとして`decide`を呼び、その判断を
 * 保存したかのように返す。`script`を設定するとその結果をそのまま返す。
 */
class FakeAcceptancePort implements RecipientInvitationAcceptancePort {
  readonly calls: AcceptInput[] = [];
  readonly decisions: RecipientInvitationAcceptanceDecision[] = [];
  locked: LoadedGroup | null = null;
  script:
    | ((input: AcceptInput) => Promise<RecipientInvitationAcceptanceOutcome>)
    | null = null;
  findResult: () => Promise<FindOperationResult> = () =>
    Promise.resolve({ kind: 'Missing' });
  findCalls = 0;

  acceptAsRecipient(
    input: AcceptInput,
  ): Promise<RecipientInvitationAcceptanceOutcome> {
    this.calls.push(input);
    if (this.script !== null) return this.script(input);
    if (this.locked === null) return Promise.resolve({ kind: 'NotRecipient' });
    const decision = input.decide(this.locked);
    this.decisions.push(decision);
    if (decision.kind === 'Reject') {
      return Promise.resolve({
        kind: 'Rejected',
        rejection: decision.rejection,
      });
    }
    return Promise.resolve({
      kind: 'Committed',
      result: {
        ...decision.request.result,
        version: this.locked.version + 1,
      },
    });
  }

  findOperation(): Promise<FindOperationResult> {
    this.findCalls += 1;
    return this.findResult();
  }
}

const setup = (
  options: Readonly<{
    locked?: LoadedGroup | null;
    now?: () => UtcInstant;
    nextParticipantId?: () => ParticipantId;
  }> = {},
) => {
  const port = new FakeAcceptancePort();
  port.locked =
    options.locked === undefined
      ? { group: groupWithMyInvitation(), version: 2 }
      : options.locked;
  const clock = { reads: 0 };
  const ids = { issued: 0 };
  const service = new RecipientInvitationAcceptanceService(port, {
    now: () => {
      clock.reads += 1;
      return (options.now ?? (() => acceptedAt))();
    },
    nextParticipantId: () => {
      ids.issued += 1;
      return (options.nextParticipantId ?? (() => newParticipant))();
    },
  });
  return { port, service, clock, ids };
};

const expectError = async (
  promise: Promise<unknown>,
  code: RecipientInvitationAcceptanceApplicationError['code'],
) => {
  const error = await promise.then(
    () => {
      throw new Error('expected the acceptance to fail');
    },
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(RecipientInvitationAcceptanceApplicationError);
  expect((error as RecipientInvitationAcceptanceApplicationError).code).toBe(
    code,
  );
  // ErrorはActor・Group・Invitationを含めない。
  const message = (error as Error).message;
  for (const secret of [me.value, groupId.value, myInvitation.value]) {
    expect(message).not.toContain(secret);
  }
  expect((error as Error).cause).toBeUndefined();
};

describe('RecipientInvitationAcceptanceServiceの入力（AC-8）', () => {
  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    '期待版%sはPortを呼ばずINVALID_EXPECTED_VERSIONにする',
    async (expectedVersion) => {
      const { port, service } = setup();

      await expectError(
        service.accept(command({ expectedVersion })),
        'INVALID_EXPECTED_VERSION',
      );
      expect(port.calls).toHaveLength(0);
    },
  );

  it('宛先本人・operation・Groupと、既存の内部Command AcceptInvitationと同じfingerprintでPortを呼ぶ（AC-5）', async () => {
    const { port, service } = setup();

    await service.accept(command());

    expect(port.calls).toHaveLength(1);
    const call = port.calls[0];
    expect(call.actorSubject).toBe(me);
    expect(call.operationId).toBe(operationId);
    expect(call.groupId).toBe(groupId);
    expect(call.fingerprint.equals(fingerprintOf())).toBe(true);
  });

  it('fingerprintは内部CommandのGroupCommandService.acceptInvitationが保存するものと一致する（AC-5）', async () => {
    const saved: CommitGroupRequest[] = [];
    const repository: GroupRepository = {
      load: () =>
        Promise.resolve({ group: groupWithMyInvitation(), version: 2 }),
      findOperation: () => Promise.resolve({ kind: 'Missing' }),
      commit: (request) => {
        saved.push(request);
        return Promise.resolve({
          kind: 'Committed',
          result: { ...request.result, version: 3 },
        });
      },
    };
    await new GroupCommandService(repository, {
      nextGroupId: () => groupId,
      nextParticipantId: () => newParticipant,
      nextInvitationId: () => myInvitation,
      nextCloseIntentId: () => {
        throw new Error('not used');
      },
      now: () => acceptedAt,
    }).acceptInvitation(command());
    const { port, service } = setup();

    await service.accept(command());

    expect(saved).toHaveLength(1);
    const internal = saved[0].operation.fingerprint;
    expect(internal).toBeInstanceOf(CommandFingerprint);
    expect(port.calls[0].fingerprint.equals(internal)).toBe(true);
  });
});

describe('RecipientInvitationAcceptanceServiceのLock後の判断（AC-2・AC-3・AC-4）', () => {
  it('期待版が一致すれば、Lock後のClockと新しいParticipantで受諾を保存する計画を返す', async () => {
    const { port, service, clock, ids } = setup();

    const result = await service.accept(command());

    expect(result).toEqual({
      kind: 'InvitationAccepted',
      groupId,
      invitationId: myInvitation,
      participantId: newParticipant,
      version: 3,
    });
    expect(clock.reads).toBe(1);
    expect(ids.issued).toBe(1);
    const decision = port.decisions[0];
    if (decision?.kind !== 'Accept') throw new Error('expected Accept');
    const { request } = decision;
    expect(request.group.id).toBe(groupId);
    expect(request.expectedVersion).toBe(2);
    expect(request.stateChanged).toBe(true);
    expect(request.membershipChanges).toEqual([
      { kind: 'Joined', participantId: newParticipant, at: acceptedAt },
    ]);
    expect(request.invitationChanges).toEqual([
      {
        kind: 'Consumed',
        invitationId: myInvitation,
        participantId: newParticipant,
        at: acceptedAt,
      },
    ]);
    expect(request.groupCloseChanges).toEqual([]);
    expect(request.operation.actorSubject).toBe(me);
    expect(request.operation.operationId).toBe(operationId);
    expect(request.operation.fingerprint.equals(fingerprintOf())).toBe(true);
    expect(request.result).toEqual({
      kind: 'InvitationAccepted',
      groupId,
      invitationId: myInvitation,
      participantId: newParticipant,
    });
    const joined = request.group.participants.find(({ id }) =>
      id.equals(newParticipant),
    );
    expect(joined?.subject).toEqual(me);
    expect(joined?.status).toBe('Active');
    expect(
      request.group.invitations.find(({ id }) => id.equals(myInvitation))
        ?.status,
    ).toBe('Consumed');
  });

  it('期待版が一致しなければ、Domainの判断・Clock・ID生成より前にCONFLICTで拒否する', async () => {
    const { port, service, clock, ids } = setup({
      locked: { group: groupWithMyInvitation(), version: 3 },
    });

    await expectError(service.accept(command()), 'CONFLICT');
    expect(port.decisions).toEqual([{ kind: 'Reject', rejection: 'CONFLICT' }]);
    expect(clock.reads).toBe(0);
    expect(ids.issued).toBe(0);
  });

  it('期待版が一致しなくても、他の拒否理由（受諾済み等）より版の不一致を優先する', async () => {
    const consumed = groupWithMyInvitation().acceptInvitation({
      actorSubject: me,
      invitationId: myInvitation,
      participantId: ParticipantId.from('p-earlier'),
      acceptedAt,
    }).group;
    const { service } = setup({ locked: { group: consumed, version: 3 } });

    await expectError(service.accept(command()), 'CONFLICT');
  });

  const notFoundCases: readonly [
    string,
    () => Readonly<{
      group: Group;
      invitationId?: InvitationId;
      now?: UtcInstant;
    }>,
  ][] = [
    [
      'Invitationが存在しない',
      () => ({
        group: groupWithMyInvitation(),
        invitationId: InvitationId.from('00000000-0000-4000-a000-0000000000ff'),
      }),
    ],
    [
      'Invitationが取消済み',
      () => ({
        group: groupWithMyInvitation().cancelInvitation({
          actorSubject: owner,
          invitationId: myInvitation,
          cancelledAt: acceptedAt,
        }).group,
      }),
    ],
    [
      'Invitationが受諾済み（自分は退出してActiveでない）',
      () => {
        const accepted = groupWithMyInvitation().acceptInvitation({
          actorSubject: me,
          invitationId: myInvitation,
          participantId: ParticipantId.from('p-earlier'),
          acceptedAt,
        }).group;
        return {
          group: accepted.leave({
            actorSubject: me,
            participantId: ParticipantId.from('p-earlier'),
            leftAt: acceptedAt,
          }).group,
        };
      },
    ],
    [
      'Invitationの期限ちょうど（now = expiryAt）',
      () => ({ group: groupWithMyInvitation(), now: expiryAt }),
    ],
    [
      'Invitationが他人宛て',
      () => ({
        group: groupWithMyInvitation().inviteParticipant({
          actorSubject: owner,
          invitationId: othersInvitation,
          targetSubject: other,
          createdAt: invitedAt,
        }).group,
        invitationId: othersInvitation,
      }),
    ],
    [
      'GroupがActiveでない（Closing）',
      () => ({
        group: groupWithMyInvitation().startClosing({
          actorSubject: owner,
          closeIntentId: CloseIntentId.from(
            '00000000-0000-4000-b000-000000000353',
          ),
          cutoff: acceptedAt,
        }).group,
      }),
    ],
    [
      'Active Participantが4人',
      () => ({
        group: Group.restore({
          ...groupWithMyInvitation().toSnapshot(),
          participants: [
            activeParticipant('p-owner', owner, 1),
            activeParticipant('p-2', ActorSubject.from('member-2'), 2),
            activeParticipant('p-3', ActorSubject.from('member-3'), 3),
            activeParticipant('p-4', ActorSubject.from('member-4'), 4),
          ],
        }),
      }),
    ],
    [
      '自分がすでにActive Participant',
      () => ({
        group: Group.restore({
          ...groupWithMyInvitation().toSnapshot(),
          participants: [
            activeParticipant('p-owner', owner, 1),
            activeParticipant('p-me', me, 2),
          ],
        }),
      }),
    ],
  ];

  it.each(notFoundCases)(
    '期待版の一致後、%sならNOT_FOUNDで拒否し保存しない',
    async (_, arrange) => {
      const { group, invitationId, now } = arrange();
      const { port, service } = setup({
        locked: { group, version: 2 },
        ...(now === undefined ? {} : { now: () => now }),
      });

      await expectError(
        service.accept(
          command(invitationId === undefined ? {} : { invitationId }),
        ),
        'NOT_FOUND',
      );
      expect(port.decisions).toEqual([
        { kind: 'Reject', rejection: 'NOT_FOUND' },
      ]);
    },
  );

  it('期限の1ミリ秒前なら受諾できる', async () => {
    const { service } = setup({
      now: () => instant('2026-11-08T23:59:59.999Z'),
    });

    await expect(service.accept(command())).resolves.toMatchObject({
      kind: 'InvitationAccepted',
    });
  });

  it.each([
    [
      'Clockが招待の作成時刻より前（ADRに列挙のない拒否）',
      { now: () => instant('2026-11-01T12:00:00.000Z') },
    ],
    [
      '新しいParticipantIdが既存のParticipantと衝突する',
      { nextParticipantId: () => ParticipantId.from('p-owner') },
    ],
    [
      'Clockが失敗する',
      {
        now: () => {
          throw new Error('clock down');
        },
      },
    ],
    [
      'ParticipantIdの生成が失敗する',
      {
        nextParticipantId: () => {
          throw new Error('rng down');
        },
      },
    ],
  ] as const)('%sならUNAVAILABLEで拒否し保存しない', async (_, options) => {
    const { port, service } = setup(options);

    await expectError(service.accept(command()), 'UNAVAILABLE');
    expect(port.decisions).toEqual([
      { kind: 'Reject', rejection: 'UNAVAILABLE' },
    ]);
    // 確定した拒否なので、結果不明の照合はしない。
    expect(port.findCalls).toBe(0);
  });
});

describe('RecipientInvitationAcceptanceServiceのPortの結果の写像', () => {
  const scripted = (outcome: RecipientInvitationAcceptanceOutcome) => {
    const context = setup();
    context.port.script = () => Promise.resolve(outcome);
    return context;
  };

  it('宛先索引でhitしなければ、判断を呼ばずNOT_FOUNDにする（AC-1）', async () => {
    const { port, service, clock, ids } = setup({ locked: null });

    await expectError(service.accept(command()), 'NOT_FOUND');
    expect(port.decisions).toHaveLength(0);
    expect(clock.reads).toBe(0);
    expect(ids.issued).toBe(0);
    expect(port.findCalls).toBe(0);
  });

  it('期待版が違っても、宛先索引でhitしなければCONFLICTではなくNOT_FOUNDにする（AC-1）', async () => {
    const { service } = setup({ locked: null });

    await expectError(
      service.accept(command({ expectedVersion: 99 })),
      'NOT_FOUND',
    );
  });

  it('保存済みの受諾の再送は、その結果を返す（AC-5）', async () => {
    const { service, clock } = scripted({
      kind: 'Replayed',
      result: acceptedResult({ version: 7 }),
    });

    await expect(service.accept(command())).resolves.toEqual(
      acceptedResult({ version: 7 }),
    );
    expect(clock.reads).toBe(0);
  });

  it('再送の結果が受諾でなければOPERATION_MISMATCHにする', async () => {
    const { service } = scripted({
      kind: 'Replayed',
      result: {
        kind: 'InvitationCancelled',
        groupId,
        invitationId: myInvitation,
        version: 3,
      },
    });

    await expectError(service.accept(command()), 'OPERATION_MISMATCH');
  });

  it('同じoperationIdを別の内容で使っていればOPERATION_MISMATCHにする（AC-5）', async () => {
    const { service, port } = scripted({ kind: 'OperationMismatch' });

    await expectError(service.accept(command()), 'OPERATION_MISMATCH');
    expect(port.findCalls).toBe(0);
  });

  it.each(['CONFLICT', 'NOT_FOUND', 'UNAVAILABLE'] as const)(
    'Portが返した拒否%sをそのままApplication Errorにし、結果不明の照合をしない',
    async (rejection) => {
      const { service, port } = scripted({ kind: 'Rejected', rejection });

      await expectError(service.accept(command()), rejection);
      expect(port.findCalls).toBe(0);
    },
  );
});

describe('RecipientInvitationAcceptanceServiceの障害と結果不明（AC-7）', () => {
  const unavailable = (
    findResult: () => Promise<FindOperationResult>,
    outcome: () => Promise<RecipientInvitationAcceptanceOutcome> = () =>
      Promise.resolve({ kind: 'Unavailable' }),
  ) => {
    const context = setup();
    context.port.script = outcome;
    context.port.findResult = findResult;
    return context;
  };

  it('同じoperationの保存成功が見つかれば、その結果を返す', async () => {
    const { service, port } = unavailable(() =>
      Promise.resolve({
        kind: 'Found',
        operation: {
          actorSubject: me,
          operationId,
          fingerprint: fingerprintOf(),
          result: acceptedResult(),
        },
      }),
    );

    await expect(service.accept(command())).resolves.toEqual(acceptedResult());
    expect(port.findCalls).toBe(1);
    expect(port.calls).toHaveLength(1);
  });

  it('Portが例外で失敗した場合も、結果不明として1回だけ照合する', async () => {
    const { service, port } = unavailable(
      () => Promise.resolve({ kind: 'Missing' }),
      () => Promise.reject(new Error('pool exhausted')),
    );

    await expectError(service.accept(command()), 'UNAVAILABLE');
    expect(port.findCalls).toBe(1);
    expect(port.calls).toHaveLength(1);
  });

  it('保存成功が見つからなければ、新規処理を再実行せずUNAVAILABLEにする', async () => {
    const { service, port } = unavailable(() =>
      Promise.resolve({ kind: 'Missing' }),
    );

    await expectError(service.accept(command()), 'UNAVAILABLE');
    expect(port.calls).toHaveLength(1);
  });

  it('見つかった保存成功の内容が違えばOPERATION_MISMATCHにする', async () => {
    const { service } = unavailable(() =>
      Promise.resolve({
        kind: 'Found',
        operation: {
          actorSubject: me,
          operationId,
          fingerprint: fingerprintOf(3),
          result: acceptedResult(),
        },
      }),
    );

    await expectError(service.accept(command()), 'OPERATION_MISMATCH');
  });

  it('別actionの保存成功ならOPERATION_MISMATCHにする', async () => {
    const { service } = unavailable(() =>
      Promise.resolve({ kind: 'OperationMismatch' }),
    );

    await expectError(service.accept(command()), 'OPERATION_MISMATCH');
  });

  it('照合も失敗したらUNAVAILABLEにする', async () => {
    const { service } = unavailable(() =>
      Promise.reject(new Error('read unavailable')),
    );

    await expectError(service.accept(command()), 'UNAVAILABLE');
  });
});
