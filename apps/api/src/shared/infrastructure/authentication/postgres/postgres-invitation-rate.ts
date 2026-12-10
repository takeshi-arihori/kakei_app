import { createHmac, timingSafeEqual } from 'node:crypto';

import type {
  InvitationRate,
  InvitationRateDecision,
  InvitationRateOperation,
} from '../../../application/authentication/invitation-rate-ports.js';
import { authenticationUuid } from '../canonical-authentication.js';
import {
  authenticationDatabaseInteger,
  authenticationDatabaseRow,
} from './authentication-database-values.js';
import {
  createAuthenticationTransactionScopes,
  type AuthenticationQueryConnection,
} from './authentication-transaction-scopes.js';
import {
  createAuthenticationTransactions,
  type AuthenticationConnectionPool,
  type AuthenticationTransactionLimits,
} from './authentication-transactions.js';
import { invitationRatePolicyColumns } from './authentication-columns.js';

/** ADR §7の初期提案値（Actor別／分、全体／分）。変える場合はpolicy版と鍵照合値も変わる。 */
const limits: Readonly<
  Record<InvitationRateOperation, readonly [actor: number, global: number]>
> = Object.freeze({
  'recipient-code-issue': [3, 60],
  'recipient-code-inspect': [30, 600],
  'recipient-code-revoke': [10, 120],
  'recipient-code-use': [10, 120],
  'pending-invitation-list': [30, 600],
  'invitation-accept': [10, 120],
});
const timeSql =
  'SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS now_ms';
const failure = (): never => {
  throw new Error('招待Rate能力を利用できません');
};

/** 招待Rateの期限行の小Batch清掃結果。認証Recordの削除証跡とは別の技術状態。 */
export type InvitationRateCleanup =
  | Readonly<{
      /** commit済みの期限行削除。 */ status: 'cleaned';
      /** 実際に削除した行数。 */ deleted: number;
      /** 当Batchの削除前に、期限から24時間以上遅れた行を観測した場合はtrue。 */ overdue: boolean;
    }>
  | Readonly<{ /** 結果不明も含め成功を主張しない。 */ status: 'unavailable' }>;

/** Composition・保守だけが初期化・清掃を行う。予約の呼出し側へはreserveだけを渡す。 */
export interface PostgresInvitationRate extends InvitationRate {
  /**
   * 招待専用のpolicy行を明示初期化する。既存の予算と鍵・namespaceを上書きしない。
   * @throws DB・鍵・policyの不一致、commit結果不明。
   */
  initialize(): Promise<void>;
  /**
   * 現Windowの予算を戻さず、期限行だけを削除する。
   * @param limit 正の小Batch、最大1000。
   * @returns commit済みの件数と遅延の有無、または障害。
   */
  cleanup(limit: number): Promise<InvitationRateCleanup>;
}

/**
 * 専用HMAC・DB時刻・同一Transactionで、招待6操作の予算を全instanceで共有する。
 * 専用leaseが接続を持ったまま呼ぶので、Compositionはleaseと別のPoolを渡す。
 * @param options Compositionが固定した接続、用途別鍵、公開namespace、Transactionの上限。
 * @returns 予約能力と、呼出し側へ公開しない初期化・保守能力。
 * @throws 不正な鍵・世代・namespace・上限の設定。
 */
