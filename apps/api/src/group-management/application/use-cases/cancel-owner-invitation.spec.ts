import { describe, expect, it } from 'vitest';

import {
  ActorSubject,
  CloseIntentId,
  Group,
  GroupId,
  GroupInvariantViolation,
  InvitationId,
  ParticipantId,
  UtcInstant,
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
  OwnerInvitationCancellationDecision,
  OwnerInvitationCancellationOutcome,
  OwnerInvitationCancellationPort,
} from '../owner-invitation-cancellation-port.js';
import {
  OwnerInvitationCancellationApplicationError,
  OwnerInvitationCancellationService,
  type CancelOwnerInvitationCommand,
} from './cancel-owner-invitation.js';

const instant = (value: string): UtcInstant => UtcInstant.from(new Date(value));
const createdAt = instant('2026-11-01T00:00:00.000Z');
const invitedAt = instant('2026-11-02T00:00:00.000Z');
/** 招待の期限（作成の7日後）。 */
const expiryAt = instant('2026-11-09T00:00:00.000Z');
const cancelledAt = instant('2026-11-05T00:00:00.000Z');

const owner = ActorSubject.from('owner-359');
const member = ActorSubject.from('member-359');
const recipient = ActorSubject.from('recipient-359');
const groupId = GroupId.from('00000000-0000-4000-8000-000000000359');
const invitationId = InvitationId.from('00000000-0000-4000-a000-000000000001');
const memberParticipant = ParticipantId.from('p-member');
const operationId = OperationId.from('operation-359');

/** OwnerがrecipientをPendingで招待したActive Group（版2）。 */
const groupWithPendingInvitation = (): Group =>
  Group.create({
    id: groupId,
    initialParticipantId: ParticipantId.from('p-owner'),
    creatorSubject: owner,
    createdAt,
  }).inviteParticipant({
    actorSubject: owner,
    invitationId,
    targetSubject: recipient,
    createdAt: invitedAt,
  }).group;

/** memberを参加させた後に、recipientをPendingで招待したActive Group。 */
const groupWithMemberAndPendingInvitation = (): Group => {
  const memberInvitation = InvitationId.from(
    '00000000-0000-4000-a000-000000000009',
  );
  const joined = Group.create({
    id: groupId,
    initialParticipantId: ParticipantId.from('p-owner'),
    creatorSubject: owner,
    createdAt,
  })
    .inviteParticipant({
      actorSubject: owner,
      invitationId: memberInvitation,
      targetSubject: member,
      createdAt,
    })
    .group.acceptInvitation({
      actorSubject: member,
      invitationId: memberInvitation,
      participantId: memberParticipant,
      acceptedAt: createdAt,
    }).group;
  return joined.inviteParticipant({
    actorSubject: owner,
    invitationId,
    targetSubject: recipient,
    createdAt: invitedAt,
  }).group;
};

const command = (
  overrides: Partial<CancelOwnerInvitationCommand> = {},
): CancelOwnerInvitationCommand => ({
  actorSubject: owner,
  operationId,
  groupId,
  invitationId,
  expectedVersion: 2,
  ...overrides,
});

const fingerprintOf = (expectedVersion = 2, target = invitationId) =>
  CommandFingerprint.from(
    JSON.stringify([
      'CancelInvitation',
      groupId.value,
      target.value,
      expectedVersion,
    ]),
  );

const cancelledResult = (
  overrides: Partial<
    Extract<GroupCommandResult, { kind: 'InvitationCancelled' }>
  > = {},
): GroupCommandResult => ({
  kind: 'InvitationCancelled',
  groupId,
  invitationId,
  version: 3,
  ...overrides,
});

type CancelInput = Parameters<
  OwnerInvitationCancellationPort['cancelAsOwner']
>[0];

/**
 * 取消PortのFake。`locked`を設定すると、事前認可を通ったものとして`decide`を呼び、その判断を
 * 保存したかのように返す。`script`を設定するとその結果をそのまま返す。
 */
class FakeCancellationPort implements OwnerInvitationCancellationPort {
  readonly calls: CancelInput[] = [];
  readonly decisions: OwnerInvitationCancellationDecision[] = [];
  locked: LoadedGroup | null = null;
  script:
    | ((input: CancelInput) => Promise<OwnerInvitationCancellationOutcome>)
    | null = null;
  findResult: () => Promise<FindOperationResult> = () =>
    Promise.resolve({ kind: 'Missing' });
  findCalls = 0;

