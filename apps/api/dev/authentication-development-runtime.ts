import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { GoogleAuthenticationService } from '../src/shared/application/authentication/google-authentication-service.js';
import {
  createAuthenticationEntropy,
  createAuthenticationHttpSecurity,
} from '../src/shared/infrastructure/authentication/authentication-http-security.js';
import { createAuthenticationDigests } from '../src/shared/infrastructure/authentication/authentication-digests.js';
import { createAuthenticationRecordCodec } from '../src/shared/infrastructure/authentication/authentication-record-codec.js';
import { GoogleIdTokenVerifier } from '../src/shared/infrastructure/authentication/google-id-token-verifier.js';
import { createAuthenticationTransactionScopes } from '../src/shared/infrastructure/authentication/postgres/authentication-transaction-scopes.js';
import { createPostgresAuthenticationStore } from '../src/shared/infrastructure/authentication/postgres/postgres-authentication-store.js';
import { createPostgresAuthenticationHttpRate } from '../src/shared/infrastructure/authentication/postgres/postgres-authentication-http-rate.js';
import {
  createAuthenticationHttp,
  type AuthenticationHttpHandler,
} from '../src/presentation/http/authentication/authentication-http.js';
import type { ExpenseRecordingGraphQLUseCases } from '../src/expense-recording/presentation/graphql/expense-recording-resolvers.js';
import type { GroupManagementGraphQLUseCases } from '../src/group-management/presentation/graphql/group-management-resolvers.js';
import type { GraphQLAuthenticationService } from '../src/presentation/graphql/authenticated-operation.js';
import type { GraphQLAuthenticationCapability } from '../src/presentation/graphql/graphql-request-identity.js';
import type { RecipientCodeGraphQLPorts } from '../src/presentation/graphql/recipient-code-resolvers.js';
import { readAuthenticationDevelopmentConfig } from './authentication-development-config.js';
import { createAuthenticationDevelopmentKeys } from './authentication-development-keys.js';
import { createDevelopmentBusinessPool } from './development-business-pool.js';
import { createExpenseRecordingDevelopmentUseCases } from './expense-recording-development-composition.js';
import { createExpenseRecordingDevelopmentKeys } from './expense-recording-development-keys.js';
import { createGroupManagementDevelopmentUseCases } from './group-management-development-composition.js';
import { createGroupManagementDevelopmentKeys } from './group-management-development-keys.js';
import {
  createDevelopmentInvitationRate,
  createDevelopmentInvitationRatePool,
  createRecipientInvitationDevelopmentCapabilities,
} from './recipient-invitation-development-composition.js';

/**
 * 起動時に空であることを確かめるGroup Managementの業務表（Migration 0001〜0004・0010・0012・0013）。
 * 鍵状態の`group_operation_locator_key_state`・`group_recipient_code_proof_key_state`は
 * 未初期化であることを別に確かめる。
 * Migrationへ業務表を加えたら、ここへも加える（Integration Testが一致を検査する）。
 */
export const groupManagementDevelopmentTables = Object.freeze([
  'group_aggregate_record',
  'group_participant_record',
  'group_invitation_record',
  'group_membership_history_record',
  'group_invitation_history_record',
  'group_operation_result_record',
  'group_actor_access_index',
  'group_operation_locator',
  'group_operation_locator_v2',
  'group_close_history_record',
  'group_close_intent_registry',
  'group_management_deletion_receipt_record',
  'group_actor_membership_index',
  'group_recipient_invitation_audit_record',
  'group_invitation_recipient_index',
] as const);

/**
 * 起動時に空であることを確かめるExpense Recordingの業務表（Migration 0015。0016と
 * 0017は表を増やさない）。Migrationへ業務表を加えたら、ここへも加える（Integration Testが一致を検査する）。
 */
export const expenseRecordingDevelopmentTables = Object.freeze([
  'expense_aggregate_record',
  'expense_operation_locator',
] as const);

/** 定期清掃の障害・24時間以上の遅延を、表ごとの固定Codeだけで通知する。 */
type RateCleanupCode =
  'AUTH_HTTP_RATE_CLEANUP_UNAVAILABLE' | 'INVITATION_RATE_CLEANUP_UNAVAILABLE';