export const createPostgresInvitationRate = (
  options: Readonly<{
    /** Transaction全期間で一つの接続を所有する。専用leaseのPoolと分ける。 */ pool: AuthenticationConnectionPool;
    /** 他用途と共有しない独立256-bit鍵。DBに保存しない。 */ key: Uint8Array;
    /** 全instanceで一致する招待Rate鍵の世代。 */ keyVersion: string;
    /** 独立Deployment間で予算を混同しない公開識別子。 */ namespace: string;
    /** Lock待機と処理時間を打ち切る正の上限。本番運用値を暗黙採用しない。 */ limits: Omit<
      AuthenticationTransactionLimits,
      'signal'
    >;
  }>,
): PostgresInvitationRate => {
  const bounds = options.limits;
  if (
    !(options.key instanceof Uint8Array) ||
    options.key.length !== 32 ||
    typeof options.keyVersion !== 'string' ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(options.keyVersion) ||
    typeof options.namespace !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(options.namespace) ||
    typeof bounds !== 'object' ||
    bounds === null ||
    [
      bounds.lockTimeoutMs,
      bounds.statementTimeoutMs,
      bounds.transactionTimeoutMs,
    ].some(
      (value) =>
        !Number.isSafeInteger(value) || value < 1 || value > 2147483647,
    )
  )
    return failure();
  const key = Buffer.from(options.key);
  const { namespace, keyVersion } = options;
  const transactionLimits = Object.freeze({
    lockTimeoutMs: bounds.lockTimeoutMs,
    statementTimeoutMs: bounds.statementTimeoutMs,
    transactionTimeoutMs: bounds.transactionTimeoutMs,
  });
  const digest = (parts: readonly (string | number)[]) =>
    createHmac('sha256', key)
      .update(
        JSON.stringify(['invitation-rate-subject/v1', namespace, ...parts]),
      )
      .digest();
  const check = digest(['policy', keyVersion, 1, JSON.stringify(limits)]);
  const transactions = createAuthenticationTransactions(
    options.pool,
    createAuthenticationTransactionScopes(),
  );
  const policy = async (
    connection: AuthenticationQueryConnection,
    lock: 'FOR SHARE' | 'FOR UPDATE',
  ) => {
    const rows = (
      await connection.query(
        `SELECT ${invitationRatePolicyColumns} FROM authentication_http.invitation_rate_policy WHERE state_id=1 ${lock}`,
      )
    ).rows;
    if (rows.length !== 1) return failure();
    const row = authenticationDatabaseRow(rows[0]);
    if (
      row.state_id !== 1 ||
      row.policy_version !== 1 ||
      row.deployment_namespace !== namespace ||
      row.key_version !== keyVersion ||
      !(row.key_check instanceof Uint8Array) ||
      row.key_check.length !== 32 ||
      !timingSafeEqual(check, row.key_check)
    )
      return failure();
  };
  const now = async (connection: AuthenticationQueryConnection) => {
    const rows = (await connection.query(timeSql)).rows;
    if (rows.length !== 1) return failure();
    const value = authenticationDatabaseInteger(
      authenticationDatabaseRow(rows[0]).now_ms,
      0,
    );
    if (value > Number.MAX_SAFE_INTEGER - 60_000) return failure();
    return value;
  };
  return Object.freeze({
    async initialize() {
      const outcome = await transactions.run(async (connection) => {
        await connection.query(
          'INSERT INTO authentication_http.invitation_rate_policy(state_id,policy_version,deployment_namespace,key_version,key_check) VALUES(1,1,$1,$2,$3) ON CONFLICT (state_id) DO NOTHING',
          [namespace, keyVersion, check],
        );
        await policy(connection, 'FOR UPDATE');
      }, transactionLimits);
      if (outcome.status !== 'committed') return failure();
    },
    async reserve(operation, actorSubject, signal) {
      let subject: string;
      try {
        if (typeof operation !== 'string' || !Object.hasOwn(limits, operation))
          return { status: 'unavailable' };
        subject = authenticationUuid(actorSubject);
      } catch {
        return { status: 'unavailable' };
      }
      const [actorLimit, globalLimit] = limits[operation];
      const outcome = await transactions.run<InvitationRateDecision>(
        async (connection) => {
          await policy(connection, 'FOR SHARE');
          const start = Math.floor((await now(connection)) / 60_000) * 60_000;
          // 全体を先に予約する。全体で拒否したActorの予算と行は作らない。
          for (const [kind, label, limit] of [
            ['global', 'global', globalLimit],
            ['actor', subject, actorLimit],
          ] as const) {
            const rows = (
              await connection.query(
                'INSERT INTO authentication_http.invitation_rate_window(operation,kind,subject_digest,window_start_ms,count,expires_at_ms) VALUES($1,$2,$3,$4,1,$5) ON CONFLICT (operation,kind,subject_digest,window_start_ms) DO UPDATE SET count=LEAST(authentication_http.invitation_rate_window.count+1,$6) RETURNING count',
                [
                  operation,
                  kind,
                  digest([operation, kind, label, start]),
                  start,
                  start + 60_000,
                  limit + 1,
                ],
              )
            ).rows;
            if (rows.length !== 1) return failure();
            const count = authenticationDatabaseInteger(
              authenticationDatabaseRow(rows[0]).count,
              1,
            );
            if (count > limit) return { status: 'limited' };
          }
          return { status: 'allowed' };
        },
        { ...transactionLimits, signal },
      );
      return outcome.status === 'committed'
        ? outcome.value
        : { status: 'unavailable' };
    },
    async cleanup(limit) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
        return { status: 'unavailable' };
      const outcome = await transactions.run<InvitationRateCleanup>(
        async (connection) => {
          await policy(connection, 'FOR SHARE');
          const time = await now(connection);
          // 全行を削除しても遅延を見失わず、Lock中の残存行も監視する。
          const overdue =
            (
              await connection.query(
                'SELECT 1 FROM authentication_http.invitation_rate_window WHERE expires_at_ms + 86400000 <= $1 LIMIT 1',
                [time],
              )
            ).rows.length > 0;
          const removed = await connection.query(
            'DELETE FROM authentication_http.invitation_rate_window WHERE (operation,kind,subject_digest,window_start_ms) IN (SELECT operation,kind,subject_digest,window_start_ms FROM authentication_http.invitation_rate_window WHERE expires_at_ms <= $1 ORDER BY expires_at_ms,operation,kind,subject_digest,window_start_ms FOR UPDATE SKIP LOCKED LIMIT $2)',
            [time, limit],
          );
          if (
            removed.rowCount === null ||
            !Number.isSafeInteger(removed.rowCount) ||
            removed.rowCount < 0
          )
            return failure();
          return { status: 'cleaned', deleted: removed.rowCount, overdue };
        },
        transactionLimits,
      );
      return outcome.status === 'committed'
        ? outcome.value
        : { status: 'unavailable' };
    },
  } satisfies PostgresInvitationRate);
};
