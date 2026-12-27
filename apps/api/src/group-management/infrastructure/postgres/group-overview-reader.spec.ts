import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import type { GroupPolicyDigestPort } from '../../application/group-policy-digest.js';
import { ActorSubject, GroupId } from '../../domain/group.js';
import { PostgresGroupOverviewReader } from './group-overview-reader.js';

const GROUP_ID = GroupId.from('00000000-0000-4000-8000-000000000001');
const ACTOR = ActorSubject.from('actor-me');
const DIGEST = Object.freeze({
  digest: new Uint8Array([1, 2, 3]) as never,
  digestKeyVersion: 'access-v1',
});

type Respond = (sql: string, values: readonly unknown[]) => Promise<unknown>;

/** SQLの応答を差し替えられるFake接続。接続の扱い（Rollback・破棄）と照会の順序だけを検証する。 */
const setup = (
  respond: Respond,
  digest: GroupPolicyDigestPort['digest'] = () => Promise.resolve(DIGEST),
) => {
  const queries: { sql: string; values: readonly unknown[] }[] = [];
  const release = vi.fn<(destroy?: boolean) => void>();
  const connect = vi.fn(() => Promise.resolve(client));
  const client = {
    query: (sql: string, values: readonly unknown[] = []) => {
      queries.push({ sql: sql.trim().replace(/\s+/g, ' '), values });
      return respond(sql, values);
    },
    release,
    on: vi.fn(),
    off: vi.fn(),
  } as unknown as PoolClient;
  const open = vi.fn(() => Promise.reject(new Error('not used')));
  const onUnavailable = vi.fn();
  const digestPort = vi.fn(digest);
  const reader = new PostgresGroupOverviewReader({
    pool: { connect },
    codec: { open },
    encodeAad: () => new Uint8Array(),
    accessIndexDigests: { digest: digestPort },
    onUnavailable,
  });
  const statements = () => queries.map(({ sql }) => sql.split(' ')[0]);
  return {
    reader,
    queries,
    statements,
    release,
    connect,
    open,
    onUnavailable,
    digestPort,
  };
};

const read = (reader: PostgresGroupOverviewReader) =>
  reader.readForViewer({ groupId: GROUP_ID, actorSubject: ACTOR });

const rows = (...items: readonly unknown[]) =>
  Promise.resolve({ rows: items, rowCount: items.length });
const isIndexQuery = (sql: string) => sql.includes('group_actor_access_index');
const isLockQuery = (sql: string) => sql.includes('FOR SHARE');

/** 索引hit → Lock → 再照合の応答を順に返す。`recheck`で再照合の結果を変える。 */
const indexedThenLocked = (
  options: Readonly<{ lockRows?: unknown[]; recheck?: unknown[] }>,
): Respond =>
  (() => {
    let indexQueries = 0;
    return (sql: string) => {
      if (isIndexQuery(sql)) {
        indexQueries += 1;
        return indexQueries === 1 ? rows({}) : rows(...(options.recheck ?? []));
      }
      if (isLockQuery(sql)) {
        return rows(...(options.lockRows ?? []));
      }
      return rows();
    };
  })();