/** 単一process leaseと使い捨て鍵の有効期間を持つ開発専用Runtime。 */
export interface AuthenticationDevelopmentRuntime {
  /** lease喪失後は保存やSDKへ進めず503を返す。 */
  readonly authentication: AuthenticationHttpHandler;
  /** 業務GraphQLの本人性能力。lease喪失後は認証leaseを開かず`SERVICE_UNAVAILABLE`にする。 */
  readonly graphql: GraphQLAuthenticationCapability;
  /** 業務Poolと使い捨てGroup鍵へ接続したGroup ManagementのUse Case。招待の3操作（#338）とGroup概要・招待取消（#361）を含む。 */
  readonly groupManagement: GroupManagementGraphQLUseCases;
  /** 業務Poolと使い捨ての支出の鍵へ接続した、支出のUse Case。登録と一覧（#389）、訂正・取消と詳細（#433）を含む。 */
  readonly expenseRecording: ExpenseRecordingGraphQLUseCases;
  /** 招待コードの発行・取消・状態確認（#338）。lease喪失後は専用leaseを開かず`SERVICE_UNAVAILABLE`にする。 */
  readonly recipientCodes: RecipientCodeGraphQLPorts;
  /** HTTP停止後に呼び、鍵・Timer・lease・3つのPoolを解放する。 */
  close(): Promise<void>;
}

/**
 * 明示準備された空の専用DBを実pg/Google SDKへ接続する。自動resetはしない。
 * @param env 値を診断へ出さない開発設定。
 * @param onLeaseLost 同期的にHTTP受付を止める通知。秘密や例外を渡さない。
 * @returns 起動条件が成立した使い捨てRuntime。
 * @throws 設定、PG17/専用DB、lease、非空状態、初期化障害は固定文言で拒否する。
 */
