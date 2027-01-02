import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { Client } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { EXPENSE_OPERATION_DIGEST_KEY_VERSION } from '../src/expense-recording/infrastructure/expense-operation-digest.js';
import {
  MigrationChecksumMismatch,
  applySqlMigrations,
  type SqlMigration,
} from '../src/group-management/infrastructure/postgres/sql-migration.js';

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://kakei:kakei_local_password@localhost:5432/kakei_test';

const readMigration = (file: string): Promise<string> =>
  readFile(
    resolve(import.meta.dirname, '../migrations/expense-recording', file),
    'utf8',
  );

const loadMigration = async (): Promise<SqlMigration> => ({
  version: 15,
  name: 'expense-recording-storage',
  sql: await readMigration('0015_expense_recording_storage.sql'),
});
const loadOperationsMigration = async (): Promise<SqlMigration> => ({
  version: 16,
  name: 'expense-operation-records',
  sql: await readMigration('0016_expense_operation_records.sql'),
});

const loadSelectableMigration = async (): Promise<SqlMigration> => ({
  version: 17,
  name: 'expense-settlement-selectable',
  sql: await readMigration('0017_expense_settlement_selectable.sql'),
});

const groupA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const groupB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const expense1 = '11111111-1111-4111-8111-111111111111';
const expense2 = '22222222-2222-4222-8222-222222222222';
const digest = (value: number, length = 32) => Buffer.alloc(length, value);