describe('PostgresGroupOverviewReaderの索引digest', () => {
  it('Group単位の用途鍵で、閲覧者のaccess索引digestを1回だけ求める', async () => {
    const { reader, digestPort } = setup(() => rows());

    await read(reader);

    expect(digestPort).toHaveBeenCalledTimes(1);
    const input = digestPort.mock.calls[0]?.[0];
    expect(input?.purpose).toBe('group-actor-access-index/v1');
    expect(input?.groupId).toBe(GROUP_ID.value);
  });

  it('鍵Portの失敗では業務接続を取らずUnavailableにする', async () => {
    const { reader, connect, onUnavailable } = setup(
      () => rows(),
      () => Promise.reject(new Error('kms down')),
    );

    await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
    expect(connect).not.toHaveBeenCalled();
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
  ])(
    '鍵Portが%sを返したら索引missと扱わず、接続せずにUnavailableにする',
    async (_, digest) => {
      const { reader, connect } = setup(
        () => rows(),
        () => Promise.resolve(digest as never),
      );

      await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
      expect(connect).not.toHaveBeenCalled();
    },
  );

  it('型を迂回した入力では鍵Portも接続も呼ばずUnavailableにする', async () => {
    const { reader, connect, digestPort } = setup(() => rows());

    await expect(
      reader.readForViewer({
        groupId: { value: GROUP_ID.value } as GroupId,
        actorSubject: ACTOR,
      }),
    ).resolves.toEqual({ kind: 'Unavailable' });
    expect(digestPort).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('PostgresGroupOverviewReaderの判定順', () => {
  it('索引missではLockも復号もせずcommitしてNotIndexedを返す', async () => {
    const { reader, queries, statements, release, open, onUnavailable } = setup(
      () => rows(),
    );

    await expect(read(reader)).resolves.toEqual({ kind: 'NotIndexed' });
    expect(statements()).toEqual(['BEGIN', 'SELECT', 'COMMIT']);
    expect(queries[1]?.sql).toContain('FROM group_actor_access_index');
    expect(queries[1]?.values).toEqual([
      GROUP_ID.value,
      Buffer.from([1, 2, 3]),
      'access-v1',
    ]);
    expect(queries.some(({ sql }) => isLockQuery(sql))).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith(false);
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it('索引hitの後にGroup行をFOR SHAREで固定し、同じ条件で索引を再照合する', async () => {
    const { reader, queries, open } = setup(
      indexedThenLocked({
        lockRows: [{ aggregate_version: '3', access_policy_version: '2' }],
        recheck: [],
      }),
    );

    await read(reader);

    expect(queries.map(({ sql }) => sql.split(' ')[0])).toEqual([
      'BEGIN',
      'SELECT',
      'SELECT',
      'SELECT',
      'COMMIT',
    ]);
    expect(isIndexQuery(queries[1]?.sql ?? '')).toBe(true);
    expect(queries[2]?.sql).toContain('FROM group_aggregate_record');
    expect(queries[2]?.sql).toContain('FOR SHARE');
    expect(queries[2]?.values).toEqual([GROUP_ID.value]);
    expect(queries[3]?.sql).toBe(queries[1]?.sql);
    expect(queries[3]?.values).toEqual(queries[1]?.values);
    expect(open).not.toHaveBeenCalled();
  });

  it('Lock後に索引行が消えていれば、復号せずcommitしてNotIndexedを返す', async () => {
    const { reader, statements, open, onUnavailable } = setup(
      indexedThenLocked({
        lockRows: [{ aggregate_version: '3', access_policy_version: '2' }],
        recheck: [],
      }),
    );

    await expect(read(reader)).resolves.toEqual({ kind: 'NotIndexed' });
    expect(statements().at(-1)).toBe('COMMIT');
    expect(open).not.toHaveBeenCalled();
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it('Lock待ちの間にGroup行が消えていれば、索引を再照合も復号もせずNotIndexedを返す', async () => {
    const { reader, statements, open } = setup(
      indexedThenLocked({ lockRows: [] }),
    );

    await expect(read(reader)).resolves.toEqual({ kind: 'NotIndexed' });
    expect(statements()).toEqual(['BEGIN', 'SELECT', 'SELECT', 'COMMIT']);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    ['0', '1'],
    ['1', '01'],
    ['9007199254740993', '1'],
    ['1', 'x'],
  ])(
    'Lockした版%s・Policy版%sが保存の形でなければ、復号せずrollbackしてUnavailableにする',
    async (aggregateVersion, accessPolicyVersion) => {
      const { reader, statements, open } = setup(
        indexedThenLocked({
          lockRows: [
            {
              aggregate_version: aggregateVersion,
              access_policy_version: accessPolicyVersion,
            },
          ],
          recheck: [{}],
        }),
      );

      await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
      expect(statements().at(-1)).toBe('ROLLBACK');
      expect(open).not.toHaveBeenCalled();
    },
  );
});

describe('PostgresGroupOverviewReaderの接続管理', () => {
  it('SQL障害ではrollbackしてから接続をPoolへ戻す', async () => {
    const { reader, statements, release, onUnavailable } = setup((sql) =>
      isIndexQuery(sql) ? Promise.reject(new Error('sql')) : rows(),
    );

    await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
    expect(statements()).toEqual(['BEGIN', 'SELECT', 'ROLLBACK']);
    expect(release).toHaveBeenCalledWith(false);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it('rollbackにも失敗した接続はPoolへ戻さず破棄する', async () => {
    const { reader, release } = setup((sql) =>
      isIndexQuery(sql) || sql === 'ROLLBACK'
        ? Promise.reject(new Error('lost'))
        : rows(),
    );

    await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
    expect(release).toHaveBeenCalledWith(true);
  });

  it('commitに失敗した場合もNotIndexedを返さずrollbackしてUnavailableにする', async () => {
    const { reader, statements } = setup((sql) =>
      sql === 'COMMIT' ? Promise.reject(new Error('commit')) : rows(),
    );

    await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
    expect(statements().at(-1)).toBe('ROLLBACK');
  });

  it('索引の照会が2行を返したら一部を返さずrollbackする', async () => {
    const { reader, statements } = setup((sql) =>
      isIndexQuery(sql) ? rows({}, {}) : rows(),
    );

    await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
    expect(statements().at(-1)).toBe('ROLLBACK');
  });

  it('障害通知の失敗で汎用の読取失敗を置き換えない', async () => {
    const { reader, onUnavailable } = setup(() =>
      Promise.reject(new Error('sql')),
    );
    onUnavailable.mockImplementation(() => {
      throw new Error('sink');
    });

    await expect(read(reader)).resolves.toEqual({ kind: 'Unavailable' });
  });

  it('結果を変更できないようにする', async () => {
    const { reader } = setup(() => rows());

    expect(Object.isFrozen(await read(reader))).toBe(true);
  });
});