export const openAuthenticationDevelopmentRuntime = async (
  env: Readonly<Record<string, string | undefined>>,
  onLeaseLost: () => void,
): Promise<AuthenticationDevelopmentRuntime> => {
  const config = readAuthenticationDevelopmentConfig(env);
  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: 8,
    connectionTimeoutMillis: 3000,
    query_timeout: 5000,
    application_name: 'kakei-auth-disposable-development',
  });
  pool.on('error', () => {
    /* Poolの待機接続障害は各操作で汎用失敗とする。値を記録しない。 */
  });
  // 認証leaseを保持したまま業務接続を待つので、Poolを分けて枯渇によるdeadlockを避ける。
  const business = createDevelopmentBusinessPool({
    databaseUrl: config.databaseUrl,
  });
  // 招待Rateも認証leaseを保持したまま予約するので、認証・業務と別のPoolにする（取得順は認証→Rate→業務）。
  const invitationRatePool = createDevelopmentInvitationRatePool(
    config.databaseUrl,
  );
  const keys = createAuthenticationDevelopmentKeys();
  const groupKeys = createGroupManagementDevelopmentKeys();
  const expenseKeys = createExpenseRecordingDevelopmentKeys();
  let active = false,
    closed = false,
    lost = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const cleanupTimers: ReturnType<typeof setInterval>[] = [];
  let guard: PoolClient | undefined;
  const stopTimers = () => {
    if (timer) clearInterval(timer);
    for (const cleanupTimer of cleanupTimers) clearInterval(cleanupTimer);
  };
  const lose = () => {
    if (lost || closed) return;
    lost = true;
    active = false;
    keys.dispose();
    groupKeys.dispose();
    expenseKeys.dispose();
    stopTimers();
    try {
      onLeaseLost();
    } catch {
      /* 固定通知の失敗でも受付を再開しない。 */
    }
  };
  const close = async () => {
    if (closed) return;
    closed = true;
    // 受付停止→鍵破棄→3つのPoolのendの順にする（#307 Decision 3、#338）。
    active = false;
    keys.dispose();
    groupKeys.dispose();
    expenseKeys.dispose();
    stopTimers();
    guard?.release(true);
    guard = undefined;
    await Promise.all([pool.end(), invitationRatePool.end(), business.end()]);
  };
  try {
    guard = await pool.connect();
    guard.on('error', lose);
    await guard.query("SET application_name='kakei-auth-development-lease'");
    const info = (
      await guard.query<{ name: string; version: string }>(
        "SELECT current_database() AS name,current_setting('server_version_num') AS version",
      )
    ).rows[0];
    if (
      !info ||
      info.name !== new URL(config.databaseUrl).pathname.slice(1) ||
      !info.name.endsWith('_auth_dev') ||
      Number(info.version) < 170000 ||
      Number(info.version) >= 180000
    )
      throw new Error();
    const lease = await guard.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_lock(1801546597,218) AS acquired',
    );
    if (lease.rows[0]?.acquired !== true) throw new Error();
    await guard.query('BEGIN');
    await guard.query(
      'LOCK TABLE authentication.key_state IN ACCESS EXCLUSIVE MODE',
    );
    const state = (
      await guard.query<{
        status: string;
        generation_version: string;
        epoch: string | null;
      }>(
        'SELECT status,generation_version,epoch FROM authentication.key_state WHERE state_id=1 FOR UPDATE',
      )
    ).rows;
    if (
      state.length !== 1 ||
      state[0].status !== 'uninitialized' ||
      state[0].generation_version !== '1' ||
      state[0].epoch !== null
    )
      throw new Error();
    // Metadataも既存Dataである。新しいprocessの鍵で以前の状態を引き継がない。
    for (const table of [
      'actor',
      'google_identity',
      'identity_alias',
      'login_attempt',
      'session_record',
      'audit_event',
      'key_generation',
      'deletion_intent',
      'recipient_code',
    ]) {
      if (
        (await guard.query(`SELECT 1 FROM authentication.${table} LIMIT 1`))
          .rows.length
      )
        throw new Error();
    }
    for (const table of [
      'rate_policy',
      'rate_window',
      'invitation_rate_policy',
      'invitation_rate_window',
    ]) {
      if (
        (
          await guard.query(
            `SELECT 1 FROM authentication_http.${table} LIMIT 1`,
          )
        ).rows.length
      )
        throw new Error();
    }
    for (const purpose of [
      'google-identity-search',
      'login-attempt-cookie',
      'session-cookie',
      'actor-state-mac',
      'audit-actor',
      'audit-attempt',
      'audit-session',
      'deleted-actor',
      // 招待コードの検索・状態MAC（#338）。Actor削除を接続しないので`deletion-ledger-mac`は初期化しない。
      'recipient-code-lookup',
      'recipient-code-state-mac',
    ]) {
      await guard.query(
        'INSERT INTO authentication.key_generation(generation_id,purpose,key_version,epoch,searchable,write_required) VALUES($1,$2,$3,$4,true,true)',
        [
          randomUUID(),
          purpose,
          keys.keyVersion,
          purpose.endsWith('cookie') ? keys.epoch : null,
        ],
      );
    }
    await guard.query(
      "UPDATE authentication.key_state SET status='active',epoch=$1 WHERE state_id=1",
      [keys.epoch],
    );
    // Groupも同じguard Transactionで初期化する。新しいprocessの鍵で以前の状態を引き継がない。
    await guard.query(
      'LOCK TABLE group_operation_locator_key_state IN ACCESS EXCLUSIVE MODE',
    );
    const locatorState = (
      await guard.query<{ id: number; current_key_version: string | null }>(
        'SELECT id,current_key_version FROM group_operation_locator_key_state FOR UPDATE',
      )
    ).rows;
    if (
      locatorState.length !== 1 ||
      locatorState[0].id !== 1 ||
      locatorState[0].current_key_version !== null
    )
      throw new Error();
    await guard.query(
      'LOCK TABLE group_recipient_code_proof_key_state IN ACCESS EXCLUSIVE MODE',
    );
    const proofState = (
      await guard.query<{ id: number; current_key_version: string | null }>(
        'SELECT id,current_key_version FROM group_recipient_code_proof_key_state FOR UPDATE',
      )
    ).rows;
    if (
      proofState.length !== 1 ||
      proofState[0].id !== 1 ||
      proofState[0].current_key_version !== null
    )
      throw new Error();
    for (const table of [
      ...groupManagementDevelopmentTables,
      ...expenseRecordingDevelopmentTables,
    ]) {
      if ((await guard.query(`SELECT 1 FROM ${table} LIMIT 1`)).rows.length)
        throw new Error();
    }
    await guard.query(
      'UPDATE group_operation_locator_key_state SET current_key_version=$1,updated_at=now() WHERE id=1',
      [groupKeys.keyVersion],
    );
    await guard.query(
      'UPDATE group_recipient_code_proof_key_state SET current_key_version=$1,updated_at=now() WHERE id=1',
      [groupKeys.keyVersion],
    );
    await guard.query('COMMIT');
    const rate = createPostgresAuthenticationHttpRate({
      pool,
      key: keys.rateKey,
      keyVersion: keys.keyVersion,
      namespace: 'localhost-disposable-development',
    });
    await rate.initialize();
    const invitationRate = createDevelopmentInvitationRate(
      invitationRatePool,
      keys,
    );
    await invitationRate.initialize();
    const codec = createAuthenticationRecordCodec({ keys: keys.dataKeys });
    const digests = createAuthenticationDigests({ keys: keys.macKeys });
    const service = new GoogleAuthenticationService(
      new GoogleIdTokenVerifier({ allowedAudiences: [config.googleClientId] }),
      createPostgresAuthenticationStore({
        pool,
        codec,
        digests,
        scopes: createAuthenticationTransactionScopes(),
        // 招待コードの専用leaseと同じDBで動くので、コード2用途の鍵世代と併存させる（招待の開発Composition ADR Decision 2）。
        recipientCodePurposes: 'coexist',
      }),
      createAuthenticationEntropy(),
      { now: Date.now },
    );
    const security = createAuthenticationHttpSecurity();
    const handler = createAuthenticationHttp({
      service,
      rate,
      security,
      origin: config.origin,
      profile: 'local-development',
      clock: { now: Date.now },
    });
    if (lost) throw new Error();
    active = true;
    let probing = false;
    timer = setInterval(() => {
      if (probing || !active || !guard) return;
      probing = true;
      void guard
        .query('SELECT 1')
        .catch(lose)
        .finally(() => {
          probing = false;
        });
    }, 1000);
    // 期限行だけを1分ごとに500行×最大20 Batch清掃する。HTTP Rateと招待Rateは別の表・別の固定Code。
    const scheduleCleanup = (
      target: Pick<typeof rate, 'cleanup'>,
      code: RateCleanupCode,
    ) => {
      let cleaning = false;
      cleanupTimers.push(
        setInterval(() => {
          if (cleaning || !active) return;
          cleaning = true;
          void (async () => {
            let overdue = false;
            for (let batch = 0; batch < 20 && active; batch++) {
              const result = await target.cleanup(500);
              if (result.status === 'unavailable') {
                console.error(code);
                return;
              }
              overdue ||= result.overdue;
              if (result.deleted < 500 || batch === 19) {
                if (overdue) console.error(code);
                return;
              }
            }
          })()
            .catch(() => {
              console.error(code);
            })
            .finally(() => {
              cleaning = false;
            });
        }, 60_000),
      );
    };
    scheduleCleanup(rate, 'AUTH_HTTP_RATE_CLEANUP_UNAVAILABLE');
    scheduleCleanup(invitationRate, 'INVITATION_RATE_CLEANUP_UNAVAILABLE');
    const unavailable = () =>
      new Response(
        JSON.stringify({
          error: {
            code: 'AUTHENTICATION_UNAVAILABLE',
            requestId: randomUUID(),
          },
        }),
        {
          status: 503,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        },
      );
    // lease喪失後は認証leaseを開かず、喪失前に開いたOperationの結果も返さない。
    const leaseGuarded: GraphQLAuthenticationService = {
      withAuthenticatedActor: async (secret, usage, callback) => {
        if (!active) return { status: 'unavailable' };
        const result = await service.withAuthenticatedActor(
          secret,
          usage,
          callback,
        );
        return active ? result : { status: 'unavailable' };
      },
    };
    // コード3操作とコード入力は認証Poolの専用leaseで動き、コード入力のGM保存も認証接続の借用queryで行う。
    const invitations = createRecipientInvitationDevelopmentCapabilities({
      pool,
      authentication: { codec, digests },
      keys,
      groupKeys,
      rate: invitationRate,
      isActive: () => active,
      onAlert: () => {
        // 固定Codeだけを出す。Actor・コード・原因は出さない。
        console.error('RECIPIENT_INVITATION_UNAVAILABLE');
      },
    });
    const groupManagement = createGroupManagementDevelopmentUseCases({
      pool: business.pool,
      keys: groupKeys,
      onIntegrityAlert: ({ groupId }) => {
        // 運用者が対象Groupを特定するRandom UUIDだけを出す。Actor・本文・鍵は出さない。
        console.error('GROUP_LIST_INTEGRITY_ALERT', groupId);
      },
      onOverviewIntegrityAlert: ({ groupId }) => {
        // 一覧と同じ形で、Random UUIDだけを出す。経路を区別できるよう固定Codeを分ける。
        console.error('GROUP_OVERVIEW_INTEGRITY_ALERT', groupId);
      },
      invitations: {
        codeEntries: invitations.codeEntries,
        onIntegrityAlert: ({ groupId }) => {
          // 一覧と同じ形で、Random UUIDだけを出す。宛先・Invitation・鍵は出さない。
          console.error('PENDING_INVITATION_LIST_INTEGRITY_ALERT', groupId);
        },
      },
    });
    const expenseRecording = createExpenseRecordingDevelopmentUseCases({
      pool: business.pool,
      keys: expenseKeys,
      groupKeys,
      onSignal: (signal) => {
        // 固定Codeと、在籍の不整合の対象を特定するRandom UUIDだけを出す。
        if ('groupId' in signal) console.error(signal.code, signal.groupId);
        else console.error(signal.code);
      },
    });
    return {
      authentication: async (request, peer) => {
        if (!active) return unavailable();
        const response = await handler(request, peer);
        return active ? response : unavailable();
      },
      graphql: {
        origin: config.origin,
        profile: 'local-development',
        service: business.guard(leaseGuarded),
        security,
        // 一覧・受諾の予算。認証leaseが接続を保持したまま予約するので、認証と別のPoolを使う。
        rate: invitationRate,
      },
      groupManagement,
      expenseRecording,
      recipientCodes: invitations.recipientCodes,
      close,
    };
  } catch {
    await close();
    throw new Error('開発認証を起動できません');
  }
};
