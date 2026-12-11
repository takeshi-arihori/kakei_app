import { authenticationDatabaseRow } from '../src/shared/infrastructure/authentication/postgres/authentication-database-values.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Client, Pool, type PoolClient, type QueryResult } from 'pg';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { applySqlMigrations } from '../src/group-management/infrastructure/postgres/sql-migration.js';
import type {
  AuthenticationMacPurpose,
  AuthenticationMacKeyPorts,
} from '../src/shared/application/authentication/authentication-crypto-keys.js';
import type { AuthenticationSessionRow } from '../src/shared/application/authentication/authentication-record-protection.js';
import type {
  AuthenticationSerializedValue,
  AuthenticationTransactionScope,
} from '../src/shared/application/authentication/authentication-transaction-scope.js';
import { RecipientCodeSecret } from '../src/shared/application/authentication/recipient-code-input.js';
import type {
  RecipientCodeKeyQuery,
  RecipientCodeMacPurpose,
} from '../src/shared/application/authentication/recipient-code-crypto-ports.js';
import type { RecipientCodeRecord } from '../src/shared/application/authentication/recipient-code-record.js';
import type { RecipientCodeUseCallbacks } from '../src/shared/application/authentication/recipient-code-ports.js';
import type { InvitationRate } from '../src/shared/application/authentication/invitation-rate-ports.js';
import { SessionCredential } from '../src/shared/application/authentication/session-credential.js';
import {
  createAuthenticationDigests,
  importAuthenticationMacKey,
} from '../src/shared/infrastructure/authentication/authentication-digests.js';
import { createAuthenticationRecordCodec } from '../src/shared/infrastructure/authentication/authentication-record-codec.js';
import {
  createRecipientCodeCrypto,
  importRecipientCodeMacKey,
} from '../src/shared/infrastructure/authentication/recipient-code-crypto.js';
import { createAuthenticationTransactionScopes } from '../src/shared/infrastructure/authentication/postgres/authentication-transaction-scopes.js';
import { createRecipientCodeTransactionScopes } from '../src/shared/infrastructure/authentication/postgres/recipient-code-transaction-scopes.js';
import { createPostgresRecipientCodeLeases } from '../src/shared/infrastructure/authentication/postgres/postgres-recipient-code-leases.js';
import { createPostgresInvitationRate } from '../src/shared/infrastructure/authentication/postgres/postgres-invitation-rate.js';
import {
  insertAuthenticationRecord,
  readStoredAuthenticationActor,
  readStoredAuthenticationSession,
  updateAuthenticationRecord,
} from '../src/shared/infrastructure/authentication/postgres/authentication-record-rows.js';
import type { AuthenticationConnectionPool } from '../src/shared/infrastructure/authentication/postgres/authentication-transactions.js';
import {
  SyntheticKeyRegistry,
  ids,
} from '../src/shared/infrastructure/authentication/test/authentication-crypto-fixtures.js';

const url =
  process.env.TEST_DATABASE_URL ??
  'postgresql://kakei:kakei_local_password@localhost:5432/kakei_test';
const caller = '10000000-0000-4000-8000-000000000020';
const recipient = '10000000-0000-4000-8000-000000000010';
const codeId = '10000000-0000-4000-8000-000000000030';
const operationId = '10000000-0000-4000-8000-000000000040';
const secret = (byte: number) => Buffer.alloc(32, byte).toString('base64url');
/** Session secret(10)と、そのSession束縛CSRF secret(11)を運ぶhandle。nullはTokenなし。 */
const credential = (csrf: string | null = secret(11)) =>
  SessionCredential.parse(secret(10), csrf ?? undefined)!;
const code = () =>
  RecipientCodeSecret.parse(Buffer.alloc(32, 31).toString('base64url'))!;
