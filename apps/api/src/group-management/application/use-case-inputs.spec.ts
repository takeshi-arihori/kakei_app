import { describe, expect, it } from 'vitest';

import { RecipientCodeSecret } from '../../shared/application/authentication/recipient-code-input.js';
import { SessionCredential } from '../../shared/application/authentication/session-credential.js';
import { ActorSubject, GroupId, InvitationId } from '../domain/group.js';
import { GroupInvariantViolation } from '../domain/group-invariant-violation.js';
import { OperationId } from './group-repository.js';
import {
  acceptRecipientInvitationCommandFrom,
  cancelOwnerInvitationCommandFrom,
  createGroupCommandFrom,
  createInvitationFromRecipientCodeCommandFrom,
  getGroupOverviewQueryFrom,
  listMyGroupsQueryFrom,
  listMyPendingInvitationsQueryFrom,
  recipientCodeEntryFrom,
} from './use-case-inputs.js';

const groupId = '3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const invitationId = '9c8b7a6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';
const operationId = '7d3f6c2a-1b4e-4f8a-9c0d-2e5f6a7b8c9d';
const code = Buffer.alloc(32, 7).toString('base64url');

describe('Use Case入力の組立（#312）', () => {
  it('createGroupのCommandを信頼済みActorとoperationIdのVOで組み立てる', () => {
    const command = createGroupCommandFrom({
      actorSubject: 'actor-1',
      operationId: '00000000-0000-4000-8000-000000000001',
    });

    expect(command.actorSubject.equals(ActorSubject.from('actor-1'))).toBe(
      true,
    );
    expect(
      command.operationId.equals(
        OperationId.from('00000000-0000-4000-8000-000000000001'),
      ),
    ).toBe(true);
    expect(Object.keys(command).sort()).toEqual([
      'actorSubject',
      'operationId',
    ]);
    expect(Object.isFrozen(command)).toBe(true);
  });

  it('listMyGroupsのQueryをActorだけで組み立てる', () => {
    const query = listMyGroupsQueryFrom({ actorSubject: 'actor-1' });

    expect(query.actorSubject.equals(ActorSubject.from('actor-1'))).toBe(true);
    expect(Object.keys(query)).toEqual(['actorSubject']);
    expect(Object.isFrozen(query)).toBe(true);
  });

  it('空のActorはDomainの不変条件で拒否する', () => {
    expect(() =>
      createGroupCommandFrom({
        actorSubject: ' ',
        operationId: '00000000-0000-4000-8000-000000000001',
      }),
    ).toThrow(GroupInvariantViolation);
    expect(() => listMyGroupsQueryFrom({ actorSubject: '' })).toThrow(
      GroupInvariantViolation,
    );
  });
});