  cancelAsOwner(
    input: CancelInput,
  ): Promise<OwnerInvitationCancellationOutcome> {
    this.calls.push(input);
    if (this.script !== null) return this.script(input);
    if (this.locked === null) return Promise.resolve({ kind: 'NotIndexed' });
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
  }> = {},
) => {
  const port = new FakeCancellationPort();
  port.locked =
    options.locked === undefined
      ? { group: groupWithPendingInvitation(), version: 2 }
      : options.locked;
  const clock = { reads: 0 };
  const service = new OwnerInvitationCancellationService(port, {
    now: () => {
      clock.reads += 1;
      return (options.now ?? (() => cancelledAt))();
    },
  });
  return { port, service, clock };
};

const expectError = async (
  promise: Promise<unknown>,
  code: OwnerInvitationCancellationApplicationError['code'],
) => {
  const error = await promise.then(
    () => {
      throw new Error('expected the cancellation to fail');
    },
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(OwnerInvitationCancellationApplicationError);
  expect((error as OwnerInvitationCancellationApplicationError).code).toBe(
    code,
  );
  // ErrorはActor・Group・Invitationを含めない。
  const message = (error as Error).message;
  for (const secret of [owner.value, groupId.value, invitationId.value]) {
    expect(message).not.toContain(secret);
  }
  expect((error as Error).cause).toBeUndefined();
};

describe('OwnerInvitationCancellationServiceの入力', () => {
  it.each([
    0,
    -1,
    1.5,
    Number.NaN,
    Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER + 1,
  ])(
    '期待版%sは、1以上で+1してもsafe integerでないので、Portを呼ばずINVALID_EXPECTED_VERSIONにする',
    async (expectedVersion) => {
      const { port, service } = setup();

      await expectError(
        service.cancel(command({ expectedVersion })),
        'INVALID_EXPECTED_VERSION',
      );
      expect(port.calls).toHaveLength(0);
    },
  );

  it('期待版の受理範囲の端（MAX_SAFE_INTEGER - 1）はPortへ渡す', async () => {
    const { port, service } = setup({ locked: null });

    await expectError(
      service.cancel(command({ expectedVersion: Number.MAX_SAFE_INTEGER - 1 })),
      'NOT_FOUND',
    );
    expect(port.calls).toHaveLength(1);
  });

  it('操作者・operation・Groupと、既存の内部Command CancelInvitationと同じfingerprintでPortを呼ぶ（OC-POST-2）', async () => {
    const { port, service } = setup();

    await service.cancel(command());

    expect(port.calls).toHaveLength(1);
    const call = port.calls[0];
    expect(call.actorSubject).toBe(owner);
    expect(call.operationId).toBe(operationId);
    expect(call.groupId).toBe(groupId);
    expect(call.fingerprint.equals(fingerprintOf())).toBe(true);
  });

  it('fingerprintは内部CommandのGroupCommandService.cancelInvitationが保存するものと一致する（OC-POST-2）', async () => {
    const saved: CommitGroupRequest[] = [];
    const repository: GroupRepository = {
      load: () =>
        Promise.resolve({ group: groupWithPendingInvitation(), version: 2 }),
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
      nextParticipantId: () => memberParticipant,
      nextInvitationId: () => invitationId,
      nextCloseIntentId: () => {
        throw new Error('not used');
      },
      now: () => cancelledAt,
    }).cancelInvitation(command());
    const { port, service } = setup();

    await service.cancel(command());

    expect(saved).toHaveLength(1);
    const internal = saved[0].operation.fingerprint;
    expect(internal).toBeInstanceOf(CommandFingerprint);
    expect(port.calls[0].fingerprint.equals(internal)).toBe(true);
  });
});

