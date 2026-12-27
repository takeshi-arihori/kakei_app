import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { ActorSubject } from '../../domain/group.js';
import { PostgresMyPendingInvitationListReader } from './my-pending-invitation-list-reader.js';

const candidate = {
  digest: new Uint8Array([1]) as never,
  digestKeyVersion: 'recipient-v1',
};

/** SQLの応答を差し替えられるFake接続。接続の扱い（Rollback・破棄）と入力検証だけを検証する。 */
const setup = (
  respond: (sql: string, values: readonly unknown[]) => Promise<unknown>,
  candidateDigests: () => Promise<readonly (typeof candidate)[]> = () =>
    Promise.resolve([candidate]),
) => {
  const statements: string[] = [];
  const release = vi.fn<(destroy?: boolean) => void>();
  const connect = vi.fn(() => Promise.resolve(client));
  const client = {
    query: (sql: string, values: readonly unknown[] = []) => {
      statements.push(sql.trim().split(/\s+/)[0] ?? '');
      return respond(sql, values);
    },
    release,
    on: vi.fn(),
    off: vi.fn(),
  } as unknown as PoolClient;
  const onUnavailable = vi.fn();
  const reader = new PostgresMyPendingInvitationListReader({
    pool: { connect },
    codec: { open: () => Promise.reject(new Error('not used')) },
    encodeAad: () => new Uint8Array(),
    recipientIndexKeys: { candidateDigests },
    onUnavailable,
  });
  return { reader, statements, release, connect, onUnavailable };
};

const read = (reader: PostgresMyPendingInvitationListReader, limit = 50) =>
  reader.readCandidates({
    recipientSubject: ActorSubject.from('me'),
    limit,
  });

const empty = () => Promise.resolve({ rows: [] });

describe('PostgresMyPendingInvitationListReaderの入力検証', () => {
  it.each([0, 51, 1.5, Number.NaN])(
    'Use Caseの候補上限の範囲外の件数%sでは接続せずUnavailableにする',
    async (limit) => {
      const { reader, connect, onUnavailable } = setup(empty);

      await expect(read(reader, limit)).resolves.toEqual({
        kind: 'Unavailable',
      });
      expect(connect).not.toHaveBeenCalled();
      expect(onUnavailable).toHaveBeenCalledTimes(1);
    },
  );

  it('鍵Portの失敗では業務接続を取らずUnavailableにする', async () => {
    const { reader, connect } = setup(empty, () =>
      Promise.reject(new Error('kms down')),
    );

    await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
    expect(connect).not.toHaveBeenCalled();
  });

  it('鍵Portが候補を返さない場合は全候補missと扱わずUnavailableにする', async () => {
    const { reader, connect } = setup(empty, () => Promise.resolve([]));

    await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
    expect(connect).not.toHaveBeenCalled();
  });

  it('宛先索引を引き、続きの有無の判定に上限＋1件を求める', async () => {
    const queries: { sql: string; values: readonly unknown[] }[] = [];
    const { reader } = setup((sql, values) => {
      queries.push({ sql, values });
      return empty();
    });

    await read(reader, 50);

    const hit = queries.find(({ sql }) => sql.trim().startsWith('SELECT'));
    expect(hit?.sql).toContain('FROM group_invitation_recipient_index i');
    expect(hit?.sql).not.toContain('group_actor_membership_index');
    expect(hit?.values[0]).toBe(51);
  });
});

describe('PostgresMyPendingInvitationListReaderの接続管理', () => {
  it('索引missではcommitして接続をPoolへ戻す', async () => {
    const { reader, statements, release } = setup(empty);

    await expect(read(reader)).resolves.toEqual({
      kind: 'Read',
      groups: [],
      moreCandidates: false,
    });
    expect(statements).toEqual(['BEGIN', 'SELECT', 'COMMIT']);
    expect(release).toHaveBeenCalledWith(false);
  });

  it('索引のhitに同じGroupが重複したら一部を返さずrollbackする', async () => {
    const groupId = '00000000-0000-4000-8000-000000000352';
    const { reader, statements } = setup((sql) =>
      sql.trim().startsWith('SELECT')
        ? Promise.resolve({
            rows: [{ group_id: groupId }, { group_id: groupId }],
          })
        : empty(),
    );

    await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
    expect(statements).toEqual(['BEGIN', 'SELECT', 'ROLLBACK']);
  });

  it('SQL障害ではrollbackしてから接続をPoolへ戻す', async () => {
    const { reader, statements, release, onUnavailable } = setup((sql) =>
      sql.trim().startsWith('SELECT')
        ? Promise.reject(new Error('lock timeout'))
        : empty(),
    );

    await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
    expect(statements).toEqual(['BEGIN', 'SELECT', 'ROLLBACK']);
    expect(release).toHaveBeenCalledWith(false);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it('rollbackにも失敗した接続はPoolへ戻さず破棄する', async () => {
    const { reader, release } = setup((sql) =>
      sql === 'BEGIN' ? empty() : Promise.reject(new Error('connection lost')),
    );

    await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
    expect(release).toHaveBeenCalledWith(true);
  });

  it('commitに失敗した場合も一部を返さずrollbackする', async () => {
    const { reader, statements } = setup((sql) =>
      sql === 'COMMIT'
        ? Promise.reject(new Error('serialization failure'))
        : empty(),
    );

    await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
    expect(statements).toEqual(['BEGIN', 'SELECT', 'COMMIT', 'ROLLBACK']);
  });

  it('障害通知の失敗で汎用の読取失敗を置き換えない', async () => {
    const reader = new PostgresMyPendingInvitationListReader({
      pool: { connect: () => Promise.reject(new Error('pool exhausted')) },
      codec: { open: () => Promise.reject(new Error('not used')) },
      encodeAad: () => new Uint8Array(),
      recipientIndexKeys: {
        candidateDigests: () => Promise.resolve([candidate]),
      },
      onUnavailable: () => {
        throw new Error('metrics down');
      },
    });

    await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
  });
});
