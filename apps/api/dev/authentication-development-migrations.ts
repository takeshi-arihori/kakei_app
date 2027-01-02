import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { applySqlMigrations } from '../src/group-management/infrastructure/postgres/sql-migration.js';
import { readAuthenticationDevelopmentConfig } from './authentication-development-config.js';

/**
 * 使い捨て開発DBへ適用するMigration（#307 Decision 2、ADR development-composition-recipient-invitation Decision 3）。
 * 版の順に並べる。招待コード（認証8・9・11）、招待enlist（GM 0010）、宛先索引（GM 0013）、
 * 招待Rate（認証14）、支出（15。#389）、支出の複数の操作の記録（16。#433）、
 * 精算に選べるかの平文（17。#455）を含む。Groupのある既存DBでは0013が、変更済みの支出がある既存DBでは
 * 0017が中断し、未適用の版をまとめてrollbackする。
 */
export const developmentMigrationFiles = Object.freeze([
  { directory: 'group-management', name: '0001_group_management_storage' },
  { directory: 'group-management', name: '0002_group_locator_v2' },
  { directory: 'group-management', name: '0003_close_intent_registry' },
  { directory: 'group-management', name: '0004_group_management_retention' },
  { directory: 'authentication', name: '0005_authentication_schema' },
  { directory: 'authentication', name: '0006_authentication_inventory' },
  { directory: 'authentication', name: '0007_authentication_http_rate' },
  { directory: 'authentication', name: '0008_recipient_code_schema' },
  { directory: 'authentication', name: '0009_recipient_code_audit' },
  {
    directory: 'group-management',
    name: '0010_recipient_invitation_enlistment',
  },
  {
    directory: 'authentication',
    name: '0011_recipient_code_consumption_audit',
  },
  {
    directory: 'group-management',
    name: '0012_group_actor_membership_index',
  },
  {
    directory: 'group-management',
    name: '0013_group_invitation_recipient_index',
  },
  { directory: 'authentication', name: '0014_invitation_rate' },
  { directory: 'expense-recording', name: '0015_expense_recording_storage' },
  { directory: 'expense-recording', name: '0016_expense_operation_records' },
  {
    directory: 'expense-recording',
    name: '0017_expense_settlement_selectable',
  },
]);

/**
 * Operatorの明示操作で専用開発DBに認証・Group Management・Expense RecordingのMigrationを追加する。resetは行わない。
 * @param env 専用loopback DB/Client設定。通常DB_URLからfallbackしない。
 * @throws 接続/所有名/PG17/稼働lease/Checksum/DDL障害では固定文言で拒否する。
 */
export const migrateAuthenticationDevelopmentDatabase = async (
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> => {
  const config = readAuthenticationDevelopmentConfig(env);
  const client = new Client({
    connectionString: config.databaseUrl,
    connectionTimeoutMillis: 3000,
    query_timeout: 5000,
  });
  client.on('error', () => {
    /* 接続例外の詳細を診断へ出さない。 */
  });
  try {
    await client.connect();
    const info = (
      await client.query<{ name: string; version: string }>(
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
    if (
      (
        await client.query<{ acquired: boolean }>(
          'SELECT pg_try_advisory_lock(1801546597,218) AS acquired',
        )
      ).rows[0]?.acquired !== true
    )
      throw new Error();
    const migrations = await Promise.all(
      developmentMigrationFiles.map(async (file) => ({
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
    );
    await applySqlMigrations(client, migrations);
  } catch {
    throw new Error('開発認証Migrationを適用できません');
  } finally {
    await client.end().catch(() => {
      throw new Error('開発認証Migrationを適用できません');
    });
  }
};