describe('OwnerInvitationCancellationServiceのLock後の判断（OC-PRE-4・OC-PRE-5・OC-POST-1）', () => {
  it('期待版が一致すれば、Lock後のClockで取消を保存する計画を返し、結果はgroupIdとinvitationIdだけにする', async () => {
    const { port, service, clock } = setup();

    const result = await service.cancel(command());

    expect(result).toEqual({ groupId, invitationId });
    expect(Object.keys(result).sort()).toEqual(['groupId', 'invitationId']);
    expect(clock.reads).toBe(1);
    const decision = port.decisions[0];
    if (decision?.kind !== 'Cancel') throw new Error('expected Cancel');
    const { request } = decision;
    const before = groupWithPendingInvitation();
    expect(request.group.id).toBe(groupId);
    expect(request.expectedVersion).toBe(2);
    expect(request.stateChanged).toBe(true);
    expect(request.membershipChanges).toEqual([]);
    expect(request.invitationChanges).toEqual([
      { kind: 'Cancelled', invitationId, at: cancelledAt },
    ]);
    expect(request.groupCloseChanges).toEqual([]);
    expect(request.operation.actorSubject).toBe(owner);
    expect(request.operation.operationId).toBe(operationId);
    expect(request.operation.fingerprint.equals(fingerprintOf())).toBe(true);
    expect(request.result).toEqual({
      kind: 'InvitationCancelled',
      groupId,
      invitationId,
    });
    expect(
      request.group.invitations.find(({ id }) => id.equals(invitationId))
        ?.status,
    ).toBe('Cancelled');
    expect(request.group.accessPolicyVersion).toBe(
      before.accessPolicyVersion + 1,
    );
  });

  it('Owner譲渡の後は、旧Ownerが作った招待も現在Ownerが取り消せる', async () => {
    const transferred = groupWithMemberAndPendingInvitation().transferOwnership(
      {
        actorSubject: owner,
        targetParticipantId: memberParticipant,
      },
    ).group;
    const { service } = setup({ locked: { group: transferred, version: 5 } });

    await expect(
      service.cancel(command({ actorSubject: member, expectedVersion: 5 })),
    ).resolves.toEqual({ groupId, invitationId });
  });

  it('期待版が一致しなければ、Domainの判断とClockより前にCONFLICTで拒否する', async () => {
    const { port, service, clock } = setup({
      locked: { group: groupWithPendingInvitation(), version: 3 },
    });

    await expectError(service.cancel(command()), 'CONFLICT');
    expect(port.decisions).toEqual([{ kind: 'Reject', rejection: 'CONFLICT' }]);
    expect(clock.reads).toBe(0);
    expect(port.findCalls).toBe(0);
  });

  it('非Ownerの在籍者でも、期待版が一致しなければNOT_FOUNDではなくCONFLICTにする（在籍者だけが受ける）', async () => {
    const { service } = setup({
      locked: { group: groupWithMemberAndPendingInvitation(), version: 9 },
    });

    await expectError(
      service.cancel(command({ actorSubject: member })),
      'CONFLICT',
    );
  });

  const notFoundCases: readonly [
    string,
    () => Readonly<{
      group: Group;
      actorSubject?: ActorSubject;
      invitationId?: InvitationId;
      now?: UtcInstant;
    }>,
  ][] = [
    [
      '操作者が現在Ownerでない在籍者（NOT_CURRENT_OWNER）',
      () => ({
        group: groupWithMemberAndPendingInvitation(),
        actorSubject: member,
      }),
    ],
    [
      'Owner譲渡の後の旧Owner（NOT_CURRENT_OWNER）',
      () => ({
        group: groupWithMemberAndPendingInvitation().transferOwnership({
          actorSubject: owner,
          targetParticipantId: memberParticipant,
        }).group,
      }),
    ],
    [
      'Invitationが存在しない（他GroupのID）',
      () => ({
        group: groupWithPendingInvitation(),
        invitationId: InvitationId.from('00000000-0000-4000-a000-0000000000ff'),
      }),
    ],
    [
      'Invitationが取消済み',
      () => ({
        group: groupWithPendingInvitation().cancelInvitation({
          actorSubject: owner,
          invitationId,
          cancelledAt,
        }).group,
      }),
    ],
    [
      'Invitationが受諾済み',
      () => ({
        group: groupWithPendingInvitation().acceptInvitation({
          actorSubject: recipient,
          invitationId,
          participantId: ParticipantId.from('p-recipient'),
          acceptedAt: cancelledAt,
        }).group,
      }),
    ],
    [
      'Invitationの期限ちょうど（now = expiryAt）',
      () => ({ group: groupWithPendingInvitation(), now: expiryAt }),
    ],
    [
      'GroupがActiveでない（Closing）',
      () => ({
        group: groupWithPendingInvitation().startClosing({
          actorSubject: owner,
          closeIntentId: CloseIntentId.from(
            '00000000-0000-4000-b000-000000000359',
          ),
          cutoff: cancelledAt,
        }).group,
      }),
    ],
  ];

  it.each(notFoundCases)(
    '期待版の一致後、%sならNOT_FOUNDで拒否し保存しない',
    async (_, arrange) => {
      const { group, actorSubject, invitationId: target, now } = arrange();
      const { port, service } = setup({
        locked: { group, version: 2 },
        ...(now === undefined ? {} : { now: () => now }),
      });

      await expectError(
        service.cancel(
          command({
            ...(actorSubject === undefined ? {} : { actorSubject }),
            ...(target === undefined ? {} : { invitationId: target }),
          }),
        ),
        'NOT_FOUND',
      );
      expect(port.decisions).toEqual([
        { kind: 'Reject', rejection: 'NOT_FOUND' },
      ]);
      // 確定した拒否なので、結果不明の照合はしない。
      expect(port.findCalls).toBe(0);
    },
  );

  it('期限の1ミリ秒前なら取り消せる', async () => {
    const { service } = setup({
      now: () => instant('2026-11-08T23:59:59.999Z'),
    });

    await expect(service.cancel(command())).resolves.toEqual({
      groupId,
      invitationId,
    });
  });

  /** Domainの拒否を任意に起こすための、`cancelInvitation`だけを持つGroupの代わり。 */
  const throwingGroup = (error: unknown): Group =>
    ({
      id: groupId,
      cancelInvitation: () => {
        throw error;
      },
    }) as unknown as Group;

  it.each([
    [
      'Clockが招待の作成時刻より前（INVITATION_ACTION_BEFORE_CREATED。ADRに列挙のない拒否）',
      {
        now: () => instant('2026-11-01T12:00:00.000Z'),
      },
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
      'Ownerが見つからない（OWNER_MISSING。ADRに列挙のない拒否）',
      {
        locked: {
          group: throwingGroup(
            new GroupInvariantViolation('OWNER_MISSING', 'owner missing'),
          ),
          version: 2,
        },
      },
    ],
    [
      'DomainがADRに列挙のない別の拒否をする（JOIN_ORDER_INVALID）',
      {
        locked: {
          group: throwingGroup(
            new GroupInvariantViolation('JOIN_ORDER_INVALID', 'unexpected'),
          ),
          version: 2,
        },
      },
    ],
    [
      'Domainが想定外の例外を投げる',
      {
        locked: { group: throwingGroup(new Error('boom')), version: 2 },
      },
    ],
  ] as const)(
    '%sならUNAVAILABLEで拒否し保存しない（OC-FAIL-2）',
    async (_, options) => {
      const { port, service } = setup(options);

      await expectError(service.cancel(command()), 'UNAVAILABLE');
      expect(port.decisions).toEqual([
        { kind: 'Reject', rejection: 'UNAVAILABLE' },
      ]);
      // 確定した拒否なので、結果不明の照合はしない。
      expect(port.findCalls).toBe(0);
    },
  );
});

