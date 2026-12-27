import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import type { AuthenticationDevelopmentKeys } from '../dev/authentication-development-keys.js';
import {
  developmentMigrationFiles,
  migrateAuthenticationDevelopmentDatabase,
} from '../dev/authentication-development-migrations.js';
import { openAuthenticationDevelopmentRuntime } from '../dev/authentication-development-runtime.js';
import { createAuthenticationDevelopmentServer } from '../dev/authentication-development-server.js';
import type { GroupManagementDevelopmentKeys } from '../dev/group-management-development-keys.js';
import { GroupCommandService } from '../src/group-management/application/group-command-service.js';
import { actorAccessIndexDigestInput } from '../src/group-management/application/group-policy-digest.js';
import { ActorSubject, GroupId } from '../src/group-management/domain/group.js';
import { applySqlMigrations } from '../src/group-management/infrastructure/postgres/sql-migration.js';
import { GoogleIdTokenVerifier } from '../src/shared/infrastructure/authentication/google-id-token-verifier.js';

// 開発Runtimeが生成した使い捨て鍵を観測する。Provider自体は実物のまま使う。
const created = vi.hoisted(() => ({
  authenticationKeys: [] as AuthenticationDevelopmentKeys[],
  groupKeys: [] as GroupManagementDevelopmentKeys[],
}));
vi.mock('../dev/authentication-development-keys.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../dev/authentication-development-keys.js')
    >();
  return {
    ...actual,
    createAuthenticationDevelopmentKeys: () => {
      const keys = actual.createAuthenticationDevelopmentKeys();
      created.authenticationKeys.push(keys);
      return keys;
    },
  };
});
vi.mock(
  '../dev/group-management-development-keys.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../dev/group-management-development-keys.js')
      >();
    return {
      ...actual,
      createGroupManagementDevelopmentKeys: () => {
        const keys = actual.createGroupManagementDevelopmentKeys();
        created.groupKeys.push(keys);
        return keys;
      },
    };
  },
);

const url =
  process.env.TEST_DATABASE_URL ??
  'postgresql://kakei:kakei_local_password@localhost:5432/kakei_test';
const origin = 'http://localhost:3000';
const applications = {
  authentication: 'kakei-auth-disposable-development',
  business: 'kakei-group-disposable-development',
  invitationRate: 'kakei-invitation-rate-disposable-development',
  lease: 'kakei-auth-development-lease',
} as const;
const fixedCodes = new Set([
  'RECIPIENT_INVITATION_UNAVAILABLE',
  'PENDING_INVITATION_LIST_INTEGRITY_ALERT',
  'GROUP_LIST_INTEGRITY_ALERT',
  'GROUP_OVERVIEW_INTEGRITY_ALERT',
  'INVITATION_RATE_CLEANUP_UNAVAILABLE',
  'AUTH_HTTP_RATE_CLEANUP_UNAVAILABLE',
]);
const canonicalUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Runtime = Awaited<ReturnType<typeof openAuthenticationDevelopmentRuntime>>;
type GraphQLBody = {
  data?: Record<string, unknown> | null;
  errors?: { message?: string; extensions?: { code?: string } }[];
};
type Actor = { cookie: string; csrfToken: string };

const operations = {
  issue: 'mutation Issue { issueRecipientCode { code codeId expiresAt } }',
  status: 'query Status { myRecipientCode { codeId state expiresAt } }',
  revoke:
    'mutation Revoke($input: RevokeRecipientCodeInput!) { revokeRecipientCode(input: $input) { status } }',
  enter:
    'mutation Enter($input: CreateInvitationFromRecipientCodeInput!) { createInvitationFromRecipientCode(input: $input) { groupId invitationId } }',
  pending:
    'query Pending { myPendingInvitations { items { invitationId groupId groupVersion invitedAt expiresAt activeParticipantCount } hasMore } }',
  accept:
    'mutation Accept($input: AcceptInvitationInput!) { acceptInvitation(input: $input) { groupId } }',
  createGroup:
    'mutation Create($input: CreateGroupInput!) { createGroup(input: $input) { groupId } }',
  myGroups:
    'query Mine { myGroups { items { groupId myRole activeParticipantCount version } hasMore } }',
  overview:
    'query Overview($groupId: ID!) { group(groupId: $groupId) { groupId version lifecycle myRole activeParticipantCount createdAt joinedAt deleteEligibleAt activeParticipants { participantId joinOrder isMe isOwner } pendingInvitations { items { invitationId invitedAt expiresAt } hasMore } } }',
  cancel:
    'mutation Cancel($input: CancelInvitationInput!) { cancelInvitation(input: $input) { groupId invitationId } }',
} as const;

