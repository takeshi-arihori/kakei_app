import { describe, expect, it, vi } from 'vitest';
import {
  createDevelopmentInvitationRatePool,
  invitationRatePoolSettings,
  leaseGuarded,
  recipientInvitationLimits,
} from './recipient-invitation-development-composition.js';

describe('招待コードの開発組立（#338）', () => {
  it('lease喪失後は操作を呼ばず、喪失前に始めた操作の結果も返さない', async () => {
    let active = true;
    let release!: () => void;
    const operation = vi.fn(
      (value: string) =>
        new Promise<{ status: 'issued'; value: string }>((resolve) => {
          release = () => resolve({ status: 'issued', value });
        }),
    );
    const guarded = leaseGuarded(() => active, operation);

    const before = guarded('a');
    release();
    expect(await before).toEqual({ status: 'issued', value: 'a' });

    const during = guarded('b');
    active = false;
    release();
    expect(await during).toEqual({ status: 'unavailable' });
    expect(operation).toHaveBeenCalledTimes(2);

    expect(await guarded('c')).toEqual({ status: 'unavailable' });
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it('招待Rate Poolは認証・業務と別のapplication_nameで、上限・接続待機・query上限を設定する', async () => {
    const pool = createDevelopmentInvitationRatePool(
      'postgresql://user@127.0.0.1:5432/synthetic_auth_dev',
    );
    try {
      expect(pool.options).toMatchObject({
        max: invitationRatePoolSettings.max,
        connectionTimeoutMillis:
          invitationRatePoolSettings.connectionTimeoutMillis,
        query_timeout: invitationRatePoolSettings.queryTimeoutMillis,
        application_name: 'kakei-invitation-rate-disposable-development',
      });
    } finally {
      await pool.end();
    }
  });

  it('招待Rate PoolとコードleaseのTimeoutは認証Poolのquery上限（5秒）の内側に収める', () => {
    const authenticationQueryTimeout = 5000;
    expect(invitationRatePoolSettings).toEqual({
      max: 2,
      connectionTimeoutMillis: 1000,
      queryTimeoutMillis: 3000,
      lockTimeoutMs: 1000,
      statementTimeoutMs: 2000,
      transactionTimeoutMs: 3000,
    });
    // 接続待機 ≦ Lock < Statement < Transaction（Rateは全体でも認証のquery上限の内側）。
    expect(
      invitationRatePoolSettings.connectionTimeoutMillis,
    ).toBeLessThanOrEqual(invitationRatePoolSettings.lockTimeoutMs);
    expect(invitationRatePoolSettings.lockTimeoutMs).toBeLessThan(
      invitationRatePoolSettings.statementTimeoutMs,
    );
    expect(invitationRatePoolSettings.transactionTimeoutMs).toBeLessThan(
      authenticationQueryTimeout,
    );
    // コードleaseはquery単位（Lock・Statement）を認証Poolのquery上限の内側にし、Transaction全体は別に打ち切る。
    expect(recipientInvitationLimits.lockTimeoutMs).toBeLessThan(
      recipientInvitationLimits.statementTimeoutMs,
    );
    expect(recipientInvitationLimits.statementTimeoutMs).toBeLessThan(
      authenticationQueryTimeout,
    );
    expect(recipientInvitationLimits.transactionTimeoutMs).toBe(8000);
  });
});
