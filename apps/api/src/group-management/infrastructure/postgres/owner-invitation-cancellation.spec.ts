import { describe, expect, it, vi } from 'vitest';

import type { GroupPolicyDigestPort } from '../../application/group-policy-digest.js';
import {
  CommandFingerprint,
  OperationId,
} from '../../application/group-repository.js';
import { ActorSubject, GroupId } from '../../domain/group.js';
import { PostgresOwnerInvitationCancellation } from './owner-invitation-cancellation.js';

const GROUP_ID = GroupId.from('00000000-0000-4000-8000-000000000359');
const ACTOR = ActorSubject.from('owner-359');

/**
 * 取消Adapterの、業務接続を取る前の扱いだけを検証する。Transaction・Lock・再照合・保存・
 * rollback失敗時の接続破棄は実PGの結合Test（`test/owner-invitation-cancellation.integration.spec.ts`）
 * で検証する。
 */
const setup = (digest: GroupPolicyDigestPort['digest']) => {
  const connect = vi.fn(() => Promise.reject(new Error('not expected')));
  const onUnavailable = vi.fn();
  const decide = vi.fn();
  const digestPort = vi.fn(digest);
  const adapter = new PostgresOwnerInvitationCancellation({
    pool: { connect, query: vi.fn() } as never,
    stateWriter: { persist: vi.fn() },
    codec: { seal: vi.fn(), open: vi.fn() },
    encodeAad: () => new Uint8Array(),
    locatorKeys: { currentDigest: vi.fn(), candidateDigests: vi.fn() },
    accessIndexDigests: { digest: digestPort },
    onUnavailable,
  });
  const cancel = () =>
    adapter.cancelAsOwner({
      actorSubject: ACTOR,
      operationId: OperationId.from('operation-359'),
      fingerprint: CommandFingerprint.from('fingerprint-359'),
      groupId: GROUP_ID,
      decide,
    });
  return { cancel, connect, onUnavailable, decide, digestPort };
};

describe('PostgresOwnerInvitationCancellationの事前認可の準備', () => {
  it('Group単位の用途鍵で、操作者のaccess索引digestを接続の前に1回だけ求める', async () => {
    const { cancel, connect, digestPort } = setup(() =>
      Promise.reject(new Error('stop before connecting')),
    );

    await cancel();

    expect(digestPort).toHaveBeenCalledTimes(1);
    const input = digestPort.mock.calls[0]?.[0];
    expect(input?.purpose).toBe('group-actor-access-index/v1');
    expect(input?.groupId).toBe(GROUP_ID.value);
    expect(connect).not.toHaveBeenCalled();
  });

  it('鍵Portの失敗では業務接続を取らず、判断を呼ばずにUnavailableにして障害を通知する', async () => {
    const { cancel, connect, onUnavailable, decide } = setup(() =>
      Promise.reject(new Error('kms down')),
    );

    await expect(cancel()).resolves.toEqual({ kind: 'Unavailable' });
    expect(connect).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['空のdigest', { digest: new Uint8Array(), digestKeyVersion: 'access-v1' }],
    ['Uint8Arrayでないdigest', { digest: [1], digestKeyVersion: 'access-v1' }],
    [
      '不正な文字の鍵版',
      { digest: new Uint8Array([1]), digestKeyVersion: 'v 1' },
    ],
    ['空の鍵版', { digest: new Uint8Array([1]), digestKeyVersion: '' }],
    [
      '256文字の鍵版',
      { digest: new Uint8Array([1]), digestKeyVersion: 'v'.repeat(256) },
    ],
  ])(
    '鍵Portが%sを返したら索引missと扱わず、接続せずにUnavailableにする',
    async (_, digest) => {
      const { cancel, connect, onUnavailable } = setup(() =>
        Promise.resolve(digest as never),
      );

      await expect(cancel()).resolves.toEqual({ kind: 'Unavailable' });
      expect(connect).not.toHaveBeenCalled();
      expect(onUnavailable).toHaveBeenCalledTimes(1);
    },
  );
});