describe('招待の公開経路の入力の組立（#337）', () => {
  const entryInput = {
    code,
    groupId,
    expectedVersion: 3,
    operationId,
  };

  it('コード入力のClient入力を、専用leaseより前に秘密値とVOへ固定する', () => {
    const entry = recipientCodeEntryFrom(entryInput);

    expect(entry).not.toBeNull();
    expect(Object.keys(entry ?? {}).sort()).toEqual([
      'code',
      'expectedVersion',
      'groupId',
      'operationId',
    ]);
    expect(Object.isFrozen(entry)).toBe(true);
    expect(entry?.code).toBeInstanceOf(RecipientCodeSecret);
    expect(Buffer.from(entry!.code.copyBytes()).toString('base64url')).toBe(
      code,
    );
    expect(entry?.groupId.equals(GroupId.from(groupId))).toBe(true);
    expect(entry?.operationId.equals(OperationId.from(operationId))).toBe(true);
    expect(entry?.expectedVersion).toBe(3);
    // 原値を文字列化やJSONで外へ出さない。
    expect(JSON.stringify(entry)).not.toContain(code);
  });

  it.each([
    ['42文字', code.slice(0, 42)],
    ['44文字', `${code}A`],
    ['前後空白', ` ${code.slice(1)}`],
    ['padding', `${code.slice(0, 42)}=`],
    ['再Encodeと一致しない末尾', `${code.slice(0, 42)}B`],
    ['base64の記号', `${code.slice(0, 42)}+`],
    ['空', ''],
  ])(
    'コードが%sなら、Presentationへ形式を複製せずnullを返す（INVALID_INPUT）',
    (_label, value) => {
      expect(recipientCodeEntryFrom({ ...entryInput, code: value })).toBeNull();
    },
  );

  it('コード入力のCommandを、固定した入力とcredential handleだけで組み立てる', () => {
    const entry = recipientCodeEntryFrom(entryInput)!;
    const credential = SessionCredential.parse(
      Buffer.alloc(32, 9).toString('base64url'),
      Buffer.alloc(32, 5).toString('base64url'),
    )!;

    const command = createInvitationFromRecipientCodeCommandFrom(
      entry,
      credential,
    );

    expect(Object.keys(command).sort()).toEqual([
      'code',
      'credential',
      'expectedVersion',
      'groupId',
      'operationId',
    ]);
    expect(Object.getPrototypeOf(command)).toBe(Object.prototype);
    expect(Object.isFrozen(command)).toBe(true);
    expect(command.credential).toBe(credential);
    expect(command.code).toBe(entry.code);
    expect(command.groupId).toBe(entry.groupId);
    expect(command.operationId).toBe(entry.operationId);
    expect(command.expectedVersion).toBe(3);
  });

  it('本人Pending一覧のQueryをActorだけで組み立てる', () => {
    const query = listMyPendingInvitationsQueryFrom({
      actorSubject: 'actor-1',
    });

    expect(query.actorSubject.equals(ActorSubject.from('actor-1'))).toBe(true);
    expect(Object.keys(query)).toEqual(['actorSubject']);
    expect(Object.isFrozen(query)).toBe(true);
  });

  it('受諾のCommandを信頼済みActorと入力のVOで組み立てる', () => {
    const command = acceptRecipientInvitationCommandFrom({
      actorSubject: 'actor-1',
      operationId,
      groupId,
      invitationId,
      expectedVersion: 4,
    });

    expect(Object.keys(command).sort()).toEqual([
      'actorSubject',
      'expectedVersion',
      'groupId',
      'invitationId',
      'operationId',
    ]);
    expect(Object.isFrozen(command)).toBe(true);
    expect(command.actorSubject.equals(ActorSubject.from('actor-1'))).toBe(
      true,
    );
    expect(command.operationId.equals(OperationId.from(operationId))).toBe(
      true,
    );
    expect(command.groupId.equals(GroupId.from(groupId))).toBe(true);
    expect(command.invitationId.equals(InvitationId.from(invitationId))).toBe(
      true,
    );
    expect(command.expectedVersion).toBe(4);
  });

  it('空のActorはDomainの不変条件で拒否する', () => {
    expect(() =>
      listMyPendingInvitationsQueryFrom({ actorSubject: ' ' }),
    ).toThrow(GroupInvariantViolation);
    expect(() =>
      acceptRecipientInvitationCommandFrom({
        actorSubject: '',
        operationId,
        groupId,
        invitationId,
        expectedVersion: 1,
      }),
    ).toThrow(GroupInvariantViolation);
  });
});

describe('Group概要と招待取消の入力の組立（#360）', () => {
  it('概要のQueryを信頼済みActorとgroupIdのVOだけで組み立てる', () => {
    const query = getGroupOverviewQueryFrom({
      actorSubject: 'actor-1',
      groupId,
    });

    expect(query).toEqual({
      actorSubject: ActorSubject.from('actor-1'),
      groupId: GroupId.from(groupId),
    });
    expect(Object.isFrozen(query)).toBe(true);
  });

  it('取消のCommandを信頼済みActorと入力のVOだけで組み立てる', () => {
    const command = cancelOwnerInvitationCommandFrom({
      actorSubject: 'actor-1',
      operationId,
      groupId,
      invitationId,
      expectedVersion: 4,
    });

    expect(command).toEqual({
      actorSubject: ActorSubject.from('actor-1'),
      operationId: OperationId.from(operationId),
      groupId: GroupId.from(groupId),
      invitationId: InvitationId.from(invitationId),
      expectedVersion: 4,
    });
    expect(Object.isFrozen(command)).toBe(true);
  });

  it('空のActorはDomainの不変条件で拒否する', () => {
    expect(() =>
      getGroupOverviewQueryFrom({ actorSubject: ' ', groupId }),
    ).toThrow(GroupInvariantViolation);
    expect(() =>
      cancelOwnerInvitationCommandFrom({
        actorSubject: '',
        operationId,
        groupId,
        invitationId,
        expectedVersion: 1,
      }),
    ).toThrow(GroupInvariantViolation);
  });
});
