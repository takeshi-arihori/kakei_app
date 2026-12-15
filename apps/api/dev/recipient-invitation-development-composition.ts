import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { InvitationId } from '../src/group-management/domain/group.js';
import { createGroupInvitationAuditProtector } from '../src/group-management/infrastructure/group-invitation-audit.js';
import { PostgresGroupInvitationAuditWriter } from '../src/group-management/infrastructure/postgres/group-invitation-audit-writer.js';
import { createRecipientCodeRequestProof } from '../src/group-management/infrastructure/recipient-code-request-proof.js';
import type { RecipientInvitationGraphQLUseCases } from '../src/group-management/presentation/graphql/group-management-resolvers.js';
import type { RecipientCodeGraphQLPorts } from '../src/presentation/graphql/recipient-code-resolvers.js';
import {
  createRecipientInvitationRuntime,
  type RecipientInvitationRuntimeOptions,
} from '../src/recipient-invitation-runtime.js';
import type { InvitationRate } from '../src/shared/application/authentication/invitation-rate-ports.js';
import {
  createPostgresInvitationRate,
  type PostgresInvitationRate,
} from '../src/shared/infrastructure/authentication/postgres/postgres-invitation-rate.js';
import { createRecipientCodeCrypto } from '../src/shared/infrastructure/authentication/recipient-code-crypto.js';
import type { AuthenticationDevelopmentKeys } from './authentication-development-keys.js';
import { createGroupManagementDevelopmentRecords } from './group-management-development-composition.js';
import type { GroupManagementDevelopmentKeys } from './group-management-development-keys.js';

/**
 * 招待Rate専用Poolの上限（ADR development-composition-recipient-invitation Decision 4）。認証Pool（max 8、
 * 接続待機3秒、query上限5秒）・業務Pool（max 4）と別に持つ。どれも認証leaseを保持したまま待つ時間なので、
 * 接続待機・Lock・Statement・Transactionを認証側のquery上限（5秒）の内側に収める。
 */
export const invitationRatePoolSettings = Object.freeze({
  max: 2,
  connectionTimeoutMillis: 1000,
  queryTimeoutMillis: 3000,
  lockTimeoutMs: 1000,
  statementTimeoutMs: 2000,
  transactionTimeoutMs: 3000,
});

/**
 * 招待コードの専用lease（認証Pool）のTransaction上限（同ADRの実装の具体化2）。Lock・Statementは1 queryごとの
 * 上限で、認証Poolのquery上限（5秒）の内側にする。Transactionは発行・入力の全queryを合わせた上限で、
 * 1 queryの上限とは別に打ち切る。
 */
export const recipientInvitationLimits = Object.freeze({
  lockTimeoutMs: 2000,
  statementTimeoutMs: 4000,
  transactionTimeoutMs: 8000,
});

/**
 * 認証Poolと同じ使い捨てDBへ、招待Rate専用のPoolを作る。取得順は「認証→Rate→業務」で、
 * Rateから認証leaseや業務接続を開かない。
 * @param databaseUrl 検査済みの専用DB接続先。
 * @returns 未接続のPool。接続は予約・清掃ごとに取得する。
 */
export const createDevelopmentInvitationRatePool = (
  databaseUrl: string,
): Pool => {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: invitationRatePoolSettings.max,
    connectionTimeoutMillis: invitationRatePoolSettings.connectionTimeoutMillis,
    query_timeout: invitationRatePoolSettings.queryTimeoutMillis,
    application_name: 'kakei-invitation-rate-disposable-development',
  });
  pool.on('error', () => {
    /* 待機接続の障害は各予約の汎用失敗とする。値を記録しない。 */
  });
  return pool;
};

/**
 * 招待Rate専用鍵と専用Poolで、招待6操作の予算Adapterを作る。namespaceはHTTP Rateと同じ値だが、
 * 表・policy行・鍵は別である。
 * @param pool `createDevelopmentInvitationRatePool`のPool。
 * @param keys 使い捨て認証鍵。招待Rate鍵のCopyとprocess世代だけを使う。
 * @returns 予約・初期化・清掃の能力。
 */