const purposes = [
  'google-identity-search',
  'login-attempt-cookie',
  'session-cookie',
  'actor-state-mac',
  'audit-actor',
  'audit-attempt',
  'audit-session',
  'deleted-actor',
  'deletion-ledger-mac',
  'recipient-code-lookup',
  'recipient-code-state-mac',
];
const authKey = <P extends AuthenticationMacPurpose>(
  purpose: P,
  byte: number,
) => ({
  readKey: ({
    keyVersion,
    epoch,
  }: {
    keyVersion: string;
    epoch: string | null;
  }) =>
    Promise.resolve({
      status: 'available' as const,
      keyVersion,
      epoch,
      key: importAuthenticationMacKey(purpose, Buffer.alloc(32, byte)),
    }),
});
const keys: AuthenticationMacKeyPorts = {
  identity: authKey('auth-google-identity/v1', 101),
  attemptCookie: authKey('auth-attempt-cookie/v1', 102),
  sessionCookie: authKey('auth-session-cookie/v1', 103),
  actorState: authKey('auth-actor-state/v1', 104),
  auditActor: authKey('auth-audit-actor/v1', 105),
  auditAttempt: authKey('auth-audit-attempt/v1', 106),
  auditSession: authKey('auth-audit-session/v1', 107),
  deletedActor: authKey('auth-deleted-actor/v1', 108),
};
const codeKey = <P extends RecipientCodeMacPurpose>(purpose: P) => {
  const materials = new Map<string, Uint8Array>();
  return {
    readKey: (query: RecipientCodeKeyQuery) => {
      const id = `${query.scopeId}/${query.keyVersion}`;
      if (!materials.has(id)) materials.set(id, randomBytes(32));
      return Promise.resolve({
        status: 'available' as const,
        ...query,
        key: importRecipientCodeMacKey(purpose, materials.get(id)!),
      });
    },
  };
};
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe('コード専用Session leaseの実PG17境界（GM/消費Writerは合成）', () => {
  const observer = new Client({ connectionString: url });
  const pool = new Pool({ connectionString: url, max: 4 });
  const discardedClients = new WeakSet<PoolClient>();
  const unexpectedPoolErrors: string[] = [];
  pool.on('error', (error: Error & { code?: string }, client) => {
    // release(true)後に届くPG17の終了通知もPool所有者が受け止める。
    if (error.code !== '25P04' || !discardedClients.has(client)) {
      unexpectedPoolErrors.push(error.code ?? 'unknown');
    }
  });
  let owned = false;
  let schema = '';
  let now = 1_000_000;
  const clock = { now: () => now };
  let codec: ReturnType<typeof createAuthenticationRecordCodec>;
  let digests: ReturnType<typeof createAuthenticationDigests>;
  let crypto: ReturnType<typeof createRecipientCodeCrypto>;
  let scopes: ReturnType<typeof createRecipientCodeTransactionScopes>;
  let gm: ReturnType<typeof scopes.registerGroupParticipant>;
  let row: RecipientCodeRecord;
  let leases: ReturnType<typeof createPostgresRecipientCodeLeases>;
  const alerts = vi.fn();
  const consume = vi.fn(
    async (
      scope: AuthenticationTransactionScope,
      record: RecipientCodeRecord,
      time: number,
    ) => {
      // #243の実Writerではない。registry/接続の合成参加能力だけを実証する。
      const updated = {
        ...record,
        status: 'consumed' as const,
        recordVersion: record.recordVersion + 1,
        terminalAt: time,
      };
      const { mac: previousMac, ...metadata } = updated;
      void previousMac;
      const mac = await crypto.recordMac(metadata);
      await scopes.scopes.participants.query(
        scope,
        'UPDATE authentication.recipient_code SET state = $1, record_version = $2, terminal_at_ms = $3, state_mac = $4 WHERE code_id = $5',
        [
          'consumed',
          updated.recordVersion,
          time,
          Buffer.from(mac.bytes),
          record.codeId,
        ],
      );
      await scopes.scopes.participants.query(
        scope,
        `INSERT INTO ${schema}.synthetic_write (label) VALUES ($1)`,
        ['synthetic-code-audit'],
      );
    },
  );
  // Rate以外を検証するTestの既定。予約の呼出しだけを記録して許可する（実PGの予約は#332の節で検証する）。
  const reservations: [string, string][] = [];
  const allowAll: InvitationRate = {
    reserve: (operation, actorSubject) => {
      reservations.push([operation, actorSubject]);
      return Promise.resolve({ status: 'allowed' });
    },
  };
  const make = (
    connections: AuthenticationConnectionPool = pool,
    limits = {
      lockTimeoutMs: 1500,
      statementTimeoutMs: 3000,
      transactionTimeoutMs: 10000,
    },
    rate: InvitationRate = allowAll,
  ) =>
    createPostgresRecipientCodeLeases({
      pool: connections,
      scopes,
      codec,
      digests,
      crypto,
      limits,
      consume,
      rate,
      onAlert: alerts,
    });
  const callbacks =
    (): RecipientCodeUseCallbacks<AuthenticationSerializedValue> => ({
      replay: () => Promise.resolve({ status: 'no-replay' }),
      create: async (facts, handle, scope) => {
        const value = scope.serialize({
          groupId: 'synthetic-group',
          invitationId: 'synthetic-invitation',
          version: 2,
        });
        gm.beginPlan(scope, handle, {
          codeId: facts.codeId,
          recipientActorId: facts.recipientActorId,
          operationId,
          value,
        });
        await gm.query(
          scope,
          `INSERT INTO ${schema}.synthetic_write (label) VALUES ($1)`,
          ['synthetic-gm'],
        );
        const evidence = gm.attest(scope, handle, {
          codeId: facts.codeId,
          recipientActorId: facts.recipientActorId,
          operationId,
          value,
        });
        await scope.consume(handle, evidence);
        return value;
      },
    });
  const wrap = (
    intercept: (
      sql: string,
      values: unknown[] | undefined,
      run: () => Promise<QueryResult>,
      pid: number,
    ) => Promise<QueryResult>,
  ) => ({
    connect: async () => {
      const connection = await pool.connect();
      const pid = (
        await connection.query<{ pid: number }>(
          'SELECT pg_backend_pid() AS pid',
        )
      ).rows[0].pid;
      return {
        on: connection.on.bind(connection),
        removeListener: connection.removeListener.bind(connection),
        query: (sql: string, values?: unknown[]) =>
          intercept(sql, values, () => connection.query(sql, values), pid),
        release: (destroy?: boolean) => {
          if (destroy) discardedClients.add(connection);
          connection.release(destroy);
        },
      };
    },
  });
  const unchanged = async () => {
    expect(
      (
        await observer.query(
          'SELECT state, record_version FROM authentication.recipient_code',
        )
      ).rows,
    ).toEqual([{ state: 'issued', record_version: '1' }]);
    expect(
      (await observer.query(`SELECT * FROM ${schema}.synthetic_write`)).rows,
    ).toEqual([]);
    expect(
      (
        await observer.query<{ version: string }>(
          'SELECT version FROM authentication.session_record',
        )
      ).rows[0].version,
    ).toBe('1');
  };
  const waitBlocked = async (pid: number, blocker: number) => {
    const end = Date.now() + 4000;
    while (Date.now() < end) {
      const r = await observer.query<{ pids: number[] }>(
        'SELECT pg_blocking_pids($1) AS pids',
        [pid],
      );
      if (r.rows[0].pids.includes(blocker)) return;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error('実backend間のLock待機を観測できない');
  };
  beforeAll(async () => {
    await observer.connect();
    const info = (
      await observer.query<{ db: string; version: string }>(
        "SELECT current_database() AS db, current_setting('server_version_num') AS version",
      )
    ).rows[0];
    if (
      !info.db.endsWith('_test') ||
      Number(info.version) < 170000 ||
      Number(info.version) >= 180000
    )
      throw new Error('専用PG17末尾_test DBが必要');
    await observer.query('SELECT pg_advisory_lock(1801546597,1635087464)');
    if (
      (
        await observer.query<{ ns: string | null; http: string | null }>(
          "SELECT to_regnamespace('authentication') AS ns, to_regnamespace('authentication_http') AS http",
        )
      ).rows.some((r) => r.ns !== null || r.http !== null)
    )
      throw new Error('既存認証Schemaを変更しない');
    schema = `test_issue239_${randomUUID().replaceAll('-', '')}`;
    await observer.query(`CREATE SCHEMA ${schema}`);
    owned = true;
    await observer.query(`SET search_path TO ${schema}`);
    const names = [
      '0005_authentication_schema',
      '0006_authentication_inventory',
      '0007_authentication_http_rate',
      '0008_recipient_code_schema',
      // #333: コード入力の拒否Audit（recipient-code-consume/deny）に必要なEnumとCHECK。
      '0009_recipient_code_audit',
      '0011_recipient_code_consumption_audit',
      '0014_invitation_rate',
    ];
    await applySqlMigrations(
      observer,
      await Promise.all(
        names.map(async (name) => ({
          version: Number(name.slice(0, 4)),
          name,
          sql: await readFile(
            resolve(
              import.meta.dirname,
              `../migrations/authentication/${name}.sql`,
            ),
            'utf8',
          ),
        })),
      ),
    );
    await observer.query(
      `CREATE TABLE ${schema}.synthetic_write (label text NOT NULL, pid integer NOT NULL DEFAULT pg_backend_pid())`,
    );
    await observer.query(
      `CREATE TABLE ${schema}.synthetic_key_state (id integer PRIMARY KEY)`,
    );
    await observer.query(
      `INSERT INTO ${schema}.synthetic_key_state VALUES (1)`,
    );
  });
  beforeEach(async () => {
    now = 1_000_000;
    vi.restoreAllMocks();
    alerts.mockClear();
    consume.mockClear();
    reservations.length = 0;
    await observer.query(`TRUNCATE ${schema}.synthetic_write`);
    await observer.query(
      'TRUNCATE authentication.recipient_code,authentication.audit_event,authentication.session_record,authentication.actor,authentication.key_generation CASCADE',
    );
    await observer.query(
      "UPDATE authentication.key_state SET status='active',generation_version=1,epoch=$1",
      [ids.epoch],
    );
    for (const purpose of purposes)
      await observer.query(
        "INSERT INTO authentication.key_generation (generation_id,purpose,key_version,epoch,searchable,write_required) VALUES ($1,$2,'v1',$3,true,true)",
        [randomUUID(), purpose, purpose.endsWith('cookie') ? ids.epoch : null],
      );
    codec = createAuthenticationRecordCodec({
      keys: new SyntheticKeyRegistry().provider(),
    });
    digests = createAuthenticationDigests({ keys });
    crypto = {
      ...createRecipientCodeCrypto({
        keys: {
          lookup: codeKey('auth-recipient-code-lookup/v1'),
          state: codeKey('auth-recipient-code-state/v1'),
          audit: codeKey('auth-audit-recipient-code/v1'),
        },
      }),
    };
    for (const actorId of [caller, recipient]) {
      const actor = {
        actorId,
        version: 1,
        state: 'active' as const,
        createdAt: 0,
        disabledAt: null,
      };
      const mac = await digests.actorState({ row: actor, keyVersion: 'v1' });
      await observer.query(
        "INSERT INTO authentication.actor (actor_id,state,version,created_at_ms,disabled_at_ms,control_key_version,state_mac) VALUES ($1,'active',1,0,NULL,'v1',$2)",
        [actorId, Buffer.from(mac.bytes)],
      );
    }
    const digest = await digests.sessionCookie({
      secret: secret(10),
      epoch: ids.epoch,
      keyVersion: 'v1',
    });
    const session: AuthenticationSessionRow = {
      recordKind: 'session',
      sessionId: ids.session,
      actorId: caller,
      version: 1,
      epoch: ids.epoch,
      createdAt: 0,
      absoluteExpiresAt: 604800000,
      idleExpiresAt: 86400000,
      state: 'active',
      terminalAt: null,
      cookieDigestKeyVersion: 'v1',
      cookieDigest: digest.bytes,
    };
    await insertAuthenticationRecord(
      observer,
      session,
      await codec.seal({ row: session, secrets: { csrf: secret(11) } }),
    );
    const lookup = await crypto.lookup({ secret: code(), keyVersion: 'v1' });
    const fields = {
      codeId,
      recipientActorId: recipient,
      recordVersion: 1,
      epoch: ids.epoch,
      createdAt: now,
      expiresAt: now + 600000,
      status: 'issued' as const,
      terminalAt: null,
      lookupKeyVersion: 'v1',
      lookupDigest: lookup.bytes,
      macKeyVersion: 'v1',
    };
    row = { ...fields, mac: (await crypto.recordMac(fields)).bytes };
    await observer.query(
      "INSERT INTO authentication.recipient_code (code_id,recipient_actor_id,record_version,epoch,created_at_ms,expires_at_ms,state,terminal_at_ms,lookup_key_version,lookup_digest,mac_key_version,state_mac) VALUES ($1,$2,1,$3,$4,$5,'issued',NULL,'v1',$6,'v1',$7)",
      [
        codeId,
        recipient,
        ids.epoch,
        now,
        now + 600000,
        Buffer.from(row.lookupDigest),
        Buffer.from(row.mac),
      ],
    );
    scopes = createRecipientCodeTransactionScopes(
      createAuthenticationTransactionScopes(),
    );
    gm = scopes.registerGroupParticipant({
      prepare: async (scope, query) => {
        await query.query(
          scope,
          `SELECT * FROM ${schema}.synthetic_key_state WHERE id = 1 FOR SHARE`,
        );
      },
    });
    leases = make();
  });
  afterAll(async () => {
    await pool.end();
    if (owned) {
      await observer.query('SET search_path TO public');
      await observer.query('DROP SCHEMA authentication CASCADE');
      await observer.query('DROP SCHEMA authentication_http CASCADE');
      await observer.query(`DROP SCHEMA ${schema} CASCADE`);
    }
    await observer.end();
    expect(unexpectedPoolErrors).toEqual([]);
  });

  it.each(['code', 'session'] as const)(
    '保存後commit直前の%s期限等値も途中DMLと当該Auditを全rollbackする',
    async (kind) => {
      let commits = 0;
      let callbackDone = false;
      leases = make(
        wrap(async (sql, values, run) => {
          if (sql === 'COMMIT') commits += 1;
          const value = await run();
          if (
            sql.includes('INSERT INTO authentication.audit_event') &&
            values?.[3] === 'activity' &&
            values[4] === 'allow'
          ) {
            expect(callbackDone).toBe(true);
            now = kind === 'code' ? row.expiresAt : 86400000;
          }
          return value;
        }),
      );
      if (kind === 'code') {
        const cb = callbacks();
        const create = cb.create.bind(cb);
        cb.create = async (...args) => {
          const value = await create(...args);
          callbackDone = true;
          return value;
        };
        expect(await leases.use(credential(), code(), clock, cb)).toEqual({
          status: 'unavailable',
        });
        expect(consume).toHaveBeenCalledOnce();
      } else {
        expect(
          await leases.withActor(
            credential(),
            'recipient-code-issue',
            clock,
            async (_actor, scope) => {
              await scopes.scopes.participants.query(
                scope,
                `INSERT INTO ${schema}.synthetic_write (label) VALUES ($1)`,
                ['synthetic-manage-write'],
              );
              const value = scope.serialize(null);
              callbackDone = true;
              return value;
            },
          ),
        ).toEqual({ status: 'unavailable' });
      }
      expect(callbackDone).toBe(true);
      // code分岐はpreflightとrollback後のcaller-only照合だけがcommitする。
      expect(commits).toBe(kind === 'code' ? 2 : 0);
      await unchanged();
      const audits = (
        await observer.query<{ action: string }>(
          'SELECT action FROM authentication.audit_event',
        )
      ).rows;
      expect(audits).toEqual(
        kind === 'code' ? [{ action: 'inspect' }, { action: 'inspect' }] : [],
      );
    },
  );
  it('statement timeoutで途中writeを残さず、握り潰してもcommit不可', async () => {
    leases = make(pool, {
      lockTimeoutMs: 500,
      statementTimeoutMs: 20,
      transactionTimeoutMs: 3000,
    });
    expect(
      await leases.withActor(
        credential(),
        'recipient-code-issue',
        clock,
        async (_caller, scope) => {
          await scopes.scopes.participants.query(
            scope,
            `INSERT INTO ${schema}.synthetic_write (label) VALUES ($1)`,
            ['synthetic-before-timeout'],
          );
          await scopes.scopes.participants
            .query(scope, 'SELECT pg_sleep($1)', [0.2])
            .catch(() => {});
          return scope.serialize(null);
        },
      ),
    ).toEqual({ status: 'unavailable' });
    await unchanged();
  });
  it('消費Writerの鍵/監査障害は先行GM保存もrollbackする', async () => {
    consume.mockRejectedValueOnce(new Error('合成Writer障害'));
    expect(await leases.use(credential(), code(), clock, callbacks())).toEqual({
      status: 'unavailable',
    });
    await unchanged();
  });
  it('serialize時のSession期限等値は管理Callbackの途中SQLもrollbackする', async () => {
    expect(
      await leases.withActor(
        credential(),
        'recipient-code-issue',
        clock,
        async (_actor, scope) => {
          await scopes.scopes.participants.query(
            scope,
            `INSERT INTO ${schema}.synthetic_write (label) VALUES ($1)`,
            ['synthetic-before-expiry'],
          );
          now = 86400000;
          return scope.serialize(null);
        },
      ),
    ).toEqual({ status: 'unavailable' });
    await unchanged();
  });
  it('未awaitの管理queryとserialization失敗の握り潰しを実PGでもcommitしない', async () => {
    expect(
      await leases.withActor(
        credential(),
        'recipient-code-issue',
        clock,
        async (_actor, scope) => {
          void scopes.scopes.participants.query(
            scope,
            `INSERT INTO ${schema}.synthetic_write (label) VALUES ($1)`,
            ['synthetic-unawaited'],
          );
          try {
            scope.serialize(undefined);
          } catch {
            /* 合成Callbackによる握り潰し */
          }
          await Promise.resolve();
          return scope.serialize(null);
        },
      ),
    ).toEqual({ status: 'unavailable' });
    await unchanged();
  });
  it('消費が先ならActor共有Lockが無効化の排他Lockをcommitまで待たせる', async () => {
    const entered = deferred();
    const resume = deferred();
    let ownerPid = 0;
    leases = make(
      wrap(async (sql, values, run, pid) => {
        if (
          sql.includes('authentication.recipient_code WHERE') &&
          sql.includes('FOR UPDATE')
        )
          ownerPid = pid;
        return run();
      }),
    );
    const cb = callbacks();
    const original = cb.create.bind(cb);
    cb.create = async (...args) => {
      entered.resolve();
      await resume.promise;
      return original(...args);
    };
    const pending = leases.use(credential(), code(), clock, cb);
    await entered.promise;
    const blocker = await pool.connect();
    try {
      const blockerPid = (
        await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      await blocker.query('BEGIN');
      const locked = blocker.query(
        'SELECT * FROM authentication.actor WHERE actor_id=$1 FOR UPDATE',
        [recipient],
      );
      await waitBlocked(blockerPid, ownerPid);
      resume.resolve();
      expect((await pending).status).toBe('authenticated');
      await locked;
      expect(
        (
          await observer.query<{ state: string }>(
            'SELECT state FROM authentication.recipient_code',
          )
        ).rows[0].state,
      ).toBe('consumed');
    } finally {
      resume.resolve();
      await blocker.query('ROLLBACK');
      blocker.release();
    }
  });
  it('Actor昇順→Session→code→合成GMを守り、同じPID/xminでのみ共通commitする', async () => {
    const events: { sql: string; values: unknown[] | undefined }[] = [];
    leases = make(
      wrap(async (sql, values, run) => {
        events.push({ sql, values });
        return run();
      }),
    );
    const result = await leases.use(credential(), code(), clock, callbacks());
    expect(result.status, events.map((e) => e.sql).join('\n')).toBe(
      'authenticated',
    );
    const locks = events.filter((e) =>
      e.sql.includes('authentication.actor WHERE'),
    );
    expect(locks.map((e) => e.values?.[0])).toEqual([
      caller,
      recipient,
      caller,
    ]);
    expect(locks.every((e) => e.sql.endsWith('FOR SHARE'))).toBe(true);
    const newStart = events.findIndex(
      (e, i) => i > 0 && e.sql === 'BEGIN ISOLATION LEVEL READ COMMITTED',
    );
    const newEvents = events.slice(newStart).map((e) => e.sql);
    expect(
      newEvents.findIndex((sql) => sql.includes('synthetic_key_state')),
    ).toBeLessThan(
      newEvents.findIndex((sql) => sql.includes('authentication.actor WHERE')),
    );
    expect(
      newEvents.findIndex((sql) => sql.includes('session_id = $1 FOR UPDATE')),
    ).toBeLessThan(
      newEvents.findIndex((sql) => sql.includes('code_id = $1 FOR UPDATE')),
    );
    const xids = (
      await observer.query<{ xid: string }>(
        `SELECT xmin::text AS xid FROM ${schema}.synthetic_write UNION ALL SELECT xmin::text FROM authentication.recipient_code UNION ALL SELECT xmin::text FROM authentication.session_record UNION ALL SELECT xmin::text FROM authentication.audit_event WHERE action = 'activity' AND decision = 'allow'`,
      )
    ).rows;
    expect(new Set(xids.map((r) => r.xid)).size).toBe(1);
    expect(
      new Set(
        (
          await observer.query<{ pid: number }>(
            `SELECT pid FROM ${schema}.synthetic_write`,
          )
        ).rows.map((r) => r.pid),
      ).size,
    ).toBe(1);
    expect(consume).toHaveBeenCalledOnce();
  });
  it('管理はActorを最初からFOR UPDATEで固定する', async () => {
    const locks: string[] = [];
    leases = make(
      wrap(async (sql, _values, run) => {
        if (sql.includes('authentication.actor WHERE')) locks.push(sql);
        return run();
      }),
    );
    expect(
      (
        await leases.withActor(
          credential(),
          'recipient-code-issue',
          clock,
          (_actor, scope) => Promise.resolve(scope.serialize(null)),
        )
      ).status,
    ).toBe('authenticated');
    expect(locks).toHaveLength(1);
    expect(locks[0]).toMatch(/FOR UPDATE$/);
  });
  it('caller-only成功再送はコード行/MAC/宛先Actorへ一切依存しない', async () => {
    await observer.query('DELETE FROM authentication.recipient_code');
    await observer.query('DELETE FROM authentication.actor WHERE actor_id=$1', [
      recipient,
    ]);
    const sqls: string[] = [];
    leases = make(
      wrap(async (sql, _values, run) => {
        sqls.push(sql);
        return run();
      }),
    );
    const cb = callbacks();
    cb.replay = (_caller, scope) =>
      Promise.resolve({
        status: 'replayed',
        value: scope.serialize({ version: 2 }),
      });
    const create = vi.fn();
    cb.create = create;
    expect((await leases.use(credential(), code(), clock, cb)).status).toBe(
      'authenticated',
    );
    expect(
      sqls.some((sql) => sql.includes('authentication.recipient_code')),
    ).toBe(false);
    expect(create).not.toHaveBeenCalled();
    expect(consume).not.toHaveBeenCalled();
  });
  it('preflight miss後の並行成功を、期限切れコードを拒否する前に再照合する', async () => {
    now = row.expiresAt;
    const cb = callbacks();
    let count = 0;
    cb.replay = (_caller, scope) =>
      Promise.resolve(
        ++count === 1
          ? { status: 'no-replay' }
          : { status: 'replayed', value: scope.serialize({ version: 2 }) },
      );
    expect((await leases.use(credential(), code(), clock, cb)).status).toBe(
      'authenticated',
    );
    expect(count).toBe(2);
    expect(consume).not.toHaveBeenCalled();
  });
  it('code missはRecord MAC鍵と新規GM処理を呼ばない', async () => {
    const verify = vi.spyOn(crypto, 'verifyRecord');
    const cb = callbacks();
    const create = vi.fn();
    cb.create = create;
    expect(
      await leases.use(
        credential(),
        RecipientCodeSecret.parse(Buffer.alloc(32, 32).toString('base64url'))!,
        clock,
        cb,
      ),
    ).toEqual({ status: 'unavailable-to-actor' });
    expect(verify).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    await unchanged();
  });
  it.each(['record-mac', 'actor-mac', 'epoch'] as const)(
    '%s改竄は固定unavailableと全rollback',
    async (kind) => {
      if (kind === 'record-mac')
        await observer.query(
          'UPDATE authentication.recipient_code SET state_mac=$1',
          [Buffer.alloc(32)],
        );
      if (kind === 'actor-mac')
        await observer.query(
          'UPDATE authentication.actor SET state_mac=$1 WHERE actor_id=$2',
          [Buffer.alloc(32), recipient],
        );
      if (kind === 'epoch')
        await observer.query(
          'UPDATE authentication.recipient_code SET epoch=$1',
          [randomUUID()],
        );
      expect(
        await leases.use(credential(), code(), clock, callbacks()),
      ).toEqual({
        status: 'unavailable',
      });
      await unchanged();
      expect(alerts).toHaveBeenCalledWith({
        code: 'RECIPIENT_CODE_LEASE_UNAVAILABLE',
      });
    },
  );
  it('serialize直前の期限等値はGM/コード/Session/Auditの途中保存を全rollbackする', async () => {
    const cb = callbacks();
    const original = cb.create.bind(cb);
    cb.create = async (...args) => {
      now = row.expiresAt;
      return original(...args);
    };
    expect(await leases.use(credential(), code(), clock, cb)).toEqual({
      status: 'unavailable',
    });
    await unchanged();
  });
  it('最後の認証Audit障害でも共通保存をrollbackする', async () => {
    leases = make(
      wrap(async (sql, values, run) => {
        if (
          sql.includes('INSERT INTO authentication.audit_event') &&
          values?.[3] === 'activity'
        )
          throw new Error('合成Audit障害');
        return run();
      }),
    );
    expect(await leases.use(credential(), code(), clock, callbacks())).toEqual({
      status: 'unavailable',
    });
    await unchanged();
  });
  it('SQL障害をGMが握り潰しても証跡/共通commitを認めない', async () => {
    const cb = callbacks();
    const original = cb.create.bind(cb);
    cb.create = async (...args) => {
      await gm
        .query(args[2], 'SELECT synthetic_missing_column')
        .catch(() => {});
      return original(...args);
    };
    expect(await leases.use(credential(), code(), clock, cb)).toEqual({
      status: 'unavailable',
    });
    await unchanged();
  });
  it('COMMIT応答喪失はunavailableで接続破棄、Callbackを再実行しない', async () => {
    let commits = 0;
    const releases: boolean[] = [];
    const wrapped = wrap(async (sql, _values, run) => {
      const value = await run();
      if (sql === 'COMMIT' && ++commits === 2)
        throw new Error('合成COMMIT応答喪失');
      return value;
    });
    leases = make({
      connect: async () => {
        const c = await wrapped.connect();
        return {
          ...c,
          release: (destroy?: boolean) => {
            releases.push(!!destroy);
            c.release(destroy);
          },
        };
      },
    });
    const cb = callbacks();
    const create = vi.fn(cb.create.bind(cb));
    cb.create = create;
    expect(await leases.use(credential(), code(), clock, cb)).toEqual({
      status: 'unavailable',
    });
    // 新しい照合接続を正常返却しても、結果不明だった元接続の破棄を保持する。
    expect(releases).toEqual([false, true, false]);
    expect(create).toHaveBeenCalledOnce();
    expect(
      (
        await observer.query<{ state: string }>(
          'SELECT state FROM authentication.recipient_code',
        )
      ).rows[0].state,
    ).toBe('consumed');
  });
  it.each([
    'code-expiry',
    'recipient-disable',
    'session-revoke',
    'lock-timeout',
  ] as const)('2接続: %sをLock待機後に再判定する', async (kind) => {
    const blocker = await pool.connect();
    const entered = deferred();
    let waiter = 0;
    try {
      await blocker.query('BEGIN');
      const blockerPid = (
        await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      await blocker.query(
        'SELECT * FROM authentication.actor WHERE actor_id=$1 FOR UPDATE',
        [recipient],
      );
      leases = make(
        wrap(async (sql, values, run, pid) => {
          if (
            sql.includes('authentication.actor WHERE') &&
            values?.[0] === recipient
          ) {
            waiter = pid;
            entered.resolve();
          }
          return run();
        }),
        kind === 'lock-timeout'
          ? {
              lockTimeoutMs: 100,
              statementTimeoutMs: 1000,
              transactionTimeoutMs: 5000,
            }
          : undefined,
      );
      const pending = leases.use(credential(), code(), clock, callbacks());
      await entered.promise;
      await waitBlocked(waiter, blockerPid);
      if (kind === 'code-expiry') now = row.expiresAt;
      if (kind === 'recipient-disable') {
        const actor = readStoredAuthenticationActor(
          (
            await blocker.query(
              'SELECT * FROM authentication.actor WHERE actor_id=$1',
              [recipient],
            )
          ).rows[0],
        );
        const disabled = {
          ...actor.row,
          state: 'disabled' as const,
          disabledAt: now,
          version: 2,
        };
        const mac = await digests.actorState({
          row: disabled,
          keyVersion: 'v1',
        });
        await blocker.query(
          "UPDATE authentication.actor SET state='disabled',disabled_at_ms=$1,version=2,state_mac=$2 WHERE actor_id=$3",
          [now, Buffer.from(mac.bytes), recipient],
        );
      }
      if (kind === 'session-revoke') {
        const session = readStoredAuthenticationSession(
          (
            await blocker.query(
              'SELECT * FROM authentication.session_record WHERE session_id=$1 FOR UPDATE',
              [ids.session],
            )
          ).rows[0],
        );
        const revoked = {
          ...session.row,
          state: 'revoked' as const,
          terminalAt: now,
          version: 2,
        };
        await updateAuthenticationRecord(
          blocker,
          revoked,
          await codec.seal({ row: revoked, secrets: { csrf: secret(11) } }),
          1,
        );
      }
      if (kind === 'lock-timeout') {
        expect(await pending).toEqual({ status: 'unavailable' });
        await blocker.query('ROLLBACK');
      } else {
        await blocker.query('COMMIT');
        expect(await pending).toEqual({
          status:
            kind === 'session-revoke'
              ? 'unauthenticated'
              : 'unavailable-to-actor',
        });
      }
      expect(consume).not.toHaveBeenCalled();
      expect(
        (await observer.query(`SELECT * FROM ${schema}.synthetic_write`)).rows,
      ).toEqual([]);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
  });
  it('Actor Lock後にhintの宛先が変わっても追加Actorを後付けLockしない', async () => {
    let changed = false;
    const actors: string[] = [];
    leases = make(
      wrap(async (sql, values, run) => {
        if (sql.includes('authentication.actor WHERE'))
          actors.push(String(values?.[0]));
        if (
          !changed &&
          sql.includes('authentication.recipient_code WHERE') &&
          !sql.includes('FOR UPDATE')
        ) {
          const result = await run();
          if (actors.length > 1) {
            changed = true;
            return {
              ...result,
              rows: result.rows.map((r: unknown) => ({
                ...authenticationDatabaseRow(r),
                recipient_actor_id: caller,
              })),
            };
          }
          return result;
        }
        return run();
      }),
    );
    expect(await leases.use(credential(), code(), clock, callbacks())).toEqual({
      status: 'unavailable',
    });
    // preflight / 複合leaseの昇順Actor / rollback後caller-only照合。
    expect(actors).toEqual([caller, recipient, caller, caller]);
    await unchanged();
  });
  it.each(['cancel', 'transaction-timeout'] as const)(
    '%sはCallback待機中も接続を破棄し遅延queryを拒否する',
    async (kind) => {
      const entered = deferred();
      const resume = deferred();
      const control = new AbortController();
      let late: Promise<QueryResult> | undefined;
      leases = make(
        wrap(async (_sql, _values, run) => run()),
        {
          lockTimeoutMs: 500,
          statementTimeoutMs: 1000,
          transactionTimeoutMs: kind === 'transaction-timeout' ? 100 : 5000,
        },
      );
      const pending = leases.withActor(
        credential(),
        'recipient-code-issue',
        clock,
        async (_actor, scope) => {
          await scopes.scopes.participants.query(
            scope,
            `INSERT INTO ${schema}.synthetic_write (label) VALUES ($1)`,
            ['before-cancel'],
          );
          entered.resolve();
          await resume.promise;
          late = scopes.scopes.participants.query(scope, 'SELECT 1');
          await late.catch(() => {});
          return scope.serialize(null);
        },
        control.signal,
      );
      await entered.promise;
      if (kind === 'cancel') control.abort();
      expect(await pending).toEqual({ status: 'unavailable' });
      resume.resolve();
      await new Promise((done) => setTimeout(done, 30));
      await expect(late).rejects.toThrow();
      await unchanged();
    },
  );

  describe('lease内のCSRF照合 #330', () => {
    const otherCsrf = secret(12);
    const audits = async () =>
      (
        await observer.query<{
          action: string;
          decision: string;
          reason: string;
        }>('SELECT action, decision, reason FROM authentication.audit_event')
      ).rows
        .map((r) => `${r.action}/${r.decision}/${r.reason}`)
        .sort();
    const sessionState = async () =>
      (
        await observer.query<{ version: string; idle: string }>(
          'SELECT version, idle_expires_at_ms AS idle FROM authentication.session_record',
        )
      ).rows[0];
    // 実Poolの手前で接続数と実行SQLを数える。CSRF照合前のDB到達を観測する。
    const traced = () => {
      const trace = { connects: 0, statements: [] as string[] };
      const inner = wrap(async (sql, _values, run) => {
        trace.statements.push(sql);
        return run();
      });
      leases = make({
        connect: () => {
          trace.connects += 1;
          return inner.connect();
        },
      });
      return trace;
    };
    // 別接続でSession束縛CSRFだけを差し替える（ログイン状態の更新を模す）。
    const rotateCsrf = async (csrf: string) => {
      const stored = readStoredAuthenticationSession(
        (
          await observer.query(
            'SELECT * FROM authentication.session_record WHERE session_id=$1',
            [ids.session],
          )
        ).rows[0],
      );
      const rotated = { ...stored.row, version: stored.row.version + 1 };
      await updateAuthenticationRecord(
        observer,
        rotated,
        await codec.seal({ row: rotated, secrets: { csrf } }),
        stored.row.version,
      );
    };

    it('withActorは不一致ならCallback・idle延長をせず、deny Auditだけをcommitする', async () => {
      const trace = traced();
      const callback = vi.fn(
        (
          _actor: unknown,
          scope: { serialize(v: unknown): AuthenticationSerializedValue },
        ) => Promise.resolve(scope.serialize(null)),
      );
      const before = await sessionState();
      expect(
        await leases.withActor(
          credential(otherCsrf),
          'recipient-code-issue',
          clock,
          callback,
        ),
      ).toEqual({ status: 'csrf-rejected' });
      expect(callback).not.toHaveBeenCalled();
      expect(trace.statements.filter((sql) => sql === 'COMMIT')).toHaveLength(
        1,
      );
      expect(await sessionState()).toEqual(before);
      expect(await audits()).toEqual(['activity/deny/csrf-invalid']);
      expect(alerts).not.toHaveBeenCalled();
      await unchanged();
    });

    it('CSRF Tokenのないhandleは、DBを開かずに変更系の入口（withActorとuse）で拒否する', async () => {
      const trace = traced();
      const callback = vi.fn();
      const cb = callbacks();
      const replay = vi.spyOn(cb, 'replay');
      expect(
        await leases.withActor(
          credential(null),
          'recipient-code-issue',
          clock,
          callback,
        ),
      ).toEqual({ status: 'csrf-rejected' });
      expect(await leases.use(credential(null), code(), clock, cb)).toEqual({
        status: 'csrf-rejected',
      });
      expect(callback).not.toHaveBeenCalled();
      expect(replay).not.toHaveBeenCalled();
      expect(trace.connects).toBe(0);
      expect(await audits()).toEqual([]);
      expect(alerts).not.toHaveBeenCalled();
      await unchanged();
    });

    it('CSRFは有効Sessionの確認後に照合し、無効Sessionは従来どおり未認証にする', async () => {
      const unknown = SessionCredential.parse(secret(40), otherCsrf)!;
      expect(
        await leases.withActor(unknown, 'recipient-code-issue', clock, () =>
          Promise.reject(new Error('呼ばない')),
        ),
      ).toEqual({ status: 'unauthenticated' });
      expect(await audits()).toEqual(['activity/deny/restart-required']);
      expect(alerts).not.toHaveBeenCalled();
    });

    it('存在するが無効になったSessionでは、CSRFが不一致でもCSRF拒否より未認証を先に判定する', async () => {
      now = 86400000; // idle期限の等値で無効
      const trace = traced();
      const callback = vi.fn();
      const cb = callbacks();
      const replay = vi.spyOn(cb, 'replay');
      expect(
        await leases.withActor(
          credential(otherCsrf),
          'recipient-code-issue',
          clock,
          callback,
        ),
      ).toEqual({ status: 'unauthenticated' });
      expect(
        await leases.use(credential(otherCsrf), code(), clock, cb),
      ).toEqual({ status: 'unauthenticated' });
      expect(callback).not.toHaveBeenCalled();
      expect(replay).not.toHaveBeenCalled();
      expect(trace.connects).toBe(2);
      expect(await audits()).toEqual([
        'activity/deny/restart-required',
        'activity/deny/restart-required',
      ]);
      expect(await sessionState()).toEqual({ version: '1', idle: '86400000' });
      expect(alerts).not.toHaveBeenCalled();
    });

    it('useはpreflightで不一致なら再送照合・コード検索・新規leaseを行わない', async () => {
      const trace = traced();
      const cb = callbacks();
      const replay = vi.spyOn(cb, 'replay');
      const create = vi.spyOn(cb, 'create');
      const lookup = vi.spyOn(crypto, 'lookup');
      expect(
        await leases.use(credential(otherCsrf), code(), clock, cb),
      ).toEqual({ status: 'csrf-rejected' });
      expect(replay).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();
      expect(
        trace.statements.filter((sql) => sql.startsWith('BEGIN')),
      ).toHaveLength(1);
      expect(
        trace.statements.some((sql) =>
          sql.includes('authentication.recipient_code'),
        ),
      ).toBe(false);
      expect(consume).not.toHaveBeenCalled();
      expect(await audits()).toEqual(['activity/deny/csrf-invalid']);
      expect(alerts).not.toHaveBeenCalled();
      await unchanged();
    });

    it('useはcreateのleaseで不一致なら消費・GM保存・idle延長をしない', async () => {
      let commits = 0;
      const inner = wrap(async (sql, _values, run) => {
        const value = await run();
        // preflightのcommit後、create leaseの前にSession束縛CSRFが変わる。
        if (sql === 'COMMIT' && ++commits === 1) await rotateCsrf(otherCsrf);
        return value;
      });
      leases = make(inner);
      const cb = callbacks();
      const replay = vi.spyOn(cb, 'replay');
      const create = vi.spyOn(cb, 'create');
      expect(await leases.use(credential(), code(), clock, cb)).toEqual({
        status: 'csrf-rejected',
      });
      expect(replay).toHaveBeenCalledOnce();
      expect(create).not.toHaveBeenCalled();
      expect(consume).not.toHaveBeenCalled();
      expect(commits).toBe(2);
      // 版2は差し替えた本Testの更新。create leaseはidleを延長していない。
      expect(await sessionState()).toEqual({ version: '2', idle: '86400000' });
      expect(
        (
          await observer.query(
            'SELECT state, record_version FROM authentication.recipient_code',
          )
        ).rows,
      ).toEqual([{ state: 'issued', record_version: '1' }]);
      expect(
        (await observer.query(`SELECT * FROM ${schema}.synthetic_write`)).rows,
      ).toEqual([]);
      expect(await audits()).toEqual([
        'activity/deny/csrf-invalid',
        'inspect/allow/success',
      ]);
      expect(alerts).not.toHaveBeenCalled();
    });

    it('回復のleaseでの不一致は再送照合をせず、元の結果不明を上書きしない', async () => {
      let commits = 0;
      const releases: boolean[] = [];
      const inner = wrap(async (sql, _values, run) => {
        const value = await run();
        if (sql === 'COMMIT' && ++commits === 2) {
          // create leaseのcommit応答を失い、回復の前にSession束縛CSRFが変わる。
          await rotateCsrf(otherCsrf);
          throw new Error('合成COMMIT応答喪失');
        }
        return value;
      });
      leases = make({
        connect: async () => {
          const c = await inner.connect();
          return {
            ...c,
            release: (destroy?: boolean) => {
              releases.push(!!destroy);
              c.release(destroy);
            },
          };
        },
      });
      const cb = callbacks();
      const saved = {
        status: 'replayed' as const,
        value: 'synthetic-replay' as unknown as AuthenticationSerializedValue,
      };
      // 回復で再送照合まで進めば成功を返してしまう合成。CSRFで止まることを確かめる。
      const replay = vi
        .spyOn(cb, 'replay')
        .mockResolvedValueOnce({ status: 'no-replay' })
        .mockResolvedValueOnce({ status: 'no-replay' })
        .mockResolvedValue(saved);
      expect(await leases.use(credential(), code(), clock, cb)).toEqual({
        status: 'unavailable',
      });
      expect(replay).toHaveBeenCalledTimes(2);
      expect(releases).toEqual([false, true, false]);
      expect(commits).toBe(3);
      expect(await audits()).toEqual([
        'activity/allow/success',
        'activity/deny/csrf-invalid',
        'inspect/allow/success',
      ]);
      // 元の結果不明に対するAlertだけで、CSRF拒否はAlertを足さない。
      expect(alerts).toHaveBeenCalledOnce();
    });

    it('状態確認はCSRF Tokenを照合せず、Tokenがなくてもidleを延長しない', async () => {
      for (const given of [credential(null), credential(otherCsrf)]) {
        const result = await leases.inspectActor(
          given,
          'recipient-code-inspect',
          clock,
          (_actor, scope) =>
            Promise.resolve(scope.serialize('synthetic-status')),
        );
        expect(result.status).toBe('authenticated');
      }
      expect(await sessionState()).toEqual({ version: '1', idle: '86400000' });
      expect(await audits()).toEqual([
        'inspect/allow/success',
        'inspect/allow/success',
      ]);
      expect(alerts).not.toHaveBeenCalled();
    });

    it('本物でないhandleはDBを開かずunavailableにする', async () => {
      const trace = traced();
      const fake = Object.create(
        SessionCredential.prototype,
      ) as SessionCredential;
      expect(
        await leases.withActor(fake, 'recipient-code-issue', clock, () =>
          Promise.reject(new Error('呼ばない')),
        ),
      ).toEqual({ status: 'unavailable' });
      expect(
        await leases.inspectActor(fake, 'recipient-code-inspect', clock, () =>
          Promise.reject(new Error('呼ばない')),
        ),
      ).toEqual({ status: 'unavailable' });
      expect(await leases.use(fake, code(), clock, callbacks())).toEqual({
        status: 'unavailable',
      });
      expect(trace.connects).toBe(0);
      await unchanged();
    });
  });

  describe('lease内の招待Rate予約 #332', () => {
    const otherCsrf = secret(12);
    const rateTimeSql =
      'SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS now_ms';
    // Rateはleaseと別のPoolから接続する（leaseが接続を持ったまま予約するため）。DB時刻は固定する。
    const ratePool = new Pool({ connectionString: url, max: 2 });
    const rateConnections: AuthenticationConnectionPool = {
      connect: async () => {
        const client = await ratePool.connect();
        return {
          query: (sql: string, values?: unknown[]) =>
            sql === rateTimeSql
              ? Promise.resolve({
                  rows: [{ now_ms: '1000000' }],
                  rowCount: 1,
                  command: 'SELECT',
                  oid: 0,
                  fields: [],
                })
              : client.query(sql, values),
          release: (destroy?: boolean) => client.release(destroy),
        };
      },
    };
    let rate: ReturnType<typeof createPostgresInvitationRate>;
    const reserved: string[] = [];
    // 実Rateへ委譲しつつ、呼出しの順と予約したActorを記録する。
    const recorded = (order: string[]): InvitationRate => ({
      reserve: (operation, actorSubject, signal) => {
        order.push('reserve');
        reserved.push(`${operation}/${actorSubject}`);
        return rate.reserve(operation, actorSubject, signal);
      },
    });
    const windows = async () =>
      (
        await observer.query<{
          operation: string;
          kind: string;
          count: string;
        }>(
          'SELECT operation, kind, count::text FROM authentication_http.invitation_rate_window ORDER BY operation, kind',
        )
      ).rows.map((r) => `${r.operation}/${r.kind}/${r.count}`);
    const audits = async () =>
      (
        await observer.query<{
          action: string;
          decision: string;
          reason: string;
        }>('SELECT action, decision, reason FROM authentication.audit_event')
      ).rows
        .map((r) => `${r.action}/${r.decision}/${r.reason}`)
        .sort();
    const sessionState = async () =>
      (
        await observer.query<{ version: string; idle: string }>(
          'SELECT version, idle_expires_at_ms AS idle FROM authentication.session_record',
        )
      ).rows[0];
    const serialized = vi.fn(
      (
        _actor: unknown,
        scope: { serialize(v: unknown): AuthenticationSerializedValue },
      ) => Promise.resolve(scope.serialize(null)),
    );
    const replayed = (
      cb: RecipientCodeUseCallbacks<AuthenticationSerializedValue>,
    ) =>
      vi.spyOn(cb, 'replay').mockImplementation((_caller, scope) =>
        Promise.resolve({
          status: 'replayed',
          value: scope.serialize({ groupId: 'synthetic-group' }),
        }),
      );

    beforeEach(async () => {
      await observer.query(
        'TRUNCATE authentication_http.invitation_rate_window, authentication_http.invitation_rate_policy',
      );
      rate = createPostgresInvitationRate({
        pool: rateConnections,
        key: Buffer.alloc(32, 33),
        keyVersion: 'v1',
        namespace: 'synthetic-332',
        limits: {
          lockTimeoutMs: 1000,
          statementTimeoutMs: 2000,
          transactionTimeoutMs: 5000,
        },
      });
      await rate.initialize();
      reserved.length = 0;
      serialized.mockClear();
      leases = make(pool, undefined, recorded([]));
    });
    afterAll(async () => {
      await ratePool.end();
    });

    it('未認証・CSRF不一致・Tokenなしでは予約せず、一致したらCSRF照合の後・Callbackの前にcallerの予算を予約する', async () => {
      const order: string[] = [];
      leases = make(pool, undefined, recorded(order));
      const unknown = SessionCredential.parse(secret(40), secret(11))!;
      const cb = callbacks();
      const replay = vi.spyOn(cb, 'replay');
      expect(
        await leases.withActor(
          credential(otherCsrf),
          'recipient-code-issue',
          clock,
          serialized,
        ),
      ).toEqual({ status: 'csrf-rejected' });
      expect(
        await leases.withActor(
          credential(null),
          'recipient-code-revoke',
          clock,
          serialized,
        ),
      ).toEqual({ status: 'csrf-rejected' });
      expect(
        await leases.withActor(
          unknown,
          'recipient-code-issue',
          clock,
          serialized,
        ),
      ).toEqual({ status: 'unauthenticated' });
      expect(
        await leases.inspectActor(
          unknown,
          'recipient-code-inspect',
          clock,
          serialized,
        ),
      ).toEqual({ status: 'unauthenticated' });
      expect(
        await leases.use(credential(otherCsrf), code(), clock, cb),
      ).toEqual({ status: 'csrf-rejected' });
      expect(await leases.use(credential(null), code(), clock, cb)).toEqual({
        status: 'csrf-rejected',
      });
      expect(order).toEqual([]);
      expect(replay).not.toHaveBeenCalled();
      expect(serialized).not.toHaveBeenCalled();
      expect(await windows()).toEqual([]);
      const ordered = vi.fn(
        (
          _actor: unknown,
          scope: { serialize(v: unknown): AuthenticationSerializedValue },
        ) => {
          order.push('callback');
          return Promise.resolve(scope.serialize(null));
        },
      );
      expect(
        (
          await leases.withActor(
            credential(),
            'recipient-code-issue',
            clock,
            ordered,
          )
        ).status,
      ).toBe('authenticated');
      expect(order).toEqual(['reserve', 'callback']);
      expect(reserved).toEqual([`recipient-code-issue/${caller}`]);
      expect(await windows()).toEqual([
        'recipient-code-issue/actor/1',
        'recipient-code-issue/global/1',
      ]);
    });

    it('発行・取消・状態確認は別の予算で、超過ではCallback・idle延長・Auditをしない', async () => {
      for (let n = 0; n < 3; n++)
        expect(
          (
            await leases.withActor(
              credential(),
              'recipient-code-issue',
              clock,
              serialized,
            )
          ).status,
        ).toBe('authenticated');
      const before = { session: await sessionState(), audits: await audits() };
      serialized.mockClear();
      expect(
        await leases.withActor(
          credential(),
          'recipient-code-issue',
          clock,
          serialized,
        ),
      ).toEqual({ status: 'rate-limited' });
      expect(serialized).not.toHaveBeenCalled();
      expect(await sessionState()).toEqual(before.session);
      expect(await audits()).toEqual(before.audits);
      expect(
        (
          await leases.withActor(
            credential(),
            'recipient-code-revoke',
            clock,
            serialized,
          )
        ).status,
      ).toBe('authenticated');
      for (let n = 0; n < 30; n++)
        expect(
          (
            await leases.inspectActor(
              credential(),
              'recipient-code-inspect',
              clock,
              serialized,
            )
          ).status,
        ).toBe('authenticated');
      const inspected = {
        session: await sessionState(),
        audits: await audits(),
      };
      serialized.mockClear();
      expect(
        await leases.inspectActor(
          credential(null),
          'recipient-code-inspect',
          clock,
          serialized,
        ),
      ).toEqual({ status: 'rate-limited' });
      expect(serialized).not.toHaveBeenCalled();
      expect(await sessionState()).toEqual(inspected.session);
      expect(await audits()).toEqual(inspected.audits);
      expect(await windows()).toEqual([
        'recipient-code-inspect/actor/31',
        'recipient-code-inspect/global/31',
        'recipient-code-issue/actor/4',
        'recipient-code-issue/global/4',
        'recipient-code-revoke/actor/1',
        'recipient-code-revoke/global/1',
      ]);
      expect(alerts).not.toHaveBeenCalled();
    });

    it('状態確認leaseの予約なし（null）は内部の拒否Audit用で、予算を消費しない', async () => {
      for (let n = 0; n < 31; n++)
        expect(
          (await leases.inspectActor(credential(), null, clock, serialized))
            .status,
        ).toBe('authenticated');
      expect(reserved).toEqual([]);
      expect(await windows()).toEqual([]);
    });

    it('予約の障害はleaseの障害で、Callback・再送照合・idle延長・Auditをせず、Alertを出す', async () => {
      await observer.query(
        'TRUNCATE authentication_http.invitation_rate_policy',
      );
      const cb = callbacks();
      const replay = vi.spyOn(cb, 'replay');
      const create = vi.spyOn(cb, 'create');
      const before = { session: await sessionState(), audits: await audits() };
      expect(
        await leases.withActor(
          credential(),
          'recipient-code-issue',
          clock,
          serialized,
        ),
      ).toEqual({ status: 'unavailable' });
      expect(
        await leases.inspectActor(
          credential(),
          'recipient-code-inspect',
          clock,
          serialized,
        ),
      ).toEqual({ status: 'unavailable' });
      expect(await leases.use(credential(), code(), clock, cb)).toEqual({
        status: 'unavailable',
      });
      expect(serialized).not.toHaveBeenCalled();
      expect(replay).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(await sessionState()).toEqual(before.session);
      expect(await audits()).toEqual(before.audits);
      expect(alerts).toHaveBeenCalledTimes(3);
      expect(await windows()).toEqual([]);
      await unchanged();
    });

    it('useは1つ目のleaseで1回だけ予約し、create・回復のleaseでは予約しない', async () => {
      expect(
        (await leases.use(credential(), code(), clock, callbacks())).status,
      ).toBe('authenticated');
      expect(reserved).toEqual([`recipient-code-use/${caller}`]);
      expect(await windows()).toEqual([
        'recipient-code-use/actor/1',
        'recipient-code-use/global/1',
      ]);
    });

    it('createが結果不明になり回復のleaseへ進んでも、予約は1回だけ', async () => {
      const begins: string[] = [];
      const inner = wrap(async (sql, _values, run) => {
        if (sql.startsWith('BEGIN')) begins.push(sql);
        return run();
      });
      leases = make(inner, undefined, recorded([]));
      const cb = callbacks();
      vi.spyOn(cb, 'create').mockRejectedValue(new Error('合成create障害'));
      const replay = vi.spyOn(cb, 'replay');
      expect(await leases.use(credential(), code(), clock, cb)).toEqual({
        status: 'unavailable',
      });
      // preflight・create・回復の3つのleaseを開き、再送照合はpreflightと回復とcreate冒頭の3回。
      expect(begins).toHaveLength(3);
      expect(replay).toHaveBeenCalledTimes(3);
      expect(reserved).toEqual([`recipient-code-use/${caller}`]);
      expect(await windows()).toEqual([
        'recipient-code-use/actor/1',
        'recipient-code-use/global/1',
      ]);
      await unchanged();
    });

    it('成功再送がhitしても予算を消費し、超過ではcreateのleaseを開かずコードを消費しない', async () => {
      const cb = callbacks();
      const replay = replayed(cb);
      const create = vi.spyOn(cb, 'create');
      for (let n = 0; n < 10; n++)
        expect((await leases.use(credential(), code(), clock, cb)).status).toBe(
          'authenticated',
        );
      expect(replay).toHaveBeenCalledTimes(10);
      expect(await windows()).toEqual([
        'recipient-code-use/actor/10',
        'recipient-code-use/global/10',
      ]);
      const begins: string[] = [];
      leases = make(
        wrap(async (sql, _values, run) => {
          if (sql.startsWith('BEGIN')) begins.push(sql);
          return run();
        }),
        undefined,
        recorded([]),
      );
      const auditsBefore = await audits();
      expect(await leases.use(credential(), code(), clock, cb)).toEqual({
        status: 'rate-limited',
      });
      expect(begins).toHaveLength(1);
      expect(replay).toHaveBeenCalledTimes(10);
      expect(create).not.toHaveBeenCalled();
      expect(consume).not.toHaveBeenCalled();
      expect(await audits()).toEqual(auditsBefore);
      expect(alerts).not.toHaveBeenCalled();
      await unchanged();
    });
  });

  describe('コード入力の型付き拒否と照合不一致 #333', () => {
    const denied = 'recipient-code-consume/deny/restart-required';
    const audits = async () =>
      (
        await observer.query<{
          action: string;
          decision: string;
          reason: string;
        }>('SELECT action, decision, reason FROM authentication.audit_event')
      ).rows
        .map((r) => `${r.action}/${r.decision}/${r.reason}`)
        .sort();
    // 拒否Auditは#240のStoreと同じ形で、Actor仮名だけを持つ（Session・コード・Attemptの仮名を持たない）。
    const deniedSubjects = async () => {
      const rows = (
        await observer.query<{
          actor: Buffer | null;
          session: Buffer | null;
          code: Buffer | null;
          attempt: Buffer | null;
        }>(
          "SELECT actor_digest AS actor, session_digest AS session, code_digest AS code, attempt_digest AS attempt FROM authentication.audit_event WHERE action='recipient-code-consume'",
        )
      ).rows;
      const callers = (
        await observer.query<{ actor: Buffer }>(
          "SELECT DISTINCT actor_digest AS actor FROM authentication.audit_event WHERE action='inspect'",
        )
      ).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        session: null,
        code: null,
        attempt: null,
      });
      expect(callers).toHaveLength(1);
      expect(rows[0].actor).toEqual(callers[0].actor);
    };
    // コード・業務・Sessionの版に加え、拒否がidleを延長しないことも確かめる。
    const untouched = async () => {
      await unchanged();
      expect(
        (
          await observer.query<{ idle: string }>(
            'SELECT idle_expires_at_ms AS idle FROM authentication.session_record',
          )
        ).rows,
      ).toEqual([{ idle: '86400000' }]);
      expect(consume).not.toHaveBeenCalled();
    };
    const traced = () => {
      const trace = { begins: 0, commits: 0 };
      leases = make(
        wrap(async (sql, _values, run) => {
          if (sql.startsWith('BEGIN')) trace.begins += 1;
          if (sql === 'COMMIT') trace.commits += 1;
          return run();
        }),
      );
      return trace;
    };
    // 実GMと同じく、業務計画の前にGroupを読取Lockして判定する合成。
    const lockGroup = (scope: AuthenticationTransactionScope) =>
      gm.query(
        scope,
        `SELECT * FROM ${schema}.synthetic_key_state WHERE id = 1 FOR UPDATE`,
      );

    it.each([
      {
        at: 'preflight',
        replays: ['operation-mismatch'] as const,
        begins: 1,
        inspects: 1,
      },
      {
        at: 'createのlease冒頭',
        replays: ['no-replay', 'operation-mismatch'] as const,
        begins: 2,
        inspects: 2,
      },
      {
        at: '期限切れコードの拒否時',
        replays: ['no-replay', 'no-replay', 'operation-mismatch'] as const,
        begins: 2,
        inspects: 2,
        code: 'expired',
      },
      {
        at: '不在コードの拒否時',
        replays: ['no-replay', 'no-replay', 'operation-mismatch'] as const,
        begins: 2,
        inspects: 2,
        code: 'missing',
      },
      {
        at: '回復',
        replays: ['no-replay', 'no-replay', 'operation-mismatch'] as const,
        begins: 3,
        inspects: 2,
        failCreate: true,
      },
    ])(
      '$atの照合不一致はoperation-mismatchを返し、業務・idle延長をせず拒否Auditだけをcommitする',
      async ({ replays, begins, inspects, code: kind, failCreate }) => {
        const trace = traced();
        if (kind === 'expired') now = row.expiresAt;
        const cb = callbacks();
        const replay = vi.spyOn(cb, 'replay');
        for (const status of replays) replay.mockResolvedValueOnce({ status });
        replay.mockRejectedValue(new Error('想定外の再送照合'));
        const create = vi.spyOn(cb, 'create');
        if (failCreate) create.mockRejectedValue(new Error('合成create障害'));
        const secret =
          kind === 'missing'
            ? RecipientCodeSecret.parse(
                Buffer.alloc(32, 32).toString('base64url'),
              )!
            : code();
        expect(await leases.use(credential(), secret, clock, cb)).toEqual({
          status: 'operation-mismatch',
        });
        expect(replay).toHaveBeenCalledTimes(replays.length);
        expect(create).toHaveBeenCalledTimes(failCreate ? 1 : 0);
        expect(trace.begins).toBe(begins);
        // 失敗したcreateのleaseだけがcommitしない。
        expect(trace.commits).toBe(failCreate ? begins - 1 : begins);
        expect(await audits()).toEqual([
          ...Array<string>(inspects).fill('inspect/allow/success'),
          denied,
        ]);
        await deniedSubjects();
        // 予算はpreflightの1回だけ。照合不一致でも返金しない。
        expect(reservations).toEqual([['recipient-code-use', caller]]);
        // 回復の型付けは元の結果不明のAlertを取り消さない。照合不一致自体はAlertを出さない。
        expect(alerts).toHaveBeenCalledTimes(failCreate ? 1 : 0);
        await untouched();
      },
    );

    it.each(['conflict', 'unavailable-to-actor'] as const)(
      'createの型付き拒否%sは消費権を手放し、業務を書かずに拒否Auditだけをcommitする',
      async (status) => {
        const trace = traced();
        const cb = callbacks();
        const replay = vi.spyOn(cb, 'replay');
        const create = vi
          .spyOn(cb, 'create')
          .mockImplementation(async (_facts, _handle, scope) => {
            await lockGroup(scope);
            return { status };
          });
        expect(await leases.use(credential(), code(), clock, cb)).toEqual({
          status,
        });
        expect(create).toHaveBeenCalledOnce();
        // 回復のleaseへ進まない。
        expect(replay).toHaveBeenCalledTimes(2);
        expect(trace).toEqual({ begins: 2, commits: 2 });
        expect(await audits()).toEqual([
          'inspect/allow/success',
          'inspect/allow/success',
          denied,
        ]);
        await deniedSubjects();
        expect(reservations).toEqual([['recipient-code-use', caller]]);
        expect(alerts).not.toHaveBeenCalled();
        await untouched();
      },
    );

    it.each(['preflightの照合不一致', 'createの型付き拒否'] as const)(
      '%sで拒否Auditの保存に失敗すれば、そのleaseを全rollbackしunavailableにする',
      async (at) => {
        leases = make(
          wrap(async (sql, values, run) => {
            if (
              sql.includes('INSERT INTO authentication.audit_event') &&
              values?.[3] === 'recipient-code-consume'
            )
              throw new Error('合成拒否Audit障害');
            return run();
          }),
        );
        const cb = callbacks();
        if (at === 'preflightの照合不一致')
          vi.spyOn(cb, 'replay').mockResolvedValueOnce({
            status: 'operation-mismatch',
          });
        else
          vi.spyOn(cb, 'create').mockImplementation(
            async (_facts, _handle, scope) => {
              await lockGroup(scope);
              return { status: 'conflict' as const };
            },
          );
        expect(await leases.use(credential(), code(), clock, cb)).toEqual({
          status: 'unavailable',
        });
        // 拒否Auditも、同じleaseのSession確認Auditも残らない（fail closed）。
        expect(await audits()).not.toContain(denied);
        expect(await audits()).toEqual(
          at === 'preflightの照合不一致'
            ? []
            : ['inspect/allow/success', 'inspect/allow/success'],
        );
        expect(alerts).toHaveBeenCalled();
        await untouched();
      },
    );

    it('拒否の判定時にコードが失効していれば、conflictでなく存在非開示のunavailable-to-actorにする', async () => {
      const cb = callbacks();
      vi.spyOn(cb, 'create').mockImplementation(
        async (_facts, _handle, scope) => {
          await lockGroup(scope);
          // Group Lockの待機中にコードの期限を迎える。Sessionはまだ有効。
          now = row.expiresAt;
          return { status: 'conflict' as const };
        },
      );
      expect(await leases.use(credential(), code(), clock, cb)).toEqual({
        status: 'unavailable-to-actor',
      });
      expect(await audits()).toEqual([
        'inspect/allow/success',
        'inspect/allow/success',
        denied,
      ]);
      await deniedSubjects();
      expect(alerts).not.toHaveBeenCalled();
      await untouched();
    });

    it.each(['業務計画', 'GM業務DML', 'コード消費'] as const)(
      '%sの後に返した拒否はcommitせず、全rollbackのunavailableにする',
      async (after) => {
        const cb = callbacks();
        const replay = vi.spyOn(cb, 'replay');
        vi.spyOn(cb, 'create').mockImplementation(
          async (facts, handle, scope) => {
            const binding = {
              codeId: facts.codeId,
              recipientActorId: facts.recipientActorId,
              operationId,
              value: scope.serialize({ groupId: 'synthetic-group' }),
            };
            gm.beginPlan(scope, handle, binding);
            if (after !== '業務計画')
              await gm.query(
                scope,
                `INSERT INTO ${schema}.synthetic_write (label) VALUES ($1)`,
                ['synthetic-gm'],
              );
            if (after === 'コード消費')
              await scope.consume(handle, gm.attest(scope, handle, binding));
            return { status: 'conflict' as const };
          },
        );
        expect(await leases.use(credential(), code(), clock, cb)).toEqual({
          status: 'unavailable',
        });
        // 回復の読取は別内容を見つけないので、元の結果不明を返す。
        expect(replay).toHaveBeenCalledTimes(3);
        expect(await audits()).toEqual([
          'inspect/allow/success',
          'inspect/allow/success',
        ]);
        expect(alerts).toHaveBeenCalledOnce();
        expect(consume).toHaveBeenCalledTimes(after === 'コード消費' ? 1 : 0);
        consume.mockClear();
        await untouched();
      },
    );

    // accessorは値を読まずに外す。getterの副作用で拒否を偽装させない。
    const getter = vi.fn(() => 'conflict');
    const shapes: [string, () => unknown][] = [
      ['余分なkey', () => ({ status: 'conflict', reason: 'synthetic' })],
      ['未知のstatus', () => ({ status: 'not-found' })],
      [
        'accessor',
        () =>
          Object.defineProperty({}, 'status', {
            get: getter,
            enumerable: true,
          }),
      ],
      [
        '別prototype',
        () =>
          Object.assign(Object.create({ kind: 'synthetic' }) as object, {
            status: 'conflict',
          }),
      ],
      ['Symbol key', () => ({ status: 'conflict', [Symbol('synthetic')]: 1 })],
      ['文字列', () => 'conflict'],
      ['null', () => null],
    ];
    it.each(shapes)(
      '形の不正な拒否（%s）は型付けせず、全rollbackのunavailableにする',
      async (_kind, shape) => {
        const cb = callbacks();
        const replay = vi.spyOn(cb, 'replay');
        vi.spyOn(cb, 'create').mockImplementation(
          async (_facts, _handle, scope) => {
            await lockGroup(scope);
            return shape() as { status: 'conflict' };
          },
        );
        expect(await leases.use(credential(), code(), clock, cb)).toEqual({
          status: 'unavailable',
        });
        expect(replay).toHaveBeenCalledTimes(3);
        expect(await audits()).toEqual([
          'inspect/allow/success',
          'inspect/allow/success',
        ]);
        expect(alerts).toHaveBeenCalledOnce();
        expect(getter).not.toHaveBeenCalled();
        await untouched();
      },
    );

    it.each(['preflight', '回復'] as const)(
      '%sの再送照合の障害（proof鍵など）は照合不一致として型付けしない',
      async (at) => {
        const cb = callbacks();
        const replay = vi.spyOn(cb, 'replay');
        if (at === '回復') {
          replay
            .mockResolvedValueOnce({ status: 'no-replay' })
            .mockResolvedValueOnce({ status: 'no-replay' });
          vi.spyOn(cb, 'create').mockRejectedValue(new Error('合成create障害'));
        }
        replay.mockRejectedValue(new Error('合成proof鍵障害'));
        expect(await leases.use(credential(), code(), clock, cb)).toEqual({
          status: 'unavailable',
        });
        expect(await audits()).toEqual(
          at === 'preflight' ? [] : ['inspect/allow/success'],
        );
        expect(alerts).toHaveBeenCalledTimes(at === 'preflight' ? 1 : 2);
        await untouched();
      },
    );
  });
});