describe('Expense Recording schema migration', () => {
  const client = new Client({ connectionString: TEST_DATABASE_URL });
  let schemaSequence = 0;
  let schemaName = '';

  const insert = (table: string, row: Record<string, unknown>) =>
    client.query(
      `INSERT INTO ${table} (${Object.keys(row).join(', ')})
       VALUES (${Object.keys(row)
         .map((_, index) => `$${index + 1}`)
         .join(', ')})`,
      Object.values(row),
    );
  const insertExpense = (override: Record<string, unknown> = {}) =>
    insert('expense_aggregate_record', {
      expense_id: expense1,
      group_id: groupA,
      aggregate_version: 1,
      envelope_version: 1,
      algorithm_id: 'AES-256-GCM',
      schema_version: 1,
      key_version: 'key.v1',
      ciphertext: Buffer.from([1]),
      nonce: Buffer.alloc(12),
      authentication_tag: Buffer.alloc(16),
      created_at: '2026-12-26T00:00:00.000Z',
      ...override,
    });
  const insertLocator = (override: Record<string, unknown> = {}) =>
    insert('expense_operation_locator', {
      group_id: groupA,
      locator_digest: digest(1),
      request_fingerprint: digest(2),
      digest_key_version: EXPENSE_OPERATION_DIGEST_KEY_VERSION,
      expense_id: expense1,
      ...override,
    });
  const count = async (table: string): Promise<number> =>
    (
      await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM ${table}`,
      )
    ).rows[0].count;
  const tableNames = async (): Promise<string[]> =>
    (
      await client.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = current_schema() ORDER BY table_name`,
      )
    ).rows.map(({ table_name }) => table_name);

  /** 表の定義と行。Downの前後やMigrationの前後で比べる。 */
  const schema = async () => ({
    columns: (
      await client.query(
        `SELECT table_name, column_name, data_type, is_nullable
           FROM information_schema.columns
          WHERE table_schema = current_schema()
          ORDER BY table_name, ordinal_position`,
      )
    ).rows as { column_name: string }[],
    constraints: (
      await client.query(
        `SELECT conname, pg_get_constraintdef(oid) AS definition
           FROM pg_constraint
          WHERE connamespace = current_schema()::regnamespace
          ORDER BY conname`,
      )
    ).rows as { conname: string; definition: string }[],
    indexes: (
      await client.query(
        `SELECT indexname, indexdef FROM pg_indexes
          WHERE schemaname = current_schema() ORDER BY indexname`,
      )
    ).rows as { indexname: string; indexdef: string }[],
  });
  const rows = async () => ({
    expenses: (
      await client.query(
        'SELECT * FROM expense_aggregate_record ORDER BY expense_id',
      )
    ).rows as Record<string, unknown>[],
    operations: (
      await client.query(
        'SELECT * FROM expense_operation_locator ORDER BY group_id, locator_digest',
      )
    ).rows,
  });

  const runDown = async (file: string): Promise<void> => {
    const down = await readMigration(file);
    await client.query('BEGIN');
    try {
      await client.query(down);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  };

  beforeAll(async () => {
    await client.connect();
  });

  beforeEach(async () => {
    schemaName = `test_issue_398_${process.pid}_${schemaSequence++}`;
    await client.query(`CREATE SCHEMA ${schemaName}`);
    await client.query(`SET search_path TO ${schemaName}`);
    await applySqlMigrations(client, [await loadMigration()]);
  });

  afterEach(async () => {
    await client.query('SET search_path TO public');
    await client.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
  });

  afterAll(async () => {
    await client.end();
  });

  it('他Contextの表なしで適用でき、再実行をskipし、内容の変更を拒否する', async () => {
    const migration = await loadMigration();

    expect(await tableNames()).toEqual([
      'app_schema_migrations',
      'expense_aggregate_record',
      'expense_operation_locator',
    ]);
    expect(await applySqlMigrations(client, [migration])).toEqual({
      appliedVersions: [],
      skippedVersions: [15],
    });
    await expect(
      applySqlMigrations(client, [
        { ...migration, sql: `${migration.sql}\n-- changed` },
      ]),
    ).rejects.toBeInstanceOf(MigrationChecksumMismatch);
  });

  it('平文の列をADR-1 §3の項目へ限定する', async () => {
    const columns = await client.query<{ name: string; nullable: string }>(`
      SELECT table_name || '.' || column_name AS name, is_nullable AS nullable
      FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name LIKE 'expense_%'
      ORDER BY table_name, ordinal_position
    `);

    expect(columns.rows.map(({ name }) => name)).toEqual([
      'expense_aggregate_record.expense_id',
      'expense_aggregate_record.group_id',
      'expense_aggregate_record.aggregate_version',
      'expense_aggregate_record.envelope_version',
      'expense_aggregate_record.algorithm_id',
      'expense_aggregate_record.schema_version',
      'expense_aggregate_record.key_version',
      'expense_aggregate_record.ciphertext',
      'expense_aggregate_record.nonce',
      'expense_aggregate_record.authentication_tag',
      'expense_aggregate_record.created_at',
      'expense_operation_locator.group_id',
      'expense_operation_locator.locator_digest',
      'expense_operation_locator.request_fingerprint',
      'expense_operation_locator.digest_key_version',
      'expense_operation_locator.expense_id',
    ]);
    expect(columns.rows.every(({ nullable }) => nullable === 'NO')).toBe(true);
  });

  it.each<[string, Record<string, unknown>]>([
    ['版0', { aggregate_version: 0 }],
    ['Envelope版0', { envelope_version: 0 }],
    ['別のalgorithm', { algorithm_id: 'AES-128-GCM' }],
    ['schema版0', { schema_version: 0 }],
    ['空の鍵版', { key_version: '' }],
    ['空の暗号文', { ciphertext: Buffer.alloc(0) }],
    ['11 byteのNonce', { nonce: Buffer.alloc(11) }],
    ['13 byteのNonce', { nonce: Buffer.alloc(13) }],
    ['15 byteのTag', { authentication_tag: Buffer.alloc(15) }],
    ['17 byteのTag', { authentication_tag: Buffer.alloc(17) }],
  ])('支出の表は%sを拒否する', async (_name, override) => {
    await expect(insertExpense(override)).rejects.toMatchObject({
      code: '23514',
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ['31 byteのlocator', { locator_digest: digest(1, 31) }],
    ['33 byteのlocator', { locator_digest: digest(1, 33) }],
    ['31 byteのfingerprint', { request_fingerprint: digest(2, 31) }],
    ['33 byteのfingerprint', { request_fingerprint: digest(2, 33) }],
    ['知らない鍵版', { digest_key_version: 'expense-operation-v2' }],
  ])('再送照合の表は%sを拒否する', async (_name, override) => {
    await insertExpense();

    await expect(insertLocator(override)).rejects.toMatchObject({
      code: '23514',
    });
  });

  it('同じGroupの同じlocatorを1行だけに限り、別のGroupとは衝突しない', async () => {
    await insertExpense();
    await insertExpense({ expense_id: expense2 });
    await insertLocator();

    await expect(insertLocator({ expense_id: expense2 })).rejects.toMatchObject(
      {
        code: '23505',
        constraint: 'expense_operation_locator_pkey',
      },
    );

    const otherGroupExpense = '33333333-3333-4333-8333-333333333333';
    await insertExpense({ expense_id: otherGroupExpense, group_id: groupB });
    await insertLocator({ group_id: groupB, expense_id: otherGroupExpense });
    expect(await count('expense_operation_locator')).toBe(2);
  });

  it('1つの支出に2つ目のlocatorを対応させない', async () => {
    await insertExpense();
    await insertLocator();

    await expect(
      insertLocator({ locator_digest: digest(3) }),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'expense_operation_locator_expense_id_key',
    });
  });

  it('locatorは同じGroupに実在する支出だけを指し、支出と一緒に消える', async () => {
    await expect(insertLocator()).rejects.toMatchObject({ code: '23503' });
    await insertExpense();
    await expect(insertLocator({ group_id: groupB })).rejects.toMatchObject({
      code: '23503',
    });
    await insertLocator();

    await client.query('DELETE FROM expense_aggregate_record');
    expect(await count('expense_operation_locator')).toBe(0);
  });

  it('Downは支出が1件でもあれば何も消さず、空のときだけ戻す', async () => {
    const down = '0015_expense_recording_storage.down.sql';
    await insertExpense();
    await insertLocator();

    await expect(runDown(down)).rejects.toThrow(
      'expense storage down migration requires an empty schema',
    );
    expect(await count('expense_aggregate_record')).toBe(1);
    expect(await count('expense_operation_locator')).toBe(1);

    await client.query('DELETE FROM expense_aggregate_record');
    await runDown(down);
    expect(await tableNames()).toEqual(['app_schema_migrations']);
    expect(await count('app_schema_migrations')).toBe(0);
  });

  describe('Version 16: 1つの支出の複数の操作', () => {
    const down = '0016_expense_operation_records.down.sql';
    const applyOperations = async () =>
      applySqlMigrations(client, [
        await loadMigration(),
        await loadOperationsMigration(),
      ]);
    const uniqueName = 'expense_operation_locator_expense_id_key';
    const indexName = 'expense_operation_locator_group_expense_idx';

    it('既存の行を変えずに、支出の一意制約だけを検索用の索引へ置き換える', async () => {
      await insertExpense();
      await insertLocator();
      const [schemaBefore, rowsBefore] = [await schema(), await rows()];

      expect(await applyOperations()).toEqual({
        appliedVersions: [16],
        skippedVersions: [15],
      });

      const after = await schema();
      expect(after.columns).toEqual(schemaBefore.columns);
      expect(after.constraints).toEqual(
        schemaBefore.constraints.filter(
          ({ conname }) => conname !== uniqueName,
        ),
      );
      expect(
        after.indexes.filter(({ indexname }) => indexname !== indexName),
      ).toEqual(
        schemaBefore.indexes.filter(
          ({ indexname }) => indexname !== uniqueName,
        ),
      );
      expect(
        after.indexes.find(({ indexname }) => indexname === indexName)
          ?.indexdef,
      ).toBe(
        `CREATE INDEX ${indexName} ON ${schemaName}.expense_operation_locator USING btree (group_id, expense_id)`,
      );
      expect(await rows()).toEqual(rowsBefore);
      expect(await applyOperations()).toEqual({
        appliedVersions: [],
        skippedVersions: [15, 16],
      });
    });

    it('1つの支出に複数の操作を記録でき、同じ操作は1件のまま、支出と一緒に消える', async () => {
      await applyOperations();
      await insertExpense();
      await insertExpense({ expense_id: expense2 });
      await insertLocator();
      await insertLocator({ locator_digest: digest(3) });
      await insertLocator({ locator_digest: digest(4) });
      await insertLocator({ locator_digest: digest(5), expense_id: expense2 });

      for (const expense_id of [expense1, expense2])
        await expect(insertLocator({ expense_id })).rejects.toMatchObject({
          code: '23505',
          constraint: 'expense_operation_locator_pkey',
        });
      await expect(
        insertLocator({ group_id: groupB, locator_digest: digest(6) }),
      ).rejects.toMatchObject({ code: '23503' });

      await client.query(
        'DELETE FROM expense_aggregate_record WHERE expense_id = $1',
        [expense1],
      );
      expect((await rows()).operations).toMatchObject([
        { locator_digest: digest(5), expense_id: expense2 },
      ]);
    });

    it('Downは、複数の操作を持つ支出が1つでもあれば何も変えずに拒否する', async () => {
      await applyOperations();
      await insertExpense();
      await insertExpense({ expense_id: expense2 });
      await insertLocator();
      await insertLocator({ locator_digest: digest(3), expense_id: expense2 });
      await insertLocator({ locator_digest: digest(4), expense_id: expense2 });
      const before = [await schema(), await rows()];

      await expect(runDown(down)).rejects.toThrow(
        'expense operation records down migration requires at most one operation per expense',
      );

      expect([await schema(), await rows()]).toEqual(before);
      expect(await applyOperations()).toEqual({
        appliedVersions: [],
        skippedVersions: [15, 16],
      });
    });

    it('Downは、登録だけの支出を残して0015の定義へ戻し、もう一度適用できる', async () => {
      const original = await schema();
      await applyOperations();
      await insertExpense();
      await insertExpense({ expense_id: expense2 });
      await insertLocator();
      await insertLocator({ locator_digest: digest(3), expense_id: expense2 });
      const before = await rows();

      await runDown(down);

      expect(await schema()).toEqual(original);
      expect(await rows()).toEqual(before);
      await expect(
        insertLocator({ locator_digest: digest(4) }),
      ).rejects.toMatchObject({ code: '23505', constraint: uniqueName });
      expect(await applyOperations()).toEqual({
        appliedVersions: [16],
        skippedVersions: [15],
      });
    });
  });

  describe('Version 17: 精算に選べるか', () => {
    const down = '0017_expense_settlement_selectable.down.sql';
    const indexName = 'expense_aggregate_record_group_selectable_idx';
    const expense3 = '33333333-3333-4333-8333-333333333333';
    const applySelectable = async () =>
      applySqlMigrations(client, [
        await loadMigration(),
        await loadOperationsMigration(),
        await loadSelectableMigration(),
      ]);
    beforeEach(async () => {
      await applySqlMigrations(client, [
        await loadMigration(),
        await loadOperationsMigration(),
      ]);
    });

    it('登録だけの支出を「選べる」にし、ほかの定義と値を変えず、以後は値を必須にする', async () => {
      await insertExpense();
      await insertLocator();
      const [schemaBefore, rowsBefore] = [await schema(), await rows()];

      expect(await applySelectable()).toEqual({
        appliedVersions: [17],
        skippedVersions: [15, 16],
      });

      const after = await schema();
      const added = {
        table_name: 'expense_aggregate_record',
        column_name: 'settlement_selectable',
      };
      const isAdded = (c: (typeof after.columns)[number]) =>
        c.column_name === added.column_name;
      expect(after.columns.filter(isAdded)).toEqual([
        { ...added, data_type: 'boolean', is_nullable: 'NO' },
      ]);
      expect(after.columns.filter((c) => !isAdded(c))).toEqual(
        schemaBefore.columns,
      );
      expect(after.constraints).toEqual(schemaBefore.constraints);
      expect(
        after.indexes.filter(({ indexname }) => indexname !== indexName),
      ).toEqual(schemaBefore.indexes);
      expect(await rows()).toEqual({
        ...rowsBefore,
        expenses: rowsBefore.expenses.map((row) => ({
          ...row,
          settlement_selectable: true,
        })),
      });
      await expect(
        insertExpense({ expense_id: expense2 }),
      ).rejects.toMatchObject({
        code: '23502',
        column: 'settlement_selectable',
      });
      expect(await applySelectable()).toEqual({
        appliedVersions: [],
        skippedVersions: [15, 16, 17],
      });
    });

    it('Upは、変更済みの支出が1件でもあれば何も変えずに拒否する', async () => {
      await insertExpense();
      await insertExpense({
        expense_id: expense2,
        aggregate_version: 2,
        schema_version: 2,
      });
      const before = [await schema(), await rows()];

      await expect(applySelectable()).rejects.toThrow(
        'expense settlement selectable migration requires only unchanged expenses',
      );

      expect([await schema(), await rows()]).toEqual(before);
      expect(await count('app_schema_migrations')).toBe(2);
    });

    it('選べる支出だけを、登録の古い順、同時刻は支出IDの昇順に、並べ替えずに索引から読める', async () => {
      await applySelectable();
      const first = '2026-12-25T00:00:00.000Z';
      await insertExpense({ settlement_selectable: true });
      await insertExpense({
        expense_id: expense3,
        created_at: first,
        settlement_selectable: true,
      });
      await insertExpense({
        expense_id: expense2,
        created_at: first,
        settlement_selectable: true,
      });
      await insertExpense({
        expense_id: '44444444-4444-4444-8444-444444444444',
        settlement_selectable: false,
      });
      await insertExpense({
        expense_id: '55555555-5555-4555-8555-555555555555',
        group_id: groupB,
        settlement_selectable: true,
      });
      const sql = `SELECT expense_id FROM expense_aggregate_record
        WHERE group_id = '${groupA}' AND settlement_selectable
          AND (created_at, expense_id) > ('-infinity', '${groupA}')
        ORDER BY created_at, expense_id LIMIT 101`;

      await client.query('SET enable_seqscan = off');
      await client.query('SET enable_bitmapscan = off');
      try {
        const plan = (
          await client.query<Record<'QUERY PLAN', string>>(`EXPLAIN ${sql}`)
        ).rows
          .map((row) => row['QUERY PLAN'])
          .join('\n');
        expect(plan).toContain(indexName);
        expect(plan).not.toContain('Sort');
        expect(plan).not.toContain('Filter');
      } finally {
        await client.query('RESET enable_seqscan');
        await client.query('RESET enable_bitmapscan');
      }
      expect((await client.query(sql)).rows).toEqual(
        [expense2, expense3, expense1].map((expense_id) => ({ expense_id })),
      );
    });

    it('Downは、精算の出来事を持つ支出が1件でもあれば何も変えずに拒否する', async () => {
      await applySelectable();
      await insertExpense({ settlement_selectable: true });
      await insertExpense({
        expense_id: expense2,
        aggregate_version: 3,
        schema_version: 3,
        settlement_selectable: true,
      });
      const before = [await schema(), await rows()];

      await expect(runDown(down)).rejects.toThrow(
        'expense settlement selectable down migration requires no settlement history',
      );

      expect([await schema(), await rows()]).toEqual(before);
      expect(await count('app_schema_migrations')).toBe(3);
    });

    it('Downは、訂正・取消だけの支出を残して0016の定義へ戻し、登録だけならもう一度適用できる', async () => {
      const original = await schema();
      await insertExpense();
      await applySelectable();
      await insertExpense({
        expense_id: expense2,
        aggregate_version: 2,
        schema_version: 2,
        settlement_selectable: false,
      });

      await runDown(down);

      expect(await schema()).toEqual(original);
      expect(
        (await rows()).expenses.map((row) => row.aggregate_version),
      ).toEqual(['1', '2']);
      await client.query(
        'DELETE FROM expense_aggregate_record WHERE aggregate_version > 1',
      );
      expect(await applySelectable()).toEqual({
        appliedVersions: [17],
        skippedVersions: [15, 16],
      });
    });
  });
});
