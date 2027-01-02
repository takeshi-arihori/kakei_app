import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { ExpenseRegistration } from '../src/expense-recording/application/expense-registration-store.js';
import { GroupExpense } from '../src/expense-recording/domain/group-expense.js';
import {
  ExpenseRecordUnavailable,
  openExpenseRecord,
  sealExpenseRecord,
  sealRevisedExpenseRecord,
  type ProtectedExpenseRecord,
} from '../src/expense-recording/infrastructure/expense-record-protection.js';
import { applySqlMigrations } from '../src/group-management/infrastructure/postgres/sql-migration.js';
import {
  createProtectedRecordCodec,
  importProtectedRecordKey,
} from '../src/shared/infrastructure/protected-record/index.js';

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://kakei:kakei_local_password@localhost:5432/kakei_test';

const groupId = '99999999-9999-4999-8999-999999999999';
const expense1 = '11111111-1111-4111-8111-111111111111';
const expense2 = '22222222-2222-4222-8222-222222222222';
const participantA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const participantB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const registrationOf = (id: string): ExpenseRegistration => ({
  expense: GroupExpense.register({
    id,
    groupId,
    sourceOwnerSubject: 'test-actor-399',
    occurredOn: '2026-12-01',
    amount: 987_653,
    description: 'test-description-399',
    payerParticipantId: participantA,
    participants: [
      { participantId: participantA, joinOrder: 1, percentage: 70 },
      { participantId: participantB, joinOrder: 2, percentage: 30 },
    ],
  }),
  registeredAt: '2026-12-26T01:02:03.456Z',
});

