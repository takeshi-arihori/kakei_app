import { describe, expect, it, vi } from 'vitest';

import {
  ContextIndexReadFailure,
  contextIndexPredicate,
  readLockedIndexedGroups,
  type ContextIndexTable,
} from './context-index-candidate-read.js';

const digest = (byte: number) => new Uint8Array([byte]);

describe('contextIndexPredicate', () => {
  it('鍵版ごとの候補を、別名iを参照し$2から始まるOR条件とbind値へ写す', () => {
    const predicate = contextIndexPredicate([
      { digest: digest(1), digestKeyVersion: 'v2' },
      { digest: digest(2), digestKeyVersion: 'v1' },
    ]);

    expect(predicate.sql).toBe(
      '((i.actor_digest = $2 AND i.digest_key_version = $3) OR (i.actor_digest = $4 AND i.digest_key_version = $5))',
    );
    expect(predicate.values).toEqual([
      Buffer.from([1]),
      'v2',
      Buffer.from([2]),
      'v1',
    ]);
    expect(Object.isFrozen(predicate)).toBe(true);
    expect(Object.isFrozen(predicate.values)).toBe(true);
  });

  it('255文字の鍵版は受け付ける', () => {
    expect(() =>
      contextIndexPredicate([
        { digest: digest(1), digestKeyVersion: 'v'.repeat(255) },
      ]),
    ).not.toThrow();
  });

  it.each([
    ['候補0件', []],
    ['空のdigest', [{ digest: new Uint8Array(), digestKeyVersion: 'v1' }]],
    [
      'Uint8Arrayでないdigest',
      [{ digest: [1] as unknown as Uint8Array, digestKeyVersion: 'v1' }],
    ],
    [
      '空白を含む鍵版',
      [{ digest: digest(1), digestKeyVersion: 'bad version' }],
    ],
    [
      '256文字の鍵版',
      [{ digest: digest(1), digestKeyVersion: 'v'.repeat(256) }],
    ],
    [
      '重複した鍵版',
      [
        { digest: digest(1), digestKeyVersion: 'v1' },
        { digest: digest(2), digestKeyVersion: 'v1' },
      ],
    ],
  ])('%sは照会条件を作らずに失敗する', (_, candidates) => {
    expect(() => contextIndexPredicate(candidates)).toThrow(
      ContextIndexReadFailure,
    );
  });
});

describe('readLockedIndexedGroups', () => {
  const predicate = contextIndexPredicate([
    { digest: digest(1), digestKeyVersion: 'v1' },
  ]);
  const groupA = '00000000-0000-4000-8000-00000000352a';
  const groupB = '00000000-0000-4000-8000-00000000352b';

  /** Lockと再確認の応答を差し替えられるFake接続。発行したSQLの種類とGroupIdを記録する。 */
  const setup = (rows: { locked: number; indexed: number }) => {
    const calls: { kind: 'lock' | 'recheck' | 'other'; groupId: unknown }[] =
      [];
    const query = vi.fn((sql: string, values: readonly unknown[] = []) => {
      const kind = sql.includes('FOR SHARE')
        ? 'lock'
        : sql.includes('SELECT 1')
          ? 'recheck'
          : 'other';
      calls.push({ kind, groupId: values[0] });
      const count = kind === 'lock' ? rows.locked : rows.indexed;
      return Promise.resolve({
        rows: Array.from({ length: count }, () => ({
          aggregate_version: '1',
          access_policy_version: '1',
        })),
      });
    });
    const open = vi.fn(() => Promise.reject(new Error('must not decrypt')));
    const read = (table: ContextIndexTable, groupIds: string[]) =>
      readLockedIndexedGroups({
        client: { query } as never,
        table,
        groupIds,
        predicate,
        codec: { open },
        encodeAad: () => new Uint8Array(),
      });
    return { calls, query, open, read };
  };

  it('固定値以外の表名は照会せずに失敗する', async () => {
    const { query, read } = setup({ locked: 1, indexed: 1 });

    await expect(
      read('group_aggregate_record' as ContextIndexTable, [groupA]),
    ).rejects.toThrow(ContextIndexReadFailure);
    expect(query).not.toHaveBeenCalled();
  });

  it('GroupId昇順にLockし、Lock待ちの間に削除されたGroupは再確認も復号もせずに除く', async () => {
    const { calls, open, read } = setup({ locked: 0, indexed: 1 });

    await expect(
      read('group_invitation_recipient_index', [groupB, groupA]),
    ).resolves.toEqual([]);
    expect(calls).toEqual([
      { kind: 'lock', groupId: groupA },
      { kind: 'lock', groupId: groupB },
    ]);
    expect(open).not.toHaveBeenCalled();
  });

  it('Lock後に自分の索引行が消えていたGroupは復号せずに除く', async () => {
    const { calls, open, read } = setup({ locked: 1, indexed: 0 });

    await expect(
      read('group_invitation_recipient_index', [groupA]),
    ).resolves.toEqual([]);
    expect(calls.map(({ kind }) => kind)).toEqual(['lock', 'recheck']);
    expect(open).not.toHaveBeenCalled();
  });

  it('Lockした行が1行でなければ失敗する', async () => {
    const { read } = setup({ locked: 2, indexed: 1 });

    await expect(
      read('group_actor_membership_index', [groupA]),
    ).rejects.toThrow(ContextIndexReadFailure);
  });
});
