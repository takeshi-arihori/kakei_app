import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { Client, Pool } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import type { InvitationRateOperation } from '../src/shared/application/authentication/invitation-rate-ports.js';
import {
  MigrationChecksumMismatch,
  applySqlMigrations,
  type SqlMigration,
} from '../src/group-management/infrastructure/postgres/sql-migration.js';
import type { AuthenticationConnectionPool } from '../src/shared/infrastructure/authentication/postgres/authentication-transactions.js';
import { createPostgresInvitationRate } from '../src/shared/infrastructure/authentication/postgres/postgres-invitation-rate.js';

const url =
  process.env.TEST_DATABASE_URL ??
  'postgresql://kakei:kakei_local_password@localhost:5432/kakei_test';
const timeSql =
  'SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS now_ms';
const migration = async (
  version: 7 | 14,
  suffix: '' | '.down' = '',
): Promise<SqlMigration> => {
  const file =
    version === 7 ? '0007_authentication_http_rate' : '0014_invitation_rate';
  return {
    version,
    name: version === 7 ? 'authentication-http-rate' : 'invitation-rate',
    sql: await readFile(
      resolve(
        import.meta.dirname,
        `../migrations/authentication/${file}${suffix}.sql`,
      ),
      'utf8',
    ),
  };
};
const actor = (n: number) =>
  `10000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
/** ADR §7の数値（Actor別／分、全体／分）。 */
const limits: Readonly<
  Record<InvitationRateOperation, readonly [number, number]>
> = {
  'recipient-code-issue': [3, 60],
  'recipient-code-inspect': [30, 600],
  'recipient-code-revoke': [10, 120],
  'recipient-code-use': [10, 120],
  'pending-invitation-list': [30, 600],
  'invitation-accept': [10, 120],
};
const operations = Object.keys(limits) as InvitationRateOperation[];
const transactionLimits = {
  lockTimeoutMs: 300,
  statementTimeoutMs: 2000,
  transactionTimeoutMs: 5000,
};

describe('招待Rateの実PostgreSQL17境界（#332）', () => {
  const observer = new Client({ connectionString: url });
  const pool = new Pool({ connectionString: url, max: 4 });

  beforeAll(async () => {
    await observer.connect();
    const info = (
      await observer.query<{ name: string; version: string }>(
        "SELECT current_database() AS name,current_setting('server_version_num') AS version",
      )
    ).rows[0];
    if (
      !info.name.endsWith('_test') ||
      Number(info.version) < 170000 ||
      Number(info.version) >= 180000
    )
      throw new Error('PG17末尾_test専用DBが必要');
    // 認証Schemaを使う他Suiteと同じ鍵で直列化する。
    await observer.query('SELECT pg_advisory_lock(1801546597,1635087464)');
    if (
      (
        await observer.query<{ present: boolean }>(
          "SELECT to_regnamespace('authentication_http') IS NOT NULL AS present",
        )
      ).rows[0].present
    )
      throw new Error('既存Rate Schemaを変更しない');
  });
  afterAll(async () => {
    await pool.end();
    await observer.end();
  });

  describe('Migration 0014', () => {
    let ledger = '';
    let owned = false;
    beforeEach(async () => {
      ledger = `test_issue332_${randomUUID().replaceAll('-', '')}`;
      await observer.query(`CREATE SCHEMA ${ledger}`);
      await observer.query(`SET search_path TO ${ledger}`);
      owned = true;
    });
    afterEach(async () => {
      await observer.query('SET search_path TO public');
      if (owned) {
        await observer.query(
          'DROP SCHEMA IF EXISTS authentication_http CASCADE',
        );
        await observer.query(`DROP SCHEMA IF EXISTS ${ledger} CASCADE`);
      }
      owned = false;
    });
    const tables = async () =>
      (
        await observer.query<{ table_name: string }>(
          "SELECT table_name FROM information_schema.tables WHERE table_schema='authentication_http' ORDER BY table_name",
        )
      ).rows.map((row) => row.table_name);
    const ledgerRows = async () =>
      (
        await observer.query<{ version: string }>(
          `SELECT m.version::text AS version FROM ${ledger}.app_schema_migrations m ORDER BY m.version`,
        )
      ).rows.map((row) => row.version);

    it('0007の表・行・Checksumを保つ追加Migrationで、再実行をskipし、Checksum不一致とDownを拒否する', async () => {
      const previous = await migration(7);
      await applySqlMigrations(observer, [previous]);
      await observer.query(
        "INSERT INTO authentication_http.rate_policy VALUES (1,1,'synthetic-218','v1',$1)",
        [Buffer.alloc(32, 7)],
      );
      await observer.query(
        "INSERT INTO authentication_http.rate_window VALUES ('attempt','peer',$1,60000,5,120000)",
        [Buffer.alloc(32, 8)],
      );
      const snapshot = async () => ({
        policy: (
          await observer.query('SELECT * FROM authentication_http.rate_policy')
        ).rows,
        window: (
          await observer.query('SELECT * FROM authentication_http.rate_window')
        ).rows,
        ledger: (
          await observer.query(
            `SELECT * FROM ${ledger}.app_schema_migrations WHERE version=7`,
          )
        ).rows,
        checks: (
          await observer.query(
            "SELECT conname,pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid IN ('authentication_http.rate_policy'::regclass,'authentication_http.rate_window'::regclass) ORDER BY conname",
          )
        ).rows,
      });
      const before = await snapshot();
      const added = await migration(14);
      expect(await applySqlMigrations(observer, [previous, added])).toEqual({
        appliedVersions: [14],
        skippedVersions: [7],
      });
      expect(await snapshot()).toEqual(before);
      expect(await tables()).toEqual([
        'invitation_rate_policy',
        'invitation_rate_window',
        'rate_policy',
        'rate_window',
      ]);
      expect(
        (
          await observer.query(
            'SELECT count(*)::int AS n FROM authentication_http.invitation_rate_window',
          )
        ).rows,
      ).toEqual([{ n: 0 }]);
      expect(await applySqlMigrations(observer, [previous, added])).toEqual({
        appliedVersions: [],
        skippedVersions: [7, 14],
      });
      await expect(
        applySqlMigrations(observer, [
          { ...added, sql: added.sql + '\nSELECT 1;' },
        ]),
      ).rejects.toBeInstanceOf(MigrationChecksumMismatch);
      await expect(
        observer.query((await migration(14, '.down')).sql),
      ).rejects.toThrow('forward-only');
      expect(await tables()).toHaveLength(4);
      expect(await ledgerRows()).toEqual(['7', '14']);
    });

    it('適用中の故障では表・Index・台帳を全てrollbackする', async () => {
      const previous = await migration(7);
      await applySqlMigrations(observer, [previous]);
      const added = await migration(14);
      await expect(
        applySqlMigrations(observer, [
          previous,
          { ...added, sql: `${added.sql}\nSELECT 1/0;` },
        ]),
      ).rejects.toThrow();
      expect(await tables()).toEqual(['rate_policy', 'rate_window']);
      expect(
        (
          await observer.query(
            "SELECT to_regclass('authentication_http.invitation_rate_window_expiry') AS idx",
          )
        ).rows,
      ).toEqual([{ idx: null }]);
      expect(await ledgerRows()).toEqual(['7']);
    });

    it('policyは単一行・公開Metadata・32-byte照合値だけを受け入れる', async () => {
      await applySqlMigrations(observer, [
        await migration(7),
        await migration(14),
      ]);
      const insert = (values: unknown[]) =>
        observer.query(
          'INSERT INTO authentication_http.invitation_rate_policy(state_id,policy_version,deployment_namespace,key_version,key_check) VALUES($1,$2,$3,$4,$5)',
          values,
        );
      const valid: unknown[] = [
        1,
        1,
        'synthetic-332',
        'v1',
        Buffer.alloc(32, 1),
      ];
      for (const [index, value] of [
        [0, 2],
        [1, 2],
        [2, 'bad namespace'],
        [2, 'x'.repeat(101)],
        [3, 'bad/version'],
        [3, 'v'.repeat(65)],
        [4, Buffer.alloc(31, 1)],
        [4, null],
      ] as const) {
        const values = [...valid];
        values[index] = value;
        await expect(insert(values)).rejects.toThrow();
      }
      await insert(valid);
      await expect(insert(valid)).rejects.toThrow();
      expect(
        (
          await observer.query<{ column_name: string }>(
            "SELECT column_name FROM information_schema.columns WHERE table_schema='authentication_http' AND table_name='invitation_rate_policy' ORDER BY ordinal_position",
          )
        ).rows.map((row) => row.column_name),
      ).toEqual([
        'state_id',
        'policy_version',
        'deployment_namespace',
        'key_version',
        'key_check',
      ]);
    });

    it('Windowは6操作・global／actor・32-byte仮名・分境界・count 1〜601・60秒期限だけを受け入れる', async () => {
      await applySqlMigrations(observer, [
        await migration(7),
        await migration(14),
      ]);
      const insert = (values: unknown[]) =>
        observer.query(
          'INSERT INTO authentication_http.invitation_rate_window(operation,kind,subject_digest,window_start_ms,count,expires_at_ms) VALUES($1,$2,$3,$4,$5,$6)',
          values,
        );
      const valid = (operation: string) => [
        operation,
        'actor',
        Buffer.alloc(32, 2),
        60000,
        1,
        120000,
      ];
      for (const operation of operations) await insert(valid(operation));
      await insert([
        'recipient-code-issue',
        'global',
        Buffer.alloc(32, 2),
        9007199254680000 - (9007199254680000 % 60000),
        601,
        9007199254680000 - (9007199254680000 % 60000) + 60000,
      ]);
      for (const [index, value] of [
        [0, 'attempt'],
        [0, 'issueRecipientCode'],
        [1, 'peer'],
        [2, Buffer.alloc(33, 2)],
        [3, 60001],
        [3, -60000],
        [3, 9007199254740000],
        [4, 0],
        [4, 602],
        [5, 120001],
      ] as const) {
        const values = valid('recipient-code-revoke');
        values[2] = Buffer.alloc(32, 3);
        values[index] = value;
        if (index === 3 && typeof value === 'number') values[5] = value + 60000;
        await expect(insert(values)).rejects.toThrow();
      }
      await expect(insert(valid('recipient-code-issue'))).rejects.toThrow();
      expect(
        (
          await observer.query<{ indexdef: string }>(
            "SELECT indexdef FROM pg_indexes WHERE schemaname='authentication_http' AND indexname='invitation_rate_window_expiry'",
          )
        ).rows.map((row) => row.indexdef),
      ).toEqual([
        'CREATE INDEX invitation_rate_window_expiry ON authentication_http.invitation_rate_window USING btree (expires_at_ms)',
      ]);
    });
  });

  describe('予約・清掃Adapter', () => {
    const namespace = 'synthetic-332';
    const key = Buffer.alloc(32, 33);
    let now = 1_000_000;
    let owned = false;
    const connects: number[] = [];
    const fixedPool: AuthenticationConnectionPool = {
      connect: async () => {
        connects.push(1);
        const client = await pool.connect();
        return {
          query: async (sql, values) =>
            sql === timeSql
              ? {
                  rows: [{ now_ms: String(now) }],
                  rowCount: 1,
                  command: 'SELECT',
                  oid: 0,
                  fields: [],
                }
              : client.query(sql, values),
          release: (destroy) => client.release(destroy),
        };
      },
    };
    const rate = (
      overrides: Partial<
        Parameters<typeof createPostgresInvitationRate>[0]
      > = {},
    ) =>
      createPostgresInvitationRate({
        pool: fixedPool,
        namespace,
        keyVersion: 'v1',
        key,
        limits: transactionLimits,
        ...overrides,
      });
    const windows = async () =>
      (
        await observer.query<{
          operation: string;
          kind: string;
          count: string;
        }>(
          'SELECT operation,kind,count::text FROM authentication_http.invitation_rate_window ORDER BY operation,kind,count',
        )
      ).rows;

    beforeAll(async () => {
      await observer.query((await migration(7)).sql);
      await observer.query((await migration(14)).sql);
      owned = true;
    });
    beforeEach(async () => {
      if (!owned) throw new Error('Suite所有Schemaが必要');
      now = 1_000_000;
      connects.length = 0;
      await observer.query(
        'TRUNCATE authentication_http.invitation_rate_window,authentication_http.invitation_rate_policy,authentication_http.rate_window,authentication_http.rate_policy',
      );
    });
    afterAll(async () => {
      if (owned)
        await observer.query('DROP SCHEMA authentication_http CASCADE');
    });

    it('policy未初期化・別鍵・別鍵世代・別namespaceでは予約せず、Windowを作らない', async () => {
      expect(await rate().reserve('recipient-code-issue', actor(1))).toEqual({
        status: 'unavailable',
      });
      await rate().initialize();
      for (const other of [
        rate({ key: Buffer.alloc(32, 1) }),
        rate({ keyVersion: 'v2' }),
        rate({ namespace: 'other-synthetic' }),
      ])
        expect(await other.reserve('recipient-code-issue', actor(1))).toEqual({
          status: 'unavailable',
        });
      expect(await windows()).toEqual([]);
    });

    it.each(operations)(
      '%sはActor別の上限まで許可し、超過は同じWindowの間だけ拒否する',
      async (operation) => {
        const a = rate();
        await a.initialize();
        const [perActor] = limits[operation];
        for (let n = 0; n < perActor; n++)
          expect(await a.reserve(operation, actor(1))).toEqual({
            status: 'allowed',
          });
        expect(await a.reserve(operation, actor(1))).toEqual({
          status: 'limited',
        });
        expect(await a.reserve(operation, actor(2))).toEqual({
          status: 'allowed',
        });
        // 操作ごとに独立した予算で、他の操作を巻き込まない。
        const other = operations.find((value) => value !== operation)!;
        expect(await a.reserve(other, actor(1))).toEqual({ status: 'allowed' });
        now += 60_000;
        expect(await a.reserve(operation, actor(1))).toEqual({
          status: 'allowed',
        });
      },
    );

    it.each(operations)(
      '%sは全体の上限を別Actorでも共有し、global→actorの順で予約する',
      async (operation) => {
        const a = rate();
        await a.initialize();
        const [, global] = limits[operation];
        for (let n = 0; n < global; n++)
          expect(await a.reserve(operation, actor(n + 1))).toEqual({
            status: 'allowed',
          });
        expect(await a.reserve(operation, actor(global + 1))).toEqual({
          status: 'limited',
        });
        const rows = await windows();
        // 全体で拒否したActorの行は作らない（globalを先に予約している）。
        expect(rows.filter((row) => row.kind === 'actor')).toHaveLength(global);
        expect(rows.filter((row) => row.kind === 'global')).toEqual([
          { operation, kind: 'global', count: String(global + 1) },
        ]);
      },
      // 全体上限（ADRの固定値で最大600回）を1回ずつ実DBで予約する。負荷の高いMachineでは数十秒かかる。
      120_000,
    );

    it('同じActorの最後の1枠は2接続で同時に予約しても1回だけ許可し、Actor IDを保存しない', async () => {
      const a = rate();
      await a.initialize();
      for (let n = 0; n < 2; n++)
        expect(await a.reserve('recipient-code-issue', actor(7))).toEqual({
          status: 'allowed',
        });
      let releaseGate: () => void = () => {};
      const gate = new Promise<void>((done) => {
        releaseGate = done;
      });
      const backends = new Set<number>();
      const barrierPool: AuthenticationConnectionPool = {
        connect: async () => {
          const client = await fixedPool.connect();
          try {
            const row = (await client.query('SELECT pg_backend_pid() AS pid'))
              .rows[0] as { pid: number };
            backends.add(row.pid);
            if (backends.size === 2) releaseGate();
            await gate;
            return client;
          } catch (error) {
            client.release(true);
            throw error;
          }
        },
      };
      const outcomes = await Promise.all([
        rate({ pool: barrierPool }).reserve('recipient-code-issue', actor(7)),
        rate({ pool: barrierPool }).reserve('recipient-code-issue', actor(7)),
      ]);
      expect(backends.size).toBe(2);
      expect(outcomes.map((value) => value.status).sort()).toEqual([
        'allowed',
        'limited',
      ]);
      // 保存するのは固定列だけで、digestは鍵付きHMAC（namespace・操作・種別・Windowへ束縛）。
      expect(
        (
          await observer.query<{ name: string }>(
            "SELECT column_name AS name FROM information_schema.columns WHERE table_schema='authentication_http' AND table_name='invitation_rate_window' ORDER BY ordinal_position",
          )
        ).rows.map((row) => row.name),
      ).toEqual([
        'operation',
        'kind',
        'subject_digest',
        'window_start_ms',
        'count',
        'expires_at_ms',
      ]);
      const start = Math.floor(now / 60_000) * 60_000;
      const expected = (kind: string, label: string) =>
        createHmac('sha256', key)
          .update(
            JSON.stringify([
              'invitation-rate-subject/v1',
              namespace,
              'recipient-code-issue',
              kind,
              label,
              start,
            ]),
          )
          .digest('hex');
      const stored = (
        await observer.query<{ kind: string; subject_digest: Buffer }>(
          'SELECT kind, subject_digest FROM authentication_http.invitation_rate_window ORDER BY kind',
        )
      ).rows;
      expect(
        stored.map((row) => [row.kind, row.subject_digest.toString('hex')]),
      ).toEqual([
        ['actor', expected('actor', actor(7))],
        ['global', expected('global', 'global')],
      ]);
      for (const row of stored)
        for (const text of [
          row.subject_digest.toString('hex'),
          row.subject_digest.toString('utf8'),
        ]) {
          expect(text).not.toContain(actor(7));
          expect(text).not.toContain(actor(7).replaceAll('-', ''));
        }
      expect(await windows()).toEqual([
        { operation: 'recipient-code-issue', kind: 'actor', count: '4' },
        { operation: 'recipient-code-issue', kind: 'global', count: '4' },
      ]);
    });

    it('予約は呼出し側のTransactionと独立にcommitし、その後のrollbackで戻らない', async () => {
      const a = rate();
      await a.initialize();
      const business = await pool.connect();
      try {
        await business.query('BEGIN');
        await business.query('SELECT 1');
        expect(await a.reserve('recipient-code-revoke', actor(3))).toEqual({
          status: 'allowed',
        });
        await business.query('ROLLBACK');
      } finally {
        business.release();
      }
      expect(await windows()).toEqual([
        { operation: 'recipient-code-revoke', kind: 'actor', count: '1' },
        { operation: 'recipient-code-revoke', kind: 'global', count: '1' },
      ]);
    });

    it('分境界の直前まで拒否し、等値から新しいWindowだけを許可する', async () => {
      const a = rate();
      await a.initialize();
      now = 0;
      for (let n = 0; n < 3; n++)
        await a.reserve('recipient-code-issue', actor(4));
      now = 59_999;
      expect(await a.reserve('recipient-code-issue', actor(4))).toEqual({
        status: 'limited',
      });
      now = 60_000;
      expect(await a.reserve('recipient-code-issue', actor(4))).toEqual({
        status: 'allowed',
      });
      expect(
        (
          await observer.query(
            'SELECT DISTINCT window_start_ms::text AS start, expires_at_ms::text AS expiry FROM authentication_http.invitation_rate_window ORDER BY start',
          )
        ).rows,
      ).toEqual([
        { start: '0', expiry: '60000' },
        { start: '60000', expiry: '120000' },
      ]);
    });

    it('commit応答の喪失はunavailableとし、確定済みの予算を戻さず再試行しない', async () => {
      const a = rate();
      await a.initialize();
      await a.reserve('recipient-code-use', actor(5));
      let lost = false;
      const uncertain = rate({
        pool: {
          connect: async () => {
            const client = await fixedPool.connect();
            return {
              query: async (sql, values) => {
                const value = await client.query(sql, values);
                if (sql === 'COMMIT' && !lost) {
                  lost = true;
                  throw new Error('synthetic-commit-response-loss');
                }
                return value;
              },
              release: (destroy) => client.release(destroy),
            };
          },
        },
      });
      expect(await uncertain.reserve('recipient-code-use', actor(5))).toEqual({
        status: 'unavailable',
      });
      expect(lost).toBe(true);
      expect(await windows()).toEqual([
        { operation: 'recipient-code-use', kind: 'actor', count: '2' },
        { operation: 'recipient-code-use', kind: 'global', count: '2' },
      ]);
    });

    it('Windowの行Lockを待ち続けず、lock_timeoutでunavailableにして予算を変えない', async () => {
      const a = rate();
      await a.initialize();
      await a.reserve('invitation-accept', actor(6));
      const holder = await pool.connect();
      // 上限が効かない実装でもTestを止めないよう、3秒でLockを手放して失敗として終える。
      let released: Promise<unknown> | null = null;
      const release = setTimeout(() => {
        released = holder.query('ROLLBACK');
      }, 3000);
      try {
        await holder.query('BEGIN');
        await holder.query(
          "SELECT 1 FROM authentication_http.invitation_rate_window WHERE kind='global' FOR UPDATE",
        );
        expect(await a.reserve('invitation-accept', actor(6))).toEqual({
          status: 'unavailable',
        });
        expect(released).toBeNull();
      } finally {
        clearTimeout(release);
        await (released ?? holder.query('ROLLBACK'));
        holder.release();
      }
      expect(await windows()).toEqual([
        { operation: 'invitation-accept', kind: 'actor', count: '1' },
        { operation: 'invitation-accept', kind: 'global', count: '1' },
      ]);
    });

    it('中断済みのsignal、未知の操作、正規形でないActor subjectではDBへ接続しない', async () => {
      const a = rate();
      await a.initialize();
      connects.length = 0;
      const aborted = new AbortController();
      aborted.abort();
      for (const call of [
        () => a.reserve('recipient-code-issue', actor(1), aborted.signal),
        () => a.reserve('attempt' as InvitationRateOperation, actor(1)),
        () => a.reserve('__proto__' as InvitationRateOperation, actor(1)),
        () =>
          a.reserve(
            'recipient-code-issue',
            'ABCDEF00-0000-4000-8000-000000000001',
          ),
        () => a.reserve('recipient-code-issue', 'not-a-uuid'),
        () => a.reserve('recipient-code-issue', 1 as unknown as string),
      ])
        expect(await call()).toEqual({ status: 'unavailable' });
      expect(connects).toEqual([]);
      expect(await windows()).toEqual([]);
    });

    it('別鍵での再初期化と改竄policyを拒否し、予算とpolicyを上書きしない', async () => {
      const a = rate();
      await a.initialize();
      await a.initialize();
      await a.reserve('pending-invitation-list', actor(8));
      const reserved = [
        { operation: 'pending-invitation-list', kind: 'actor', count: '1' },
        { operation: 'pending-invitation-list', kind: 'global', count: '1' },
      ];
      // 同じ鍵での再初期化も、予約済みの予算を消したり戻したりしない。
      await a.initialize();
      expect(await windows()).toEqual(reserved);
      const policy = (
        await observer.query(
          'SELECT * FROM authentication_http.invitation_rate_policy',
        )
      ).rows;
      await expect(
        rate({ keyVersion: 'v2', key: Buffer.alloc(32, 9) }).initialize(),
      ).rejects.toThrow('招待Rate能力を利用できません');
      expect(
        (
          await observer.query(
            'SELECT * FROM authentication_http.invitation_rate_policy',
          )
        ).rows,
      ).toEqual(policy);
      await observer.query(
        'UPDATE authentication_http.invitation_rate_policy SET key_check=$1',
        [Buffer.alloc(32, 0)],
      );
      expect(await a.reserve('pending-invitation-list', actor(8))).toEqual({
        status: 'unavailable',
      });
      expect(await windows()).toEqual(reserved);
    });

    it('認証HTTPの予算（0007）とは鍵・表・policyを共有しない', async () => {
      const a = rate();
      await a.initialize();
      await a.reserve('recipient-code-inspect', actor(9));
      expect(
        (
          await observer.query(
            'SELECT (SELECT count(*) FROM authentication_http.rate_window)::int AS w,(SELECT count(*) FROM authentication_http.rate_policy)::int AS p',
          )
        ).rows,
      ).toEqual([{ w: 0, p: 0 }]);
    });

    it.each([
      { index: 0, label: 'key length' },
      { index: 1, label: 'key version' },
      { index: 2, label: 'namespace' },
      { index: 3, label: 'limits' },
    ] as const)('不正な構成($index: $label)は作成時に拒否する', ({ index }) => {
      const overrides = [
        { key: Buffer.alloc(31, 1) },
        { keyVersion: 'bad/version' },
        { namespace: 'bad namespace' },
        { limits: { ...transactionLimits, lockTimeoutMs: 0 } },
      ][index];
      expect(() => rate(overrides)).toThrow('招待Rate能力を利用できません');
    });

    it('期限行だけを小Batchで削除し、現Windowの予算を戻さない', async () => {
      const a = rate();
      await a.initialize();
      await a.reserve('recipient-code-issue', actor(10));
      await observer.query(
        "INSERT INTO authentication_http.invitation_rate_window VALUES('recipient-code-issue','actor',$1,0,1,60000),('invitation-accept','global',$2,0,4,60000)",
        [Buffer.alloc(32, 1), Buffer.alloc(32, 2)],
      );
      expect(await a.cleanup(1)).toEqual({
        status: 'cleaned',
        deleted: 1,
        overdue: false,
      });
      expect(await a.cleanup(1000)).toEqual({
        status: 'cleaned',
        deleted: 1,
        overdue: false,
      });
      expect(await windows()).toEqual([
        { operation: 'recipient-code-issue', kind: 'actor', count: '1' },
        { operation: 'recipient-code-issue', kind: 'global', count: '1' },
      ]);
      for (const limit of [0, 1001, 1.5, Number.NaN])
        expect(await a.cleanup(limit)).toEqual({ status: 'unavailable' });
    });

    it.each([
      [-1, false],
      [0, true],
    ] as const)(
      '期限から24時間の等値境界%imsで遅延を判定する',
      async (offset, overdue) => {
        const a = rate();
        await a.initialize();
        now = 86_460_000 + offset;
        await observer.query(
          "INSERT INTO authentication_http.invitation_rate_window VALUES('recipient-code-use','actor',decode(repeat('01',32),'hex'),0,1,60000)",
        );
        expect(await a.cleanup(500)).toEqual({
          status: 'cleaned',
          deleted: 1,
          overdue,
        });
      },
    );

    it('Batchが追いつかない遅延を残りの行でも報告し、接続障害は固定結果だけを返す', async () => {
      const a = rate();
      await a.initialize();
      now = 86_500_000;
      await observer.query(
        "INSERT INTO authentication_http.invitation_rate_window SELECT 'recipient-code-inspect','actor',decode(lpad(to_hex(n),64,'0'),'hex'),0,1,60000 FROM generate_series(1,3) AS n",
      );
      expect(await a.cleanup(2)).toEqual({
        status: 'cleaned',
        deleted: 2,
        overdue: true,
      });
      expect(await a.cleanup(2)).toEqual({
        status: 'cleaned',
        deleted: 1,
        overdue: true,
      });
      expect(await a.cleanup(2)).toEqual({
        status: 'cleaned',
        deleted: 0,
        overdue: false,
      });
      const failing = rate({
        pool: {
          connect: () => Promise.reject(new Error('synthetic/private-dsn')),
        },
      });
      expect(await failing.reserve('recipient-code-issue', actor(1))).toEqual({
        status: 'unavailable',
      });
      expect(await failing.cleanup(10)).toEqual({ status: 'unavailable' });
      await expect(failing.initialize()).rejects.toThrow(
        '招待Rate能力を利用できません',
      );
    });
  });
});