describe('支出の暗号化した行のPostgreSQL往復', () => {
  const client = new Client({ connectionString: TEST_DATABASE_URL });
  const schemaName = `test_issue_399_${process.pid}`;
  const key = importProtectedRecordKey(new Uint8Array(32).fill(99));
  let sealCount = 0;
  const codec = createProtectedRecordCodec({
    keyPort: {
      allocateForSeal() {
        sealCount += 1;
        const nonce = new Uint8Array(12);
        nonce[11] = sealCount;
        return Promise.resolve({
          status: 'allocated',
          key,
          keyVersion: 'test-key-v1',
          nonce,
          sealCount: BigInt(sealCount),
        });
      },
      readKey: () =>
        Promise.resolve({ status: 'available', key, lifecycle: 'current' }),
      requestRotation: () => Promise.resolve(),
    },
  });

  const save = async (registration: ExpenseRegistration): Promise<void> => {
    const record = await sealExpenseRecord(codec, registration);
    await client.query(
      `INSERT INTO expense_aggregate_record (
         expense_id, group_id, aggregate_version, envelope_version,
         algorithm_id, schema_version, key_version, ciphertext, nonce,
         authentication_tag, created_at, settlement_selectable
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        record.expenseId,
        record.groupId,
        record.aggregateVersion,
        record.envelopeVersion,
        record.algorithmId,
        record.schemaVersion,
        record.keyVersion,
        record.ciphertext,
        record.nonce,
        record.authenticationTag,
        record.createdAt,
        record.settlementSelectable,
      ],
    );
  };

  /** 登録した行を、変わった後の支出で置き換える。 */
  const replace = async (stored: ExpenseRegistration): Promise<void> => {
    const record = await sealRevisedExpenseRecord(codec, stored);
    await client.query(
      `UPDATE expense_aggregate_record
          SET aggregate_version = $2, schema_version = $3, key_version = $4,
              ciphertext = $5, nonce = $6, authentication_tag = $7,
              settlement_selectable = $8
        WHERE expense_id = $1`,
      [
        record.expenseId,
        record.aggregateVersion,
        record.schemaVersion,
        record.keyVersion,
        record.ciphertext,
        record.nonce,
        record.authenticationTag,
        record.settlementSelectable,
      ],
    );
  };

  const load = async (expenseId: string): Promise<ProtectedExpenseRecord> => {
    const { rows } = await client.query<{
      expense_id: string;
      group_id: string;
      aggregate_version: string;
      envelope_version: number;
      algorithm_id: string;
      schema_version: string;
      key_version: string;
      ciphertext: Buffer;
      nonce: Buffer;
      authentication_tag: Buffer;
      created_at: Date;
      settlement_selectable: boolean;
    }>('SELECT * FROM expense_aggregate_record WHERE expense_id = $1', [
      expenseId,
    ]);
    const [row] = rows;
    return {
      expenseId: row.expense_id,
      groupId: row.group_id,
      aggregateVersion: BigInt(row.aggregate_version),
      envelopeVersion: BigInt(row.envelope_version),
      algorithmId: row.algorithm_id,
      schemaVersion: BigInt(row.schema_version),
      keyVersion: row.key_version,
      ciphertext: row.ciphertext,
      nonce: row.nonce,
      authenticationTag: row.authentication_tag,
      createdAt: row.created_at,
      settlementSelectable: row.settlement_selectable,
    };
  };

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA ${schemaName}`);
    await client.query(`SET search_path TO ${schemaName}`);
    await applySqlMigrations(
      client,
      await Promise.all(
        [
          '0015_expense_recording_storage',
          '0016_expense_operation_records',
          '0017_expense_settlement_selectable',
        ].map(async (name) => ({
          version: Number(name.slice(0, 4)),
          name,
          sql: await readFile(
            resolve(
              import.meta.dirname,
              `../migrations/expense-recording/${name}.sql`,
            ),
            'utf8',
          ),
        })),
      ),
    );
  });

  beforeEach(async () => {
    await client.query('DELETE FROM expense_aggregate_record');
    await save(registrationOf(expense1));
    await save(registrationOf(expense2));
  });

  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    await client.end();
  });

  it('保存した行を読み戻すと、登録した支出と登録時刻に戻る', async () => {
    expect(await openExpenseRecord(codec, await load(expense1))).toEqual(
      registrationOf(expense1),
    );
  });

  it('訂正・取消した支出で行を置き換えて読み戻すと、履歴ごと同じ支出に戻り、業務の値は平文で現れない', async () => {
    const { expense, registeredAt } = registrationOf(expense1);
    const actor = {
      subject: 'test-owner-428',
      participantId: participantB,
      joinOrder: 2,
      isCurrentOwner: true,
    };
    const revised = expense
      .correctBeforeSettlement({
        expectedVersion: 1,
        actor,
        at: new Date('2026-12-27T01:02:03.456Z'),
        reason: 'test-reason-428',
        occurredOn: '2026-12-02',
        amount: 876_543,
        description: 'test-description-428',
        payerParticipantId: participantB,
        percentages: [
          { participantId: participantA, percentage: 0 },
          { participantId: participantB, percentage: 100 },
        ],
      })
      .cancelBeforeSettlement({
        expectedVersion: 2,
        actor,
        at: new Date('2026-12-28T01:02:03.456Z'),
        reason: null,
      });
    await replace({ expense: revised, registeredAt });

    expect(await openExpenseRecord(codec, await load(expense1))).toEqual({
      expense: revised,
      registeredAt,
    });
    const { rows } = await client.query<{ content: string }>(
      `SELECT concat_ws('|', to_jsonb(r)::text, encode(ciphertext, 'escape'))
              AS content
         FROM expense_aggregate_record r WHERE expense_id = $1`,
      [expense1],
    );
    expect(rows).toHaveLength(1);
    for (const secret of [
      'test-owner-428',
      'test-reason-428',
      'test-description-428',
      '876543',
      '2026-12-27',
      'Cancelled',
      participantB,
    ]) {
      expect(rows[0].content).not.toContain(secret);
    }
  });

  it('精算の出来事を持つ支出で行を置き換えて読み戻すと同じ支出に戻り、平文には選べるかだけが現れる', async () => {
    const { expense, registeredAt } = registrationOf(expense1);
    const caseId = '77777777-7777-4777-8777-777777777777';
    const at = new Date('2026-12-27T01:02:03.456Z');
    const started = expense.startSettlement({ expectedVersion: 1, caseId, at });

    for (const [stored, selectable] of [
      [started, false],
      [started.releaseFromSettlement({ caseId, at }), true],
      [started.completeSettlement({ caseId, at }), false],
    ] as const) {
      await replace({ expense: stored, registeredAt });
      const record = await load(expense1);

      expect(record).toMatchObject({
        schemaVersion: 3n,
        settlementSelectable: selectable,
      });
      expect(await openExpenseRecord(codec, record)).toEqual({
        expense: stored,
        registeredAt,
      });
      const { rows } = await client.query<{ content: string }>(
        `SELECT concat_ws('|', to_jsonb(r)::text, encode(ciphertext, 'escape'))
                AS content
           FROM expense_aggregate_record r WHERE expense_id = $1`,
        [expense1],
      );
      for (const secret of [
        caseId,
        '2026-12-27',
        'Started',
        'Released',
        'Completed',
      ])
        expect(rows[0].content).not.toContain(secret);
    }
  });

  it('保存した行のどの列にも、業務の値が平文で現れない', async () => {
    const { rows } = await client.query<{ content: string }>(
      `SELECT concat_ws('|', to_jsonb(r)::text, encode(ciphertext, 'escape'))
              AS content
         FROM expense_aggregate_record r`,
    );

    expect(rows).toHaveLength(2);
    for (const { content } of rows) {
      expect(content).toContain(groupId);
      for (const secret of [
        'test-actor-399',
        'test-description-399',
        '987653',
        '2026-12-01',
        participantA,
        participantB,
      ]) {
        expect(content).not.toContain(secret);
      }
    }
  });

  it.each([
    [
      '別の支出の暗号文に入れ替えた',
      `UPDATE expense_aggregate_record AS target
          SET ciphertext = source.ciphertext, nonce = source.nonce,
              authentication_tag = source.authentication_tag
         FROM expense_aggregate_record AS source
        WHERE target.expense_id = '${expense1}'
          AND source.expense_id = '${expense2}'`,
    ],
    [
      '別のGroupへ移した',
      `UPDATE expense_aggregate_record
          SET group_id = '88888888-8888-4888-8888-888888888888'
        WHERE expense_id = '${expense1}'`,
    ],
    [
      'created_atを書き換えた',
      `UPDATE expense_aggregate_record
          SET created_at = created_at + interval '1 millisecond'
        WHERE expense_id = '${expense1}'`,
    ],
    [
      '選べるかを書き換えた',
      `UPDATE expense_aggregate_record SET settlement_selectable = false
        WHERE expense_id = '${expense1}'`,
    ],
  ])('DB上で%s行を拒否する', async (_name, sql) => {
    expect((await client.query(sql)).rowCount).toBe(1);

    await expect(
      openExpenseRecord(codec, await load(expense1)),
    ).rejects.toBeInstanceOf(ExpenseRecordUnavailable);
  });
});