describe('開発Compositionの招待コードと招待保存（#338、実PG17・/graphql経由）', () => {
  const observer = new Client({ connectionString: url });
  const databases: string[] = [];
  let databaseName = '';
  let database: Client | undefined;
  let connectionString = '';
  let logs: unknown[][] = [];
  let spies: MockInstance[] = [];
  const env = (target = connectionString) => ({
    NODE_ENV: 'development',
    AUTH_DEV_DATABASE_URL: target,
    GOOGLE_CLIENT_ID: 'synthetic-client.apps.googleusercontent.com',
  });
  /** 使い捨ての`_auth_dev` DBを作り、接続文字列を返す。afterEachで消す。 */
  const createDatabase = async () => {
    const name =
      'synthetic_338_' + randomUUID().replaceAll('-', '') + '_auth_dev';
    await observer.query('CREATE DATABASE ' + name);
    databases.push(name);
    const target = new URL(url);
    target.pathname = '/' + name;
    return { name, connectionString: target.toString() };
  };
  const one = async <T extends Record<string, unknown>>(
    sql: string,
    values: unknown[] = [],
  ) => (await database!.query<T>(sql, values)).rows[0];
  const count = async (table: string, where = 'true', values: unknown[] = []) =>
    (
      await one<{ count: number }>(
        `SELECT count(*)::int AS count FROM ${table} WHERE ${where}`,
        values,
      )
    ).count;
  const connections = async (application: string) =>
    (
      await observer.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=$1 AND application_name=$2',
        [databaseName, application],
      )
    ).rows[0].count;
  /** 認証leaseのcommit（idleの延長・Audit）と業務・コードの書込みを、まとめて比較できる形で読む。 */
  const snapshot = async () => ({
    sessions: (
      await database!.query(
        'SELECT * FROM authentication.session_record ORDER BY session_id',
      )
    ).rows,
    audits: (
      await database!.query<{ audit: string }>(
        "SELECT action::text || '/' || decision::text || '/' || reason::text AS audit FROM authentication.audit_event ORDER BY 1",
      )
    ).rows.map((row) => row.audit),
    codes: (
      await database!.query(
        'SELECT code_id,state,record_version FROM authentication.recipient_code ORDER BY code_id',
      )
    ).rows,
    groups: (
      await database!.query(
        'SELECT group_id,aggregate_version FROM group_aggregate_record ORDER BY group_id',
      )
    ).rows,
    invitationAudits: await count('group_recipient_invitation_audit_record'),
    recipientIndex: await count('group_invitation_recipient_index'),
  });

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
      throw new Error('専用PG17 Test DBが必要');
  });
  beforeEach(async () => {
    const created = await createDatabase();
    databaseName = created.name;
    connectionString = created.connectionString;
    database = new Client({ connectionString });
    await database.connect();
    await migrateAuthenticationDevelopmentDatabase(env());
    // 開発RuntimeのLogを集め、秘密値・入力値を含まないことを検査する。
    logs = [];
    spies = (['error', 'warn', 'log', 'info', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args);
      }),
    );
  });
  afterEach(async () => {
    for (const spy of spies) spy.mockRestore();
    vi.restoreAllMocks();
    await database?.end();
    database = undefined;
    for (const name of databases.splice(0))
      await observer.query('DROP DATABASE ' + name + ' WITH (FORCE)');
  });
  afterAll(async () => {
    await observer.end();
  });

  const open = (lost: () => void = vi.fn()) =>
    openAuthenticationDevelopmentRuntime(env(), lost);
  const listen = async (runtime: Runtime) => {
    const server = createAuthenticationDevelopmentServer(runtime);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as AddressInfo;
    return { server, base: 'http://127.0.0.1:' + port };
  };
  const closeServer = (server: Server) =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  /** 実Runtimeと実Node Serverを起動し、終了時に必ず閉じる。 */
  const withServer = async (
    work: (base: string, runtime: Runtime) => Promise<void>,
    lost: () => void = vi.fn(),
  ) => {
    const runtime = await open(lost);
    const { server, base } = await listen(runtime);
    vi.spyOn(GoogleIdTokenVerifier.prototype, 'verify').mockImplementation(
      (input) => {
        const token = typeof input.idToken === 'string' ? input.idToken : '';
        return Promise.resolve(
          token.startsWith('synthetic-338-')
            ? {
                status: 'verified',
                identity: {
                  issuer: 'https://accounts.google.com',
                  subject: 'Synthetic-' + token.slice(14),
                },
              }
            : { status: 'invalid-credential' },
        );
      },
    );
    try {
      await work(base, runtime);
    } finally {
      await closeServer(server);
      await runtime.close();
    }
  };
  /** 合成のGoogle本人でログインし、Session CookieとCSRF Tokenを返す。 */
  const login = async (base: string, who: string): Promise<Actor> => {
    const headers = {
      Origin: origin,
      'X-Kakei-Request': '1',
      'Content-Type': 'application/json',
    };
    const begin = await fetch(base + '/auth/google/attempt', {
      method: 'POST',
      headers,
      body: '{}',
    });
    const attempt = (await begin.json()) as { csrfToken: string };
    const done = await fetch(base + '/auth/google/login', {
      method: 'POST',
      headers: {
        ...headers,
        Cookie: begin.headers.getSetCookie()[0].split(';')[0],
        'X-CSRF-Token': attempt.csrfToken,
      },
      body: JSON.stringify({ credential: 'synthetic-338-' + who }),
    });
    expect(done.status).toBe(204);
    const cookie = done.headers
      .getSetCookie()
      .find((value) => value.startsWith('kakei_dev_auth_session='))!
      .split(';')[0];
    const session = await fetch(base + '/auth/session', {
      headers: { 'X-Kakei-Request': '1', Cookie: cookie },
    });
    const { csrfToken } = (await session.json()) as { csrfToken: string };
    return { cookie, csrfToken };
  };
  const post = async (
    base: string,
    query: string,
    actor?: Partial<Actor>,
    variables?: object,
    headers: Record<string, string> = {},
  ) => {
    const response = await fetch(base + '/graphql', {
      method: 'POST',
      headers: {
        Origin: origin,
        'X-Kakei-Request': '1',
        'Content-Type': 'application/json',
        ...(actor?.cookie ? { Cookie: actor.cookie } : {}),
        ...(actor?.csrfToken ? { 'X-CSRF-Token': actor.csrfToken } : {}),
        ...headers,
      },
      body: JSON.stringify({ query, variables }),
    });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const text = await response.text();
    return {
      status: response.status,
      text,
      body: JSON.parse(text) as GraphQLBody,
    };
  };
  const errorCode = (body: GraphQLBody) => body.errors?.[0]?.extensions?.code;
  /** 比較前のAudit（`action/decision/reason`）から増えた行だけを返す。 */
  const addedAudits = (before: readonly string[], after: readonly string[]) => {
    const rest = [...before];
    return after.filter((audit) => {
      const index = rest.indexOf(audit);
      if (index === -1) return true;
      rest.splice(index, 1);
      return false;
    });
  };
  /** Audit以外（Session・コード・Group・招待Audit・宛先索引）が変わらず、Auditは指定の行だけ増えた。 */
  const expectUnchangedExceptAudits = async (
    before: Awaited<ReturnType<typeof snapshot>>,
    audits: readonly string[],
  ) => {
    const after = await snapshot();
    expect({ ...after, audits: undefined }).toEqual({
      ...before,
      audits: undefined,
    });
    expect(addedAudits(before.audits, after.audits).sort()).toEqual(
      [...audits].sort(),
    );
  };
  const data = <T>(result: { body: GraphQLBody }, field: string): T => {
    expect(result.body.errors).toBeUndefined();
    return result.body.data![field] as T;
  };
  const issue = async (base: string, actor: Actor) =>
    data<{ code: string; codeId: string; expiresAt: string }>(
      await post(base, operations.issue, actor),
      'issueRecipientCode',
    );
  const status = async (base: string, actor: Actor) =>
    data<{ codeId: string; state: string } | null>(
      await post(base, operations.status, actor),
      'myRecipientCode',
    );
  const createGroup = async (base: string, actor: Actor) =>
    data<{ groupId: string }>(
      await post(base, operations.createGroup, actor, {
        input: { operationId: randomUUID() },
      }),
      'createGroup',
    ).groupId;
  const myGroups = async (base: string, actor: Actor) =>
    data<{
      items: {
        groupId: string;
        myRole: string;
        activeParticipantCount: number;
        version: number;
      }[];
    }>(await post(base, operations.myGroups, actor), 'myGroups').items;
  const versionOf = async (base: string, actor: Actor, groupId: string) =>
    (await myGroups(base, actor)).find((item) => item.groupId === groupId)!
      .version;
  const enter = (
    base: string,
    actor: Actor,
    input: {
      code: string;
      groupId: string;
      expectedVersion: number;
      operationId?: string;
    },
  ) =>
    post(base, operations.enter, actor, {
      input: { operationId: randomUUID(), ...input },
    });
  const pending = (base: string, actor: Actor) =>
    post(base, operations.pending, actor);
  const accept = (
    base: string,
    actor: Actor,
    input: {
      groupId: string;
      invitationId: string;
      expectedVersion: number;
      operationId?: string;
    },
  ) =>
    post(base, operations.accept, actor, {
      input: { operationId: randomUUID(), ...input },
    });
  const overview = (base: string, actor: Partial<Actor>, groupId: string) =>
    post(base, operations.overview, actor, { groupId });
  const overviewOf = async (base: string, actor: Actor, groupId: string) =>
    data<{
      version: number;
      activeParticipants: { participantId: string }[];
      pendingInvitations: {
        items: { invitationId: string }[];
        hasMore: boolean;
      } | null;
    }>(await overview(base, actor, groupId), 'group');
  const cancel = (
    base: string,
    actor: Partial<Actor>,
    input: {
      groupId: string;
      invitationId: string;
      expectedVersion: number;
      operationId?: string;
    },
    headers?: Record<string, string>,
  ) =>
    post(
      base,
      operations.cancel,
      actor,
      { input: { operationId: randomUUID(), ...input } },
      headers,
    );
  /** `requestId`以外の公開Errorの形。区別しない拒否が同じ形かを比べる。 */
  const errorShape = ({ body }: { body: GraphQLBody }) => ({
    data: body.data,
    errors: body.errors?.map(({ message, extensions }) => ({
      message,
      code: extensions?.code,
    })),
  });
  /** OwnerがGroupを作り、宛先のコードで招待を作る。 */
  const invite = async (base: string, owner: Actor, recipient: Actor) => {
    const issued = await issue(base, recipient);
    const groupId = await createGroup(base, owner);
    const version = await versionOf(base, owner, groupId);
    const invitation = data<{ groupId: string; invitationId: string }>(
      await enter(base, owner, {
        code: issued.code,
        groupId,
        expectedVersion: version,
      }),
      'createInvitationFromRecipientCode',
    );
    return { issued, groupId, version, invitationId: invitation.invitationId };
  };
  /** 固定Code（と運用者向けのRandom Group ID）以外をLogへ出していない。 */
  const expectOnlyFixedLogs = (secrets: readonly string[]) => {
    for (const args of logs) {
      expect(fixedCodes.has(String(args[0]))).toBe(true);
      for (const value of args.slice(1))
        expect(String(value)).toMatch(canonicalUuid);
    }
    const text = JSON.stringify(logs);
    for (const secret of secrets) expect(text).not.toContain(secret);
  };
  const cookieValue = (actor: Actor) => actor.cookie.split('=')[1];
  /** Rate windowの分境界をまたがないように、分の終わり近くなら次の分まで待つ。 */
  const awayFromMinuteBoundary = async () => {
    const remaining = 60_000 - (Date.now() % 60_000);
    if (remaining < 12_000)
      await new Promise((resolve) => setTimeout(resolve, remaining + 250));
  };

  describe('起動・Migration', () => {
    it('同じguard Transactionでコード2用途とproof世代を初期化し、commit後に招待Rateのpolicy行を作る', async () => {
      const runtime = await open();
      try {
        const keys = created.authenticationKeys.at(-1)!;
        const groupKeys = created.groupKeys.at(-1)!;
        expect(
          (
            await database!.query(
              "SELECT purpose::text AS purpose,key_version,epoch,searchable,write_required FROM authentication.key_generation WHERE purpose::text IN ('recipient-code-lookup','recipient-code-state-mac','deletion-ledger-mac') ORDER BY purpose",
            )
          ).rows,
        ).toEqual(
          ['recipient-code-lookup', 'recipient-code-state-mac'].map(
            (purpose) => ({
              purpose,
              key_version: keys.keyVersion,
              epoch: null,
              searchable: true,
              write_required: true,
            }),
          ),
        );
        expect(
          await one(
            'SELECT current_key_version FROM group_recipient_code_proof_key_state WHERE id=1',
          ),
        ).toEqual({ current_key_version: groupKeys.keyVersion });
        expect(
          (
            await database!.query(
              'SELECT state_id,policy_version,deployment_namespace,key_version FROM authentication_http.invitation_rate_policy',
            )
          ).rows,
        ).toEqual([
          {
            state_id: 1,
            policy_version: 1,
            deployment_namespace: 'localhost-disposable-development',
            key_version: keys.keyVersion,
          },
        ]);
        expect(logs).toEqual([]);
      } finally {
        await runtime.close();
      }
    });

    const filled = "decode(repeat('01',32),'hex')";
    it.each([
      [
        'コード行がある',
        // Actorを作らずに行だけの残存を再現する（使い捨てDBの合成行）。
        `SET session_replication_role = replica; INSERT INTO authentication.recipient_code(code_id,recipient_actor_id,record_version,epoch,created_at_ms,expires_at_ms,state,terminal_at_ms,lookup_key_version,lookup_digest,mac_key_version,state_mac) VALUES (gen_random_uuid(),gen_random_uuid(),1,gen_random_uuid(),0,600000,'issued',NULL,'synthetic-v1',${filled},'synthetic-v1',${filled}); SET session_replication_role = origin`,
      ],
      [
        '招待Auditに行がある',
        `INSERT INTO group_recipient_invitation_audit_record(request_id,occurred_at,action,decision,reason_code,policy_version,actor_pseudonym,group_pseudonym,resource_pseudonym,request_fingerprint,audit_key_version) VALUES (gen_random_uuid(),now(),'CreateInvitationFromRecipientCode','allow','InvitationCreated',1,${filled},${filled},${filled},${filled},'synthetic-v1')`,
      ],
      [
        '宛先索引に行がある',
        "SET session_replication_role = replica; INSERT INTO group_invitation_recipient_index(actor_digest,digest_key_version,group_id,created_at) VALUES ('\\x01','synthetic-v1','00000000-0000-4000-8000-000000000338',now()); SET session_replication_role = origin",
      ],
      [
        'proof鍵状態が初期化済み',
        "UPDATE group_recipient_code_proof_key_state SET current_key_version='synthetic-previous' WHERE id=1",
      ],
      [
        '招待Rateのpolicy行がある',
        `INSERT INTO authentication_http.invitation_rate_policy(state_id,policy_version,deployment_namespace,key_version,key_check) VALUES (1,1,'synthetic','synthetic',${filled})`,
      ],
      [
        '招待Rateのwindow行がある',
        `INSERT INTO authentication_http.invitation_rate_window(operation,kind,subject_digest,window_start_ms,count,expires_at_ms) VALUES ('pending-invitation-list','global',${filled},0,1,60000)`,
      ],
    ])(
      '%sDBでは固定文言で起動を拒否し、鍵状態・招待Rateの初期化もcommitしない',
      async (_case, sql) => {
        await database!.query(sql);
        const proofBefore = await one(
          'SELECT current_key_version FROM group_recipient_code_proof_key_state WHERE id=1',
        );
        const policyBefore = await count(
          'authentication_http.invitation_rate_policy',
        );
        await expect(open()).rejects.toThrow('開発認証を起動できません');
        expect(
          await one('SELECT status FROM authentication.key_state'),
        ).toEqual({ status: 'uninitialized' });
        expect(await count('authentication.key_generation')).toBe(0);
        expect(
          await one(
            'SELECT current_key_version FROM group_recipient_code_proof_key_state WHERE id=1',
          ),
        ).toEqual(proofBefore);
        expect(
          await one(
            'SELECT current_key_version FROM group_operation_locator_key_state WHERE id=1',
          ),
        ).toEqual({ current_key_version: null });
        expect(await count('authentication_http.invitation_rate_policy')).toBe(
          policyBefore,
        );
        expect(await connections(applications.business)).toBe(0);
        expect(await connections(applications.invitationRate)).toBe(0);
        expect(logs).toEqual([]);
      },
    );

    it('Groupのある既存の開発DB（#314の構成）では、0013の中断で未適用の版をまとめてrollbackし、固定文言で失敗する', async () => {
      const previous = await createDatabase();
      const client = new Client({
        connectionString: previous.connectionString,
      });
      await client.connect();
      try {
        // #314までの開発Migration（認証5〜7とGM 0001〜0004・0012）だけを適用した状態を再現する。
        const before = developmentMigrationFiles.filter(({ name }) =>
          [1, 2, 3, 4, 5, 6, 7, 12].includes(Number(name.slice(0, 4))),
        );
        await applySqlMigrations(
          client,
          await Promise.all(
            before.map(async (file) => ({
              version: Number(file.name.slice(0, 4)),
              name: file.name.slice(5).replaceAll('_', '-'),
              sql: await readFile(
                new URL(
                  '../migrations/' + file.directory + '/' + file.name + '.sql',
                  import.meta.url,
                ),
                'utf8',
              ),
            })),
          ),
        );
        await client.query(
          "INSERT INTO group_aggregate_record(group_id,logical_record_id,aggregate_version,access_policy_version,envelope_version,algorithm_id,schema_version,key_version,ciphertext,nonce,authentication_tag,created_at,updated_at) VALUES (gen_random_uuid(),gen_random_uuid(),1,1,1,'AES-256-GCM',1,'synthetic-v1','\\x01',decode(repeat('00',12),'hex'),decode(repeat('00',16),'hex'),now(),now())",
        );
        const ledger = async () =>
          (
            await client.query<{ version: string }>(
              'SELECT version::text AS version FROM app_schema_migrations ORDER BY version::bigint',
            )
          ).rows.map((row) => Number(row.version));
        expect(await ledger()).toEqual([1, 2, 3, 4, 5, 6, 7, 12]);

        await expect(
          migrateAuthenticationDevelopmentDatabase(
            env(previous.connectionString),
          ),
        ).rejects.toThrow('開発認証Migrationを適用できません');
        // どの版も適用されていない（台帳・表・enum値が変わらない）。
        expect(await ledger()).toEqual([1, 2, 3, 4, 5, 6, 7, 12]);
        expect(
          (
            await client.query(
              "SELECT to_regclass('authentication.recipient_code')::text AS code,to_regclass('public.group_recipient_code_proof_key_state')::text AS proof,to_regclass('public.group_invitation_recipient_index')::text AS recipient,to_regclass('authentication_http.invitation_rate_policy')::text AS rate",
            )
          ).rows,
        ).toEqual([{ code: null, proof: null, recipient: null, rate: null }]);
        expect(
          (
            await client.query(
              "SELECT enumlabel FROM pg_enum WHERE enumtypid='authentication.key_purpose'::regtype AND enumlabel LIKE 'recipient-code-%'",
            )
          ).rows,
        ).toEqual([]);
        expect(JSON.stringify(logs)).not.toMatch(/existing group rows|0013/);
      } finally {
        await client.end();
      }
    });
  });

  it('発行→状態→Ownerの入力→宛先の一覧→受諾→myGroupsが/graphql経由で通り、再送は同じ結果で、Logへ秘密値を出さない（V20）', async () => {
    await withServer(async (base) => {
      const recipient = await login(base, 'recipient');
      const owner = await login(base, 'owner');
      const other = await login(base, 'other');
      const issued = await issue(base, recipient);
      expect(issued.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(issued.codeId).toMatch(canonicalUuid);
      expect(await status(base, recipient)).toMatchObject({
        codeId: issued.codeId,
        state: 'ISSUED',
      });
      expect(await status(base, other)).toBeNull();

      const groupId = await createGroup(base, owner);
      const otherGroupId = await createGroup(base, owner);
      const version = await versionOf(base, owner, groupId);
      const operationId = randomUUID();
      const first = data<{ groupId: string; invitationId: string }>(
        await enter(base, owner, {
          code: issued.code,
          groupId,
          expectedVersion: version,
          operationId,
        }),
        'createInvitationFromRecipientCode',
      );
      expect(first.groupId).toBe(groupId);
      expect(first.invitationId).toMatch(canonicalUuid);
      // 同じoperationIdの再送は、消費済みのコードでも同じ結果を返す。
      expect(
        data(
          await enter(base, owner, {
            code: issued.code,
            groupId,
            expectedVersion: version,
            operationId,
          }),
          'createInvitationFromRecipientCode',
        ),
      ).toEqual(first);
      expect(await status(base, recipient)).toMatchObject({
        codeId: issued.codeId,
        state: 'CONSUMED',
      });

      const list = data<{
        items: {
          invitationId: string;
          groupId: string;
          groupVersion: number;
          activeParticipantCount: number;
        }[];
        hasMore: boolean;
      }>(await pending(base, recipient), 'myPendingInvitations');
      expect(list.hasMore).toBe(false);
      expect(list.items).toHaveLength(1);
      expect(list.items[0]).toMatchObject({
        invitationId: first.invitationId,
        groupId,
        groupVersion: version + 1,
        activeParticipantCount: 1,
      });
      expect(
        data<{ items: unknown[] }>(
          await pending(base, other),
          'myPendingInvitations',
        ).items,
      ).toEqual([]);

      const target = {
        groupId,
        invitationId: first.invitationId,
        expectedVersion: version + 1,
      };
      // 別本人・別Groupの招待の受諾は存在を開示しないNOT_FOUND、古い版はCONFLICT。
      expect(errorCode((await accept(base, other, target)).body)).toBe(
        'NOT_FOUND',
      );
      expect(
        errorCode(
          (await accept(base, recipient, { ...target, groupId: otherGroupId }))
            .body,
        ),
      ).toBe('NOT_FOUND');
      expect(
        errorCode(
          (
            await accept(base, recipient, {
              ...target,
              expectedVersion: version,
            })
          ).body,
        ),
      ).toBe('CONFLICT');
      const acceptOperation = randomUUID();
      const accepted = data<{ groupId: string }>(
        await accept(base, recipient, {
          ...target,
          operationId: acceptOperation,
        }),
        'acceptInvitation',
      );
      expect(accepted).toEqual({ groupId });
      expect(
        data(
          await accept(base, recipient, {
            ...target,
            operationId: acceptOperation,
          }),
          'acceptInvitation',
        ),
      ).toEqual(accepted);
      expect(await myGroups(base, recipient)).toEqual([
        expect.objectContaining({
          groupId,
          myRole: 'PARTICIPANT',
          activeParticipantCount: 2,
        }),
      ]);
      expect(
        data<{ items: unknown[] }>(
          await pending(base, recipient),
          'myPendingInvitations',
        ).items,
      ).toEqual([]);

      // コード消費・招待Audit・宛先索引の除去が実PGへcommitされた。
      expect(
        (
          await database!.query(
            'SELECT state FROM authentication.recipient_code',
          )
        ).rows,
      ).toEqual([{ state: 'consumed' }]);
      expect(await count('group_recipient_invitation_audit_record')).toBe(1);
      expect(await count('group_invitation_recipient_index')).toBe(0);
      expect(
        await count(
          'authentication.audit_event',
          "action::text='recipient-code-consume' AND decision::text='allow'",
        ),
      ).toBe(1);
      expect(logs).toEqual([]);
      expectOnlyFixedLogs([
        issued.code,
        cookieValue(recipient),
        cookieValue(owner),
        recipient.csrfToken,
        owner.csrfToken,
      ]);
    });
  }, 30_000);

  it('他人・不在のcodeIdの取消は区別しないALREADY_INACTIVEでコードを変えず、取消・置換したコードは入力できない', async () => {
    await withServer(async (base) => {
      const recipient = await login(base, 'recipient');
      const owner = await login(base, 'owner');
      const issued = await issue(base, recipient);
      const revoke = (actor: Actor, codeId: string) =>
        post(base, operations.revoke, actor, { input: { codeId } });
      // 取消の公開契約にNOT_FOUNDはない。他人・不在・終端を同じ結果で返し、存在を開示しない。
      for (const [actor, codeId] of [
        [owner, issued.codeId],
        [recipient, randomUUID()],
      ] as const)
        expect(
          data(await revoke(actor, codeId), 'revokeRecipientCode'),
        ).toEqual({ status: 'ALREADY_INACTIVE' });
      expect(await status(base, recipient)).toMatchObject({
        codeId: issued.codeId,
        state: 'ISSUED',
      });
      expect(
        data(await revoke(recipient, issued.codeId), 'revokeRecipientCode'),
      ).toEqual({ status: 'REVOKED' });
      expect(
        data(await revoke(recipient, issued.codeId), 'revokeRecipientCode'),
      ).toEqual({ status: 'ALREADY_INACTIVE' });
      expect(await status(base, recipient)).toMatchObject({
        codeId: issued.codeId,
        state: 'REVOKED',
      });
      const groupId = await createGroup(base, owner);
      const version = await versionOf(base, owner, groupId);
      expect(
        errorCode(
          (
            await enter(base, owner, {
              code: issued.code,
              groupId,
              expectedVersion: version,
            })
          ).body,
        ),
      ).toBe('NOT_FOUND');

      const second = await issue(base, recipient);
      const third = await issue(base, recipient);
      expect(await status(base, recipient)).toMatchObject({
        codeId: third.codeId,
        state: 'ISSUED',
      });
      expect(
        errorCode(
          (
            await enter(base, owner, {
              code: second.code,
              groupId,
              expectedVersion: version,
            })
          ).body,
        ),
      ).toBe('NOT_FOUND');
      expect(await versionOf(base, owner, groupId)).toBe(version);
      expectOnlyFixedLogs([issued.code, second.code, third.code]);
    });
  }, 30_000);

  it('CSRF不一致・Origin違反・GET・上限違反・形式違反は、コード検索・予約・業務書込みの前に拒否し、Errorへ入力値を返さない（V19）', async () => {
    await withServer(async (base) => {
      const recipient = await login(base, 'recipient');
      const owner = await login(base, 'owner');
      const { issued, groupId, version, invitationId } = await invite(
        base,
        owner,
        recipient,
      );
      const before = await snapshot();
      const windows = await count('authentication_http.invitation_rate_window');
      const wrongCsrf = { ...recipient, csrfToken: owner.csrfToken };
      const ownerWrongCsrf = { ...owner, csrfToken: recipient.csrfToken };
      for (const [actor, query, variables] of [
        [wrongCsrf, operations.issue, undefined],
        [wrongCsrf, operations.revoke, { input: { codeId: issued.codeId } }],
        [
          ownerWrongCsrf,
          operations.enter,
          {
            input: {
              code: issued.code,
              groupId,
              expectedVersion: version + 1,
              operationId: randomUUID(),
            },
          },
        ],
        [
          wrongCsrf,
          operations.accept,
          {
            input: {
              groupId,
              invitationId,
              expectedVersion: version + 1,
              operationId: randomUUID(),
            },
          },
        ],
      ] as const) {
        const result = await post(base, query, actor, variables);
        expect(errorCode(result.body)).toBe('REQUEST_REJECTED');
        expect(result.text).not.toContain(issued.code);
      }
      // 予約もしない（他サイトから本人の予算を減らさせない）。idleを延長せず、業務・コードも書かない。
      // コード3操作は専用leaseの設計どおり拒否Auditだけをcommitし、受諾は認証leaseごとrollbackする。
      expect(await count('authentication_http.invitation_rate_window')).toBe(
        windows,
      );
      await expectUnchangedExceptAudits(before, [
        'activity/deny/csrf-invalid',
        'activity/deny/csrf-invalid',
        'activity/deny/csrf-invalid',
      ]);
      const afterCsrf = await snapshot();

      const foreign = await post(
        base,
        operations.pending,
        recipient,
        undefined,
        {
          Origin: 'https://attacker.example',
        },
      );
      expect(foreign.status).toBe(403);
      expect(errorCode(foreign.body)).toBe('REQUEST_REJECTED');
      const get = await fetch(
        base + '/graphql?query=' + encodeURIComponent(operations.status),
        {
          headers: {
            Origin: origin,
            'X-Kakei-Request': '1',
            Cookie: recipient.cookie,
          },
        },
      );
      expect(get.status).toBe(405);
      expect(get.headers.get('cache-control')).toBe('no-store');
      expect(get.headers.get('x-content-type-options')).toBe('nosniff');

      const oversized = await post(
        base,
        operations.pending + ' '.repeat(18_500),
        recipient,
      );
      expect(oversized.status).toBe(413);
      const twoMutations = await post(
        base,
        'mutation Two { a: issueRecipientCode { codeId } b: issueRecipientCode { codeId } }',
        recipient,
      );
      expect(twoMutations.status).toBe(400);
      const malformed = await enter(base, owner, {
        code: issued.code.slice(0, 42) + '!',
        groupId,
        expectedVersion: version + 1,
      });
      expect(errorCode(malformed.body)).toBe('INVALID_INPUT');
      expect(malformed.text).not.toContain(issued.code.slice(0, 42));
      expect(malformed.text).not.toContain(groupId);
      const badRevoke = await post(base, operations.revoke, recipient, {
        input: { codeId: 'not-a-code-id' },
      });
      expect(errorCode(badRevoke.body)).toBe('INVALID_INPUT');
      expect(badRevoke.text).not.toContain('not-a-code-id');

      expect(await count('authentication_http.invitation_rate_window')).toBe(
        windows,
      );
      expect(await snapshot()).toEqual(afterCsrf);
      expectOnlyFixedLogs([
        issued.code,
        cookieValue(recipient),
        cookieValue(owner),
        recipient.csrfToken,
        owner.csrfToken,
      ]);
    });
  }, 30_000);

  it('非在籍・非宛先・存在しないGroupと招待は同じNOT_FOUNDで、コードを消費せず、処理時間を記録する', async () => {
    const timings: Record<string, number[]> = {};
    await withServer(async (base) => {
      const recipient = await login(base, 'recipient');
      const owner = await login(base, 'owner');
      const stranger = await login(base, 'stranger');
      const issued = await issue(base, recipient);
      const ownGroup = await createGroup(base, owner);
      const strangerGroup = await createGroup(base, stranger);
      const timed = async (name: string, work: () => Promise<GraphQLBody>) => {
        const started = performance.now();
        const body = await work();
        (timings[name] ??= []).push(performance.now() - started);
        return body;
      };
      const bodies: GraphQLBody[] = [];
      for (let round = 0; round < 3; round++) {
        bodies.push(
          await timed(
            'enter:non-member',
            async () =>
              (
                await enter(base, owner, {
                  code: issued.code,
                  groupId: strangerGroup,
                  expectedVersion: 1,
                })
              ).body,
          ),
          await timed(
            'enter:absent',
            async () =>
              (
                await enter(base, owner, {
                  code: issued.code,
                  groupId: randomUUID(),
                  expectedVersion: 1,
                })
              ).body,
          ),
        );
      }
      const invitation = data<{ invitationId: string }>(
        await enter(base, owner, {
          code: issued.code,
          groupId: ownGroup,
          expectedVersion: await versionOf(base, owner, ownGroup),
        }),
        'createInvitationFromRecipientCode',
      );
      for (let round = 0; round < 3; round++) {
        bodies.push(
          await timed(
            'accept:non-recipient',
            async () =>
              (
                await accept(base, stranger, {
                  groupId: ownGroup,
                  invitationId: invitation.invitationId,
                  expectedVersion: 2,
                })
              ).body,
          ),
          await timed(
            'accept:absent',
            async () =>
              (
                await accept(base, recipient, {
                  groupId: randomUUID(),
                  invitationId: randomUUID(),
                  expectedVersion: 1,
                })
              ).body,
          ),
        );
      }
      // 公開Errorはcode・文とも同じ（requestIdだけがRequestごとに違う）で、どの入力も返さない。
      const shapes = bodies.map((body) =>
        JSON.stringify({
          data: body.data,
          errors: body.errors?.map(({ message, extensions }) => ({
            message,
            code: extensions?.code,
          })),
        }),
      );
      expect(new Set(shapes)).toEqual(new Set([shapes[0]]));
      expect(errorCode(bodies[0])).toBe('NOT_FOUND');
      expectOnlyFixedLogs([issued.code]);
    });
    // 処理時間差は記録だけにする（ADR recipient-invitation-public-contract、V19）。
    process.stdout.write(
      'recipient-invitation timing (ms): ' +
        JSON.stringify(
          Object.fromEntries(
            Object.entries(timings).map(([name, values]) => [
              name,
              values.map((value) => Math.round(value)),
            ]),
          ),
        ) +
        '\n',
    );
  }, 30_000);

  it('Actor別の予算を超えた発行はRATE_LIMITEDになり、コードを発行しない', async () => {
    await withServer(async (base) => {
      const recipient = await login(base, 'recipient');
      await awayFromMinuteBoundary();
      for (let index = 0; index < 3; index++) await issue(base, recipient);
      const before = await snapshot();
      const limited = await post(base, operations.issue, recipient);
      expect(errorCode(limited.body)).toBe('RATE_LIMITED');
      expect(await snapshot()).toEqual(before);
      expectOnlyFixedLogs([]);
    });
  }, 30_000);

  it('招待Rateの予約障害とRate Poolの上限では、業務を実行せずSERVICE_UNAVAILABLEになり、認証leaseもcommitしない（FAIL-2。コード3操作は#240の固定拒否Auditを独立に残す）', async () => {
    await withServer(async (base) => {
      const recipient = await login(base, 'recipient');
      const owner = await login(base, 'owner');
      const { groupId, version, invitationId } = await invite(
        base,
        owner,
        recipient,
      );
      // 障害中のコード入力・取消に使う、有効な別のコード。
      const fresh = await issue(base, recipient);
      const currentVersion = await versionOf(base, owner, groupId);
      const holder = new Client({ connectionString });
      await holder.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(
          'LOCK TABLE authentication_http.invitation_rate_policy IN ACCESS EXCLUSIVE MODE',
        );
        const before = await snapshot();
        for (const run of [
          () => pending(base, recipient),
          () =>
            accept(base, recipient, {
              groupId,
              invitationId,
              expectedVersion: version + 1,
            }),
          () =>
            enter(base, owner, {
              code: fresh.code,
              groupId,
              expectedVersion: currentVersion,
            }),
        ])
          expect(errorCode((await run()).body)).toBe('SERVICE_UNAVAILABLE');
        // Rate Poolは同時2接続まで（max）。接続を得た予約はLock待機の上限で、得られなかった予約は
        // 接続待機の上限で失敗し、どちらもSERVICE_UNAVAILABLEになる。ここでは同時接続の上限だけを確かめ、
        // 接続待機・query上限の設定値はUnit Testで確かめる。
        let peak = 0;
        const sampling = setInterval(() => {
          void connections(applications.invitationRate).then((value) => {
            peak = Math.max(peak, value);
          });
        }, 50);
        const concurrent = await Promise.all(
          Array.from({ length: 3 }, () => pending(base, recipient)),
        );
        clearInterval(sampling);
        expect(concurrent.map(({ body }) => errorCode(body))).toEqual([
          'SERVICE_UNAVAILABLE',
          'SERVICE_UNAVAILABLE',
          'SERVICE_UNAVAILABLE',
        ]);
        expect(peak).toBeLessThanOrEqual(2);
        // 一覧・受諾は認証lease、コード入力は専用leaseごとrollbackし、Auditもidleの延長もない。
        expect(await snapshot()).toEqual(before);

        // コード3操作は専用leaseをrollbackした後、予約なし・idle非延長の別のinspect leaseで、本人の
        // 固定拒否Auditと、そのSession確認の`inspect/allow/success`を独立に保存する（#240。予約しないのは#332）。
        // `activity`のallow Auditとidleの延長はない。
        for (const [query, variables] of [
          [operations.issue, undefined],
          [operations.status, undefined],
          [operations.revoke, { input: { codeId: fresh.codeId } }],
        ] as const)
          expect(
            errorCode((await post(base, query, recipient, variables)).body),
          ).toBe('SERVICE_UNAVAILABLE');
        await expectUnchangedExceptAudits(before, [
          'inspect/allow/success',
          'recipient-code-issue/deny/restart-required',
          'inspect/allow/success',
          'recipient-code-inspect/deny/restart-required',
          'inspect/allow/success',
          'recipient-code-revoke/deny/restart-required',
        ]);
      } finally {
        await holder.query('ROLLBACK');
        await holder.end();
      }
      // 障害が解けると同じ招待を一覧・受諾できる。
      expect(
        data<{ items: unknown[] }>(
          await pending(base, recipient),
          'myPendingInvitations',
        ).items,
      ).toHaveLength(1);
      expect(
        data(
          await accept(base, recipient, {
            groupId,
            invitationId,
            expectedVersion: version + 1,
          }),
          'acceptInvitation',
        ),
      ).toEqual({ groupId });
      expectOnlyFixedLogs([cookieValue(recipient), recipient.csrfToken]);
    });
  }, 60_000);

  it('宛先索引にhitしたが再認可で否となったGroupは一覧から除き、固定CodeとGroup IDだけを通知する', async () => {
    await withServer(async (base) => {
      const recipient = await login(base, 'recipient');
      const owner = await login(base, 'owner');
      const { groupId, invitationId } = await invite(base, owner, recipient);
      const unrelated = await createGroup(base, owner);
      // 宛先の索引行を、招待のない別Groupへ複製する（索引の不整合を再現する合成行）。
      await database!.query(
        'INSERT INTO group_invitation_recipient_index(actor_digest,digest_key_version,group_id,created_at) SELECT actor_digest,digest_key_version,$2,now() FROM group_invitation_recipient_index WHERE group_id=$1',
        [groupId, unrelated],
      );
      const list = data<{ items: { invitationId: string }[] }>(
        await pending(base, recipient),
        'myPendingInvitations',
      );
      expect(list.items.map((item) => item.invitationId)).toEqual([
        invitationId,
      ]);
      expect(logs).toEqual([
        ['PENDING_INVITATION_LIST_INTEGRITY_ALERT', unrelated],
      ]);
      expectOnlyFixedLogs([cookieValue(recipient)]);
    });
  }, 30_000);

  describe('Group概要と招待取消（#361）', () => {
    it('Ownerが概要の版で招待を取り消すと、概要と宛先の一覧から消えて受諾はNOT_FOUNDになり、再送は同じ結果で、公開経路専用のUse Caseだけを使う', async () => {
      const internal = vi.spyOn(
        GroupCommandService.prototype,
        'cancelInvitation',
      );
      await withServer(async (base) => {
        const [owner, member, recipient] = [
          await login(base, 'owner'),
          await login(base, 'member'),
          await login(base, 'recipient'),
        ];
        const joined = await invite(base, owner, member);
        const { groupId } = joined;
        data(
          await accept(base, member, {
            groupId,
            invitationId: joined.invitationId,
            expectedVersion: joined.version + 1,
          }),
          'acceptInvitation',
        );
        const issued = await issue(base, recipient);
        const { invitationId } = data<{ invitationId: string }>(
          await enter(base, owner, {
            code: issued.code,
            groupId,
            expectedVersion: (await overviewOf(base, owner, groupId)).version,
          }),
          'createInvitationFromRecipientCode',
        );

        const iso = expect.stringMatching(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
        ) as string;
        const id = expect.stringMatching(/^[0-9a-f-]{36}$/) as string;
        const before = await overviewOf(base, owner, groupId);
        const [ownerId, memberId] = before.activeParticipants.map(
          ({ participantId }) => participantId,
        );
        expect(before).toEqual({
          groupId,
          version: await versionOf(base, owner, groupId),
          lifecycle: 'ACTIVE',
          myRole: 'OWNER',
          activeParticipantCount: 2,
          createdAt: iso,
          joinedAt: iso,
          deleteEligibleAt: null,
          activeParticipants: [
            { participantId: id, joinOrder: 1, isMe: true, isOwner: true },
            { participantId: id, joinOrder: 2, isMe: false, isOwner: false },
          ],
          pendingInvitations: {
            items: [{ invitationId, invitedAt: iso, expiresAt: iso }],
            hasMore: false,
          },
        });
        // 参加者には同じ版の要約だけを返し、招待一覧は空ではなくnullにする。
        expect(await overviewOf(base, member, groupId)).toMatchObject({
          version: before.version,
          myRole: 'PARTICIPANT',
          activeParticipantCount: 2,
          activeParticipants: [
            {
              participantId: ownerId,
              joinOrder: 1,
              isMe: false,
              isOwner: true,
            },
            {
              participantId: memberId,
              joinOrder: 2,
              isMe: true,
              isOwner: false,
            },
          ],
          pendingInvitations: null,
        });
        expect(await count('group_invitation_recipient_index')).toBe(1);
        const audits = await count('group_recipient_invitation_audit_record');
        const windows = (
          await database!.query(
            'SELECT operation,kind,count FROM authentication_http.invitation_rate_window ORDER BY operation,kind,subject_digest,window_start_ms',
          )
        ).rows;

        const target = {
          groupId,
          invitationId,
          expectedVersion: before.version,
          operationId: randomUUID(),
        };
        const cancelled = data(
          await cancel(base, owner, target),
          'cancelInvitation',
        );
        expect(cancelled).toEqual({ groupId, invitationId });
        const after = await overviewOf(base, owner, groupId);
        expect(after).toEqual({
          ...before,
          version: before.version + 1,
          pendingInvitations: { items: [], hasMore: false },
        });
        // 成功再送は最初の期待版のままで同じ結果を返し、版を進めない。別の招待なら不一致。
        expect(
          data(await cancel(base, owner, target), 'cancelInvitation'),
        ).toEqual(cancelled);
        expect(
          errorCode(
            (
              await cancel(base, owner, {
                ...target,
                invitationId: randomUUID(),
              })
            ).body,
          ),
        ).toBe('OPERATION_MISMATCH');
        expect(await overviewOf(base, owner, groupId)).toEqual(after);
        // 取消済みの招待を、新しい操作で取り消してもNOT_FOUND。
        expect(
          errorCode(
            (
              await cancel(base, owner, {
                groupId,
                invitationId,
                expectedVersion: after.version,
              })
            ).body,
          ),
        ).toBe('NOT_FOUND');
        // 概要と取消は予約せず（ADR 5A）、GMの招待Auditも書かない（6A）。
        expect(
          (
            await database!.query(
              'SELECT operation,kind,count FROM authentication_http.invitation_rate_window ORDER BY operation,kind,subject_digest,window_start_ms',
            )
          ).rows,
        ).toEqual(windows);
        expect(await count('group_recipient_invitation_audit_record')).toBe(
          audits,
        );

        // 宛先索引は取消と同じWriterが置き換え、宛先からは一覧にも受諾にも現れない。
        expect(await count('group_invitation_recipient_index')).toBe(0);
        expect(
          data(await pending(base, recipient), 'myPendingInvitations'),
        ).toEqual({ items: [], hasMore: false });
        expect(
          errorCode(
            (
              await accept(base, recipient, {
                groupId,
                invitationId,
                expectedVersion: after.version,
              })
            ).body,
          ),
        ).toBe('NOT_FOUND');
        // 消費済みのコードは戻らない。
        expect(await status(base, recipient)).toMatchObject({
          codeId: issued.codeId,
          state: 'CONSUMED',
        });
        expect(
          errorCode(
            (
              await enter(base, owner, {
                code: issued.code,
                groupId,
                expectedVersion: after.version,
              })
            ).body,
          ),
        ).toBe('NOT_FOUND');
        expect(internal).not.toHaveBeenCalled();
        expect(logs).toEqual([]);
      });
    }, 30_000);

    it('不在・非在籍・自分宛てのPendingだけの者は、版が違っても復号せず同じNOT_FOUNDで、CONFLICTは在籍者だけが受ける', async () => {
      await withServer(async (base) => {
        const [owner, member, recipient, stranger] = [
          await login(base, 'owner'),
          await login(base, 'member'),
          await login(base, 'recipient'),
          await login(base, 'stranger'),
        ];
        const joined = await invite(base, owner, member);
        const { groupId } = joined;
        data(
          await accept(base, member, {
            groupId,
            invitationId: joined.invitationId,
            expectedVersion: joined.version + 1,
          }),
          'acceptInvitation',
        );
        // strangerは別Groupの在籍者でもある。
        await createGroup(base, stranger);
        const { version } = await overviewOf(base, owner, groupId);
        const { invitationId } = data<{ invitationId: string }>(
          await enter(base, owner, {
            code: (await issue(base, recipient)).code,
            groupId,
            expectedVersion: version,
          }),
          'createInvitationFromRecipientCode',
        );
        const current = version + 1;
        const denied = async () => {
          const results = [
            await overview(base, owner, randomUUID()),
            await overview(base, stranger, groupId),
            await overview(base, recipient, groupId),
          ];
          for (const expectedVersion of [current, current + 5])
            results.push(
              await cancel(base, stranger, {
                groupId,
                invitationId,
                expectedVersion,
              }),
              await cancel(base, recipient, {
                groupId,
                invitationId,
                expectedVersion,
              }),
              await cancel(base, owner, {
                groupId: randomUUID(),
                invitationId,
                expectedVersion,
              }),
            );
          return results;
        };
        const business = async () => {
          const { groups, codes, invitationAudits, recipientIndex } =
            await snapshot();
          return { groups, codes, invitationAudits, recipientIndex };
        };
        const before = await business();
        const results = await denied();
        expect(errorCode(results[0].body)).toBe('NOT_FOUND');
        for (const result of results) {
          expect(errorShape(result)).toEqual({
            ...errorShape(results[0]),
            data: result.body.data,
          });
          expect(result.text).not.toContain(groupId);
          expect(result.text).not.toContain(invitationId);
        }
        // 在籍者だけが版の不一致をCONFLICTで受け、Ownerでない在籍者の取消はNOT_FOUNDになる。
        for (const actor of [owner, member])
          expect(
            errorCode(
              (
                await cancel(base, actor, {
                  groupId,
                  invitationId,
                  expectedVersion: version,
                })
              ).body,
            ),
          ).toBe('CONFLICT');
        expect(
          errorShape(
            await cancel(base, member, {
              groupId,
              invitationId,
              expectedVersion: current,
            }),
          ).errors,
        ).toEqual(errorShape(results[0]).errors);
        expect(await business()).toEqual(before);

        // 暗号文を壊すと、復号する在籍者だけが障害になる。非在籍者の拒否は復号の前に決まる。
        await database!.query(
          "UPDATE group_aggregate_record SET ciphertext=decode(repeat('00',length(ciphertext)),'hex') WHERE group_id=$1",
          [groupId],
        );
        expect((await denied()).map(({ body }) => errorCode(body))).toEqual(
          results.map(() => 'NOT_FOUND'),
        );
        expect(errorCode((await overview(base, owner, groupId)).body)).toBe(
          'SERVICE_UNAVAILABLE',
        );
        expect(
          errorCode(
            (
              await cancel(base, owner, {
                groupId,
                invitationId,
                expectedVersion: current,
              })
            ).body,
          ),
        ).toBe('SERVICE_UNAVAILABLE');
        expectOnlyFixedLogs([cookieValue(owner), cookieValue(stranger)]);
      });
    }, 30_000);

    it('未認証・CSRF不一致・Origin違反・形式違反・業務Lockの待機超過では、招待を取り消さない', async () => {
      await withServer(async (base) => {
        const owner = await login(base, 'owner');
        const recipient = await login(base, 'recipient');
        const { groupId, version, invitationId } = await invite(
          base,
          owner,
          recipient,
        );
        const target = {
          groupId,
          invitationId,
          expectedVersion: version + 1,
        };
        const before = await snapshot();
        expect(errorCode((await overview(base, {}, groupId)).body)).toBe(
          'AUTHENTICATION_REQUIRED',
        );
        expect(
          errorCode(
            (await cancel(base, { csrfToken: owner.csrfToken }, target)).body,
          ),
        ).toBe('AUTHENTICATION_REQUIRED');
        for (const rejected of [
          await cancel(
            base,
            { ...owner, csrfToken: recipient.csrfToken },
            target,
          ),
          await cancel(base, owner, target, {
            Origin: 'https://attacker.example',
          }),
        ])
          expect(errorCode(rejected.body)).toBe('REQUEST_REJECTED');
        expect(await snapshot()).toEqual(before);

        for (const invalid of [
          await overview(base, owner, 'not-a-group-id'),
          await cancel(base, owner, {
            ...target,
            invitationId: 'not-an-invitation-id',
          }),
          await cancel(base, owner, { ...target, expectedVersion: 0 }),
        ]) {
          expect(errorCode(invalid.body)).toBe('INVALID_INPUT');
          expect(invalid.text).not.toMatch(/not-a|not-an/);
        }

        const blocker = new Client({ connectionString });
        await blocker.connect();
        try {
          await blocker.query('BEGIN');
          await blocker.query(
            'SELECT 1 FROM group_aggregate_record WHERE group_id=$1 FOR UPDATE',
            [groupId],
          );
          const blocked = await Promise.all([
            overview(base, owner, groupId),
            cancel(base, owner, target),
          ]);
          for (const result of blocked) {
            expect(errorCode(result.body)).toBe('SERVICE_UNAVAILABLE');
            expect(result.text).not.toMatch(/lock|timeout/i);
          }
        } finally {
          await blocker.query('ROLLBACK');
          await blocker.end();
        }
        const after = await snapshot();
        expect(after.groups).toEqual(before.groups);
        expect(after.recipientIndex).toBe(before.recipientIndex);
        // 障害が解けると、同じ版で取り消せる。
        expect(
          data(await cancel(base, owner, target), 'cancelInvitation'),
        ).toEqual({ groupId, invitationId });
        expectOnlyFixedLogs([
          cookieValue(owner),
          owner.csrfToken,
          recipient.csrfToken,
        ]);
      });
    }, 30_000);

    it('access索引にhitしたが再認可で否となった概要はNOT_FOUNDにし、概要専用の固定CodeとGroup IDだけを通知する', async () => {
      await withServer(async (base) => {
        const owner = await login(base, 'owner');
        const known = await database!.query<{ actor_id: string }>(
          'SELECT actor_id FROM authentication.actor',
        );
        const stranger = await login(base, 'stranger');
        const { actor_id: strangerId } = (
          await database!.query<{ actor_id: string }>(
            'SELECT actor_id FROM authentication.actor WHERE actor_id<>$1',
            [known.rows[0].actor_id],
          )
        ).rows[0];
        const groupId = await createGroup(base, owner);
        // 在籍しない本人の索引行を、Runtimeと同じ鍵で書く（索引の不整合を再現する合成行）。
        const { digest, digestKeyVersion } = await created.groupKeys
          .at(-1)!
          .policyDigests.digest(
            actorAccessIndexDigestInput(
              GroupId.from(groupId),
              ActorSubject.from(strangerId),
            ),
          );
        await database!.query(
          'INSERT INTO group_actor_access_index(group_id,actor_digest,digest_key_version,created_at,updated_at) VALUES ($1,$2,$3,now(),now())',
          [groupId, Buffer.from(digest), digestKeyVersion],
        );
        const result = await overview(base, stranger, groupId);
        expect(errorShape(result)).toEqual(
          errorShape(await overview(base, stranger, randomUUID())),
        );
        expect(errorCode(result.body)).toBe('NOT_FOUND');
        expect(logs).toEqual([['GROUP_OVERVIEW_INTEGRITY_ALERT', groupId]]);
      });
    }, 30_000);
  });

  it('招待Rateの期限行を1分Timerで清掃し、遅延・障害は招待専用の固定Codeだけを通知する', async () => {
    const intervals = vi.spyOn(globalThis, 'setInterval');
    const runtime = await open();
    try {
      const ticks = intervals.mock.calls
        .filter(([, milliseconds]) => milliseconds === 60_000)
        .map(([callback]) => callback);
      expect(ticks).toHaveLength(2);
      const tick = () => {
        for (const callback of ticks)
          if (typeof callback === 'function') callback();
      };
      await database!.query(
        "INSERT INTO authentication_http.invitation_rate_window(operation,kind,subject_digest,window_start_ms,count,expires_at_ms) SELECT 'pending-invitation-list','actor',decode(lpad(to_hex(n),64,'0'),'hex'),0,1,60000 FROM generate_series(1,501) AS n",
      );
      const liveStart = (
        await one<{ start: string }>(
          'SELECT (floor(extract(epoch FROM clock_timestamp()) / 60) * 60000 + 60000)::bigint::text AS start',
        )
      ).start;
      await database!.query(
        "INSERT INTO authentication_http.invitation_rate_window(operation,kind,subject_digest,window_start_ms,count,expires_at_ms) VALUES('invitation-accept','actor',decode(repeat('ff',32),'hex'),$1,1,$1::bigint+60000)",
        [liveStart],
      );
      const expired = () =>
        count(
          'authentication_http.invitation_rate_window',
          'window_start_ms=0',
        );
      tick();
      await vi.waitFor(async () => {
        expect(await expired()).toBe(0);
        expect(logs).toEqual([['INVITATION_RATE_CLEANUP_UNAVAILABLE']]);
      });
      expect(
        await count(
          'authentication_http.invitation_rate_window',
          'window_start_ms=$1',
          [liveStart],
        ),
      ).toBe(1);

      await database!.query(
        "INSERT INTO authentication_http.invitation_rate_window(operation,kind,subject_digest,window_start_ms,count,expires_at_ms) VALUES('pending-invitation-list','actor',decode(repeat('01',32),'hex'),0,1,60000)",
      );
      await database!.query(
        "CREATE FUNCTION authentication_http.synthetic_invitation_cleanup_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic/private-cleanup'; END; $$",
      );
      await database!.query(
        'CREATE TRIGGER synthetic_invitation_cleanup_fail BEFORE DELETE ON authentication_http.invitation_rate_window FOR EACH ROW EXECUTE FUNCTION authentication_http.synthetic_invitation_cleanup_fail()',
      );
      tick();
      await vi.waitFor(() => expect(logs).toHaveLength(2));
      expect(logs).toEqual([
        ['INVITATION_RATE_CLEANUP_UNAVAILABLE'],
        ['INVITATION_RATE_CLEANUP_UNAVAILABLE'],
      ]);
      expect(await expired()).toBe(1);
    } finally {
      await runtime.close();
      intervals.mockRestore();
    }
  }, 30_000);

  it('lease喪失で招待の7操作・概要・取消（#361）と既存操作を封鎖し、コード・proof・Audit・索引の鍵を破棄し、closeで3つのPoolを閉じる', async () => {
    const lost = vi.fn();
    const runtime = await open(lost);
    const keys = created.authenticationKeys.at(-1)!;
    const groupKeys = created.groupKeys.at(-1)!;
    const { server, base } = await listen(runtime);
    vi.spyOn(GoogleIdTokenVerifier.prototype, 'verify').mockImplementation(
      (input) =>
        Promise.resolve({
          status: 'verified',
          identity: {
            issuer: 'https://accounts.google.com',
            subject: 'Synthetic-' + String(input.idToken).slice(14),
          },
        }),
    );
    try {
      const recipient = await login(base, 'recipient');
      const owner = await login(base, 'owner');
      const { issued, groupId, version, invitationId } = await invite(
        base,
        owner,
        recipient,
      );
      const next = await issue(base, recipient);
      expect(await connections(applications.invitationRate)).toBeGreaterThan(0);
      const pid = (
        await observer.query<{ pid: number }>(
          'SELECT pid FROM pg_stat_activity WHERE datname=$1 AND application_name=$2',
          [databaseName, applications.lease],
        )
      ).rows;
      expect(pid).toHaveLength(1);
      await observer.query('SELECT pg_terminate_backend($1)', [pid[0].pid]);
      await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));

      // lease喪失の時点で、招待コードとGroupの鍵も破棄済み（closeを待たない）。
      const codeQuery = {
        keyVersion: keys.keyVersion,
        epoch: null,
        scopeId: 'authentication',
      };
      expect(await keys.recipientCodeKeys.lookup.readKey(codeQuery)).toEqual({
        status: 'unavailable',
      });
      expect(
        await keys.recipientCodeKeys.state.readKey({
          ...codeQuery,
          scopeId: next.codeId,
        }),
      ).toEqual({ status: 'unavailable' });
      expect(
        await groupKeys.requestProofKeys.readKey({
          keyVersion: groupKeys.keyVersion,
          epoch: null,
          scopeId: 'group-management',
        }),
      ).toEqual({ status: 'unavailable' });
      expect(
        await groupKeys.invitationAuditKeys.readCurrent({ scopeId: groupId }),
      ).toEqual({ status: 'unavailable' });
      await expect(
        groupKeys.recipientIndexKeys.candidateDigests({
          purpose: 'group-invitation-recipient-index/v1',
          canonicalInput: new Uint8Array([1]),
        }),
      ).rejects.toThrow();

      const before = await snapshot();
      for (const result of [
        await post(base, operations.issue, recipient),
        await post(base, operations.status, recipient),
        await post(base, operations.revoke, recipient, {
          input: { codeId: next.codeId },
        }),
        await enter(base, owner, {
          code: next.code,
          groupId,
          expectedVersion: version + 1,
        }),
        await pending(base, recipient),
        await accept(base, recipient, {
          groupId,
          invitationId,
          expectedVersion: version + 1,
        }),
        await overview(base, owner, groupId),
        await cancel(base, owner, {
          groupId,
          invitationId,
          expectedVersion: version + 1,
        }),
        await post(base, operations.myGroups, owner),
        await post(base, operations.createGroup, owner, {
          input: { operationId: randomUUID() },
        }),
      ])
        expect(errorCode(result.body)).toBe('SERVICE_UNAVAILABLE');
      expect(await snapshot()).toEqual(before);
      expectOnlyFixedLogs([issued.code, next.code]);
    } finally {
      await closeServer(server);
      await runtime.close();
    }
    await vi.waitFor(async () => {
      for (const application of [
        applications.authentication,
        applications.business,
        applications.invitationRate,
      ])
        expect(await connections(application)).toBe(0);
    });
  }, 30_000);
});