describe('OwnerInvitationCancellationServiceのPortの結果の写像', () => {
  const scripted = (outcome: OwnerInvitationCancellationOutcome) => {
    const context = setup();
    context.port.script = () => Promise.resolve(outcome);
    return context;
  };

  it('access索引でhitしなければ、判断を呼ばずNOT_FOUNDにする（OC-PRE-3）', async () => {
    const { port, service, clock } = setup({ locked: null });

    await expectError(service.cancel(command()), 'NOT_FOUND');
    expect(port.decisions).toHaveLength(0);
    expect(clock.reads).toBe(0);
    expect(port.findCalls).toBe(0);
  });

  it('期待版が違っても、access索引でhitしなければCONFLICTではなくNOT_FOUNDにする（OC-PRE-3）', async () => {
    const { service } = setup({ locked: null });

    await expectError(
      service.cancel(command({ expectedVersion: 99 })),
      'NOT_FOUND',
    );
  });

  it('索引にない場合と、期待版の一致後のDomainの拒否は、同じcode・messageのNOT_FOUNDにする', async () => {
    const failureOf = (promise: Promise<unknown>) =>
      promise.then(
        () => {
          throw new Error('expected the cancellation to fail');
        },
        (caught: unknown) =>
          caught as OwnerInvitationCancellationApplicationError,
      );
    const missed = await failureOf(
      setup({ locked: null }).service.cancel(command()),
    );
    const rejected = await failureOf(
      setup({
        locked: { group: groupWithPendingInvitation(), version: 2 },
        now: () => expiryAt,
      }).service.cancel(command()),
    );

    expect(missed).toBeInstanceOf(OwnerInvitationCancellationApplicationError);
    expect(rejected).toBeInstanceOf(
      OwnerInvitationCancellationApplicationError,
    );
    expect(missed.code).toBe('NOT_FOUND');
    expect(rejected.code).toBe('NOT_FOUND');
    expect(missed.message).toBe(rejected.message);
  });

  it('保存済みの取消の再送は、その結果からgroupIdとinvitationIdだけを返す（OC-POST-2）', async () => {
    const { service, clock } = scripted({
      kind: 'Replayed',
      result: cancelledResult({ version: 7 }),
    });

    const result = await service.cancel(command());

    expect(result).toEqual({ groupId, invitationId });
    expect(Object.keys(result).sort()).toEqual(['groupId', 'invitationId']);
    expect(clock.reads).toBe(0);
  });

  it('再送の結果が取消でなければOPERATION_MISMATCHにする', async () => {
    const { service } = scripted({
      kind: 'Replayed',
      result: {
        kind: 'InvitationAccepted',
        groupId,
        invitationId,
        participantId: memberParticipant,
        version: 3,
      },
    });

    await expectError(service.cancel(command()), 'OPERATION_MISMATCH');
  });

  it('同じoperationIdを別の内容で使っていればOPERATION_MISMATCHにし、照合しない（OC-POST-2）', async () => {
    const { service, port } = scripted({ kind: 'OperationMismatch' });

    await expectError(service.cancel(command()), 'OPERATION_MISMATCH');
    expect(port.findCalls).toBe(0);
  });

  it.each(['CONFLICT', 'NOT_FOUND', 'UNAVAILABLE'] as const)(
    'Portが返した拒否%sをそのままApplication Errorにし、結果不明の照合をしない',
    async (rejection) => {
      const { service, port } = scripted({ kind: 'Rejected', rejection });

      await expectError(service.cancel(command()), rejection);
      expect(port.findCalls).toBe(0);
    },
  );
});