export const createDevelopmentInvitationRate = (
  pool: Pool,
  keys: Pick<AuthenticationDevelopmentKeys, 'invitationRateKey' | 'keyVersion'>,
): PostgresInvitationRate =>
  createPostgresInvitationRate({
    pool,
    key: keys.invitationRateKey,
    keyVersion: keys.keyVersion,
    namespace: 'localhost-disposable-development',
    limits: {
      lockTimeoutMs: invitationRatePoolSettings.lockTimeoutMs,
      statementTimeoutMs: invitationRatePoolSettings.statementTimeoutMs,
      transactionTimeoutMs: invitationRatePoolSettings.transactionTimeoutMs,
    },
  });

/** 開発Compositionが`createApp`と`groupManagement`へ渡す、招待コードの能力。 */
export interface RecipientInvitationDevelopmentCapabilities {
  /** 発行・取消・状態確認（`recipientCodes`）。lease喪失後は専用leaseを開かない。 */
  readonly recipientCodes: RecipientCodeGraphQLPorts;
  /** コード入力（`groupManagement.recipientInvitations.codeEntries`）。lease喪失後は専用leaseを開かない。 */
  readonly codeEntries: RecipientInvitationGraphQLUseCases['codeEntries'];
}

const unavailable = Object.freeze({ status: 'unavailable' as const });

/**
 * lease喪失後はDBを開かず、喪失前に始めた操作の結果も返さない包み（同ADRの実装の具体化1）。
 * @param isActive 開発Runtimeの受付状態。
 * @param operation 包む操作。
 * @returns 同じ引数で、喪失の前後では`unavailable`を返す操作。
 */
export const leaseGuarded =
  <A extends unknown[], R>(
    isActive: () => boolean,
    operation: (...args: A) => Promise<R>,
  ) =>
  async (...args: A): Promise<R | typeof unavailable> => {
    if (!isActive()) return unavailable;
    const result = await operation(...args);
    return isActive() ? result : unavailable;
  };

/**
 * 認証の専用leaseへ、使い捨て鍵・招待Rate・GM保存を接続する（#338）。コード入力のGM保存は
 * 認証接続の借用queryで行い、業務Poolを使わない。
 * @param options 認証Pool、既存の認証Codec・Digest、使い捨ての認証・Group鍵、招待Rate、受付状態、障害通知。
 * @returns `recipientCodes`と`codeEntries`。保守（清掃・Actor削除・Restore）の能力は含めない。
 */
export const createRecipientInvitationDevelopmentCapabilities = (
  options: Readonly<{
    pool: Pool;
    authentication: Pick<
      RecipientInvitationRuntimeOptions['authentication'],
      'codec' | 'digests'
    >;
    keys: AuthenticationDevelopmentKeys;
    groupKeys: GroupManagementDevelopmentKeys;
    rate: InvitationRate;
    isActive: () => boolean;
    onAlert: () => void;
  }>,
): RecipientInvitationDevelopmentCapabilities => {
  const { keys, groupKeys, isActive } = options;
  const records = createGroupManagementDevelopmentRecords(groupKeys);
  const now = () => new Date();
  const clock = { now: Date.now };
  const runtime = createRecipientInvitationRuntime({
    pool: options.pool,
    authentication: {
      ...options.authentication,
      crypto: createRecipientCodeCrypto({ keys: keys.recipientCodeKeys }),
      stateKeys: keys.recipientCodeStateKeys,
    },
    group: {
      ...records,
      auditWriter: new PostgresGroupInvitationAuditWriter({
        protector: createGroupInvitationAuditProtector({
          keys: groupKeys.invitationAuditKeys,
        }),
        now,
      }),
      now,
    },
    proof: createRecipientCodeRequestProof({
      keys: groupKeys.requestProofKeys,
    }),
    // IDはServerがCSPRNGのUUIDv4で生成し、Clientに選ばせない。
    nextInvitationId: () => InvitationId.from(randomUUID()),
    clock,
    rate: options.rate,
    limits: recipientInvitationLimits,
    onAlert: options.onAlert,
  });
  return Object.freeze({
    recipientCodes: Object.freeze({
      sessions: Object.freeze({
        issue: leaseGuarded(isActive, runtime.issue),
        revoke: leaseGuarded(isActive, runtime.revoke),
        inspect: leaseGuarded(isActive, runtime.inspect),
      }),
      clock,
    }),
    codeEntries: Object.freeze({
      create: leaseGuarded(isActive, runtime.create),
    }),
  });
};