describe('OwnerInvitationCancellationServiceの障害と結果不明（OC-FAIL-1）', () => {
  const unavailable = (
    findResult: () => Promise<FindOperationResult>,
    outcome: () => Promise<OwnerInvitationCancellationOutcome> = () =>
      Promise.resolve({ kind: 'Unavailable' }),
  ) => {
    const context = setup();
    context.port.script = outcome;
    context.port.findResult = findResult;
    return context;
  };

  it('同じoperationの保存成功が見つかれば、その結果からgroupIdとinvitationIdだけを返す', async () => {
    const { service, port } = unavailable(() =>
      Promise.resolve({
        kind: 'Found',
        operation: {
          actorSubject: owner,
          operationId,
          fingerprint: fingerprintOf(),
          result: cancelledResult(),
        },
      }),
    );

    await expect(service.cancel(command())).resolves.toEqual({
      groupId,
      invitationId,
    });
    expect(port.findCalls).toBe(1);
    expect(port.calls).toHaveLength(1);
  });

  it('Portが例外で失敗した場合も、結果不明として1回だけ照合する', async () => {
    const { service, port } = unavailable(
      () => Promise.resolve({ kind: 'Missing' }),
      () => Promise.reject(new Error('pool exhausted')),
    );

    await expectError(service.cancel(command()), 'UNAVAILABLE');
    expect(port.findCalls).toBe(1);
    expect(port.calls).toHaveLength(1);
  });

  it('保存成功が見つからなければ、新規処理を再実行せずUNAVAILABLEにする', async () => {
    const { service, port } = unavailable(() =>
      Promise.resolve({ kind: 'Missing' }),
    );

    await expectError(service.cancel(command()), 'UNAVAILABLE');
    expect(port.calls).toHaveLength(1);
    expect(port.findCalls).toBe(1);
  });

  it('見つかった保存成功の内容が違えばOPERATION_MISMATCHにする', async () => {
    const { service } = unavailable(() =>
      Promise.resolve({
        kind: 'Found',
        operation: {
          actorSubject: owner,
          operationId,
          fingerprint: fingerprintOf(3),
          result: cancelledResult(),
        },
      }),
    );

    await expectError(service.cancel(command()), 'OPERATION_MISMATCH');
  });

  it('見つかった保存成功の結果が取消でなければOPERATION_MISMATCHにする', async () => {
    const { service } = unavailable(() =>
      Promise.resolve({
        kind: 'Found',
        operation: {
          actorSubject: owner,
          operationId,
          fingerprint: fingerprintOf(),
          result: {
            kind: 'InvitationAccepted',
            groupId,
            invitationId,
            participantId: memberParticipant,
            version: 3,
          },
        },
      }),
    );

    await expectError(service.cancel(command()), 'OPERATION_MISMATCH');
  });

  it('別actionの保存成功ならOPERATION_MISMATCHにする', async () => {
    const { service } = unavailable(() =>
      Promise.resolve({ kind: 'OperationMismatch' }),
    );

    await expectError(service.cancel(command()), 'OPERATION_MISMATCH');
  });

  it('照合も失敗したらUNAVAILABLEにする', async () => {
    const { service } = unavailable(() =>
      Promise.reject(new Error('read unavailable')),
    );

    await expectError(service.cancel(command()), 'UNAVAILABLE');
  });
});
