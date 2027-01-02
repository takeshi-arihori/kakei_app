import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { Client, Pool, type PoolClient } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import type { ExpenseRegistrationMembershipPort } from '../src/expense-recording/application/expense-registration-membership-port.js';
import {
  actorAccessIndexDigestInput,
  type GroupPolicyDigestPort,
} from '../src/group-management/application/group-policy-digest.js';
import {
  ActorSubject,
  CloseIntentId,
  Group,
  GroupId,
  InvitationId,
  ParticipantId,
  UtcInstant,
  type GroupCloseContext,
} from '../src/group-management/domain/group.js';
import {
  ExpenseMembershipUnavailable,
  PostgresExpenseChangeMembership,
  PostgresExpenseDetailViewingMembership,
  PostgresExpenseRegistrationMembership,
  PostgresExpenseViewingMembership,
  type ExpenseMembershipIntegritySignal,
} from '../src/group-management/infrastructure/postgres/expense-membership-confirmation.js';
import { PostgresGroupStateWriter } from '../src/group-management/infrastructure/postgres/group-state-writer.js';
import type { GroupSqlQuery } from '../src/group-management/infrastructure/postgres/group-storage-contracts.js';
import {
  PostgresSettlementOperationMembership,
  PostgresSettlementViewingMembership,
  SettlementMembershipUnavailable,
  type SettlementMembershipIntegritySignal,
} from '../src/group-management/infrastructure/postgres/settlement-membership-confirmation.js';
import { applySqlMigrations } from '../src/group-management/infrastructure/postgres/sql-migration.js';
import {
  createProtectedRecordCodec,
  encodeCanonicalAad,
  importProtectedRecordKey,
  importPurposeSeparatedDigest,
} from '../src/shared/infrastructure/protected-record/index.js';
import {
  createTestGroupActorMembershipIndexKeys,
  groupActorMembershipIndexMigration,
} from './support/group-actor-membership-index.js';
import {
  createTestGroupInvitationRecipientIndexKeys,
  groupInvitationRecipientIndexMigration,
} from './support/group-invitation-recipient-index.js';

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://kakei:kakei_local_password@localhost:5432/kakei_test';

const migration = async (version: 1 | 2, file: string) => ({
  version,
  name: file.slice(5).replaceAll('_', '-'),
  sql: await readFile(
    resolve(import.meta.dirname, `../migrations/group-management/${file}.sql`),
    'utf8',
  ),
});

/** 書込と確認で共有するGroup単位の用途鍵のFake。Groupの有無を知らない。 */
const accessDigests: GroupPolicyDigestPort = {
  digest: (input) =>
    Promise.resolve({
      digest: importPurposeSeparatedDigest(
        createHash('sha256')
          .update(input.purpose)
          .update(input.groupId)
          .update(input.canonicalInput)
          .digest(),
      ),
      digestKeyVersion: 'test-access-v1',
    }),
};

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(383_000 + n).padStart(12, '0')}`;
const at = (day: number) => UtcInstant.from(new Date(Date.UTC(2026, 11, day)));
const owner = ActorSubject.from('expense-383-owner');
const me = ActorSubject.from('expense-383-me');
const other = ActorSubject.from('expense-383-other');
const groupId = GroupId.from(uuid(1));
const closeIntentId = CloseIntentId.from(uuid(2));

const invite = (group: Group, target: ActorSubject, n: number): Group =>
  group.inviteParticipant({
    actorSubject: owner,
    targetSubject: target,
    invitationId: InvitationId.from(uuid(100 + n)),
    createdAt: at(1),
  }).group;
const accept = (group: Group, subject: ActorSubject, n: number): Group =>
  group.acceptInvitation({
    actorSubject: subject,
    invitationId: InvitationId.from(uuid(100 + n)),
    participantId: ParticipantId.from(uuid(10 + n)),
    acceptedAt: at(2),
  }).group;
const alone = Group.create({
  id: groupId,
  creatorSubject: owner,
  initialParticipantId: ParticipantId.from(uuid(11)),
  createdAt: at(1),
});
/** ownerとmeがActiveで、otherは招待中のGroup。 */
const joined = invite(accept(invite(alone, me, 2), me, 2), other, 3);
const left = joined.leave({
  actorSubject: me,
  participantId: ParticipantId.from(uuid(12)),
  leftAt: at(3),
}).group;
/** Ownerがownerからmeへ交代したGroup。 */
const transferred = joined.transferOwnership({
  actorSubject: owner,
  targetParticipantId: ParticipantId.from(uuid(12)),
}).group;
const closing = joined.startClosing({
  actorSubject: owner,
  closeIntentId,
  cutoff: at(3),
}).group;
const archived = (['ExpenseRecording', 'Settlement'] as GroupCloseContext[])
  .reduce(
    (group, context) =>
      group.recordCloseFenceReceipt({
        kind: 'CloseFenceInstalled',
        groupId,
        closeIntentId,
        context,
        cutoff: at(3),
        fenceVersion: 1,
        eligible: true,
        completedAt: at(3),
      }).group,
    closing,
  )
  .archive({ actorSubject: owner, closeIntentId, archivedAt: at(4) }).group;

const participant = (joinOrder: number) => ({
  participantId: uuid(10 + joinOrder),
  joinOrder,
});
const both = {
  kind: 'Confirmed',
  participants: [participant(1), participant(2)],
};
const viewable = { kind: 'Confirmed' };
const notAvailable = { kind: 'NotAvailable' };
const changeable = (joinOrder: number, isCurrentOwner: boolean) => ({
  kind: 'Confirmed',
  ...participant(joinOrder),
  isCurrentOwner,
});
const detailed = (isCurrentOwner: boolean, isGroupActive: boolean) => ({
  kind: 'Confirmed',
  isCurrentOwner,
  isGroupActive,
});

const settlementViewable = (
  joinOrder: number,
  isOwner: boolean,
  isGroupActive: boolean,
) => ({
  kind: 'Confirmed',
  ...participant(joinOrder),
  isOwner,
  isGroupActive,
});

type Purpose =
  | 'registration'
  | 'viewing'
  | 'change'
  | 'detail'
  | 'settlementOperation'
  | 'settlementViewing';
const purposes: Purpose[] = [
  'registration',
  'viewing',
  'change',
  'detail',
  'settlementOperation',
  'settlementViewing',
];
const isForSettlement = (purpose: Purpose) => purpose.startsWith('settlement');

describe('支出と精算のための在籍確認（#383・#426・#454）', () => {
  const admin = new Pool({ connectionString: TEST_DATABASE_URL });
  let sequence = 0;
  let schemaName = '';
  let pool: Pool;
  let writer: PostgresGroupStateWriter;
  // Expense RecordingのPortとしてそのまま使えることを、型検査と実行の両方で確かめる。
  let registration: ExpenseRegistrationMembershipPort<GroupSqlQuery>;
  let viewing: PostgresExpenseViewingMembership;
  let change: PostgresExpenseChangeMembership;
  let detail: PostgresExpenseDetailViewingMembership;
  let settlementOperation: PostgresSettlementOperationMembership;
  let settlementViewing: PostgresSettlementViewingMembership;
  let decryptions = 0;
  let keyLost = false;
  let signals: (
    ExpenseMembershipIntegritySignal | SettlementMembershipIntegritySignal
  )[] = [];

  beforeAll(async () => {
    await admin.query('SELECT 1');
  });

  beforeEach(async () => {
    schemaName = `test_issue_383_${process.pid}_${sequence++}`;
    await admin.query(`CREATE SCHEMA ${schemaName}`);
    const options = `-c search_path=${schemaName}`;
    const setup = new Client({ connectionString: TEST_DATABASE_URL, options });
    await setup.connect();
    try {
      await applySqlMigrations(setup, [
        await migration(1, '0001_group_management_storage'),
        await migration(2, '0002_group_locator_v2'),
        await groupActorMembershipIndexMigration(),
        await groupInvitationRecipientIndexMigration(),
      ]);
    } finally {
      await setup.end();
    }
    pool = new Pool({ connectionString: TEST_DATABASE_URL, options });
    decryptions = 0;
    keyLost = false;
    signals = [];
    let recordId = 1_000;
    let sealCount = 0n;
    const key = importProtectedRecordKey(new Uint8Array(32).fill(83));
    const codec = createProtectedRecordCodec({
      keyPort: {
        allocateForSeal: () =>
          Promise.resolve({
            status: 'allocated' as const,
            key,
            keyVersion: 'test-data-v1',
            nonce: randomBytes(12),
            sealCount: (sealCount += 1n),
          }),
        readKey: () => {
          decryptions += 1;
          return Promise.resolve(
            keyLost
              ? { status: 'key-lost' as const }
              : {
                  status: 'available' as const,
                  key,
                  lifecycle: 'current' as const,
                },
          );
        },
        requestRotation: () => Promise.resolve(),
      },
    });
    writer = new PostgresGroupStateWriter({
      codec,
      accessIndexDigests: accessDigests,
      membershipIndexKeys: createTestGroupActorMembershipIndexKeys(),
      recipientIndexKeys: createTestGroupInvitationRecipientIndexKeys(),
      now: () => new Date('2026-12-02T00:00:00.000Z'),
      nextRecordId: () => uuid((recordId += 1)),
    });
    const dependencies = {
      codec,
      encodeAad: encodeCanonicalAad,
      accessIndexDigests: accessDigests,
      onDeniedIndexHit: (signal: (typeof signals)[number]) => {
        signals.push(signal);
      },
    };
    registration = new PostgresExpenseRegistrationMembership(dependencies);
    viewing = new PostgresExpenseViewingMembership(dependencies);
    change = new PostgresExpenseChangeMembership(dependencies);
    detail = new PostgresExpenseDetailViewingMembership(dependencies);
    settlementOperation = new PostgresSettlementOperationMembership(
      dependencies,
    );
    settlementViewing = new PostgresSettlementViewingMembership(dependencies);
  });

  afterEach(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
  });

  afterAll(async () => {
    await admin.end();
  });

  const persistWith = async (
    client: PoolClient,
    group: Group,
    expectedVersion: number | 'Absent',
  ) => {
    const outcome = await writer.persist(client, {
      group,
      expectedVersion,
      stateChanged: true,
      membershipChanges: [],
      invitationChanges: [],
      groupCloseChanges: [],
      result: {
        kind: 'GroupCreated',
        groupId,
        participantId: ParticipantId.from(uuid(11)),
      },
    });
    expect(outcome.kind).toBe('Committed');
  };

  /** 呼出し側（Expense Recording、Settlement）が所有するTransaction。終わり方は`work`が決める。 */
  const inTransaction = async <T>(
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      return await work(client);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  };

  const save = (group: Group, expectedVersion: number | 'Absent' = 'Absent') =>
    inTransaction(async (client) => {
      await persistWith(client, group, expectedVersion);
      await client.query('COMMIT');
    });

  /** query 1つだけを貸して確認する。 */
  const confirmWith = async (
    client: PoolClient,
    purpose: Purpose,
    actor: ActorSubject,
    statements: string[] = [],
  ): Promise<unknown> => {
    const port = {
      registration,
      viewing,
      change,
      detail,
      settlementOperation,
      settlementViewing,
    }[purpose];
    const prepared = await port.prepare({
      groupId: groupId.value,
      actorSubject: actor.value,
    });
    const borrowed: GroupSqlQuery = {
      query: (sql, values) => {
        statements.push(sql.trim());
        return client.query(sql, values as unknown[]);
      },
    };
    return prepared.confirm(borrowed);
  };
  const confirm = (purpose: Purpose, actor: ActorSubject) =>
    inTransaction((client) => confirmWith(client, purpose, actor));

  const pidOf = async (client: PoolClient) =>
    (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
      .rows[0].pid;

  /** `blocker`のLockを待つ接続が現れるまで待つ。 */
  const waitUntilBlockedBy = async (blocker: number) => {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const waiting = await admin.query(
        'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
        [blocker],
      );
      if (waiting.rowCount === 1) return;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error('no connection waited for the lock');
  };

  /** 別接続の変更が確定する直前に確認を始め、Lock待ちにしてから変更を確定する。 */
  const confirmAfterWaiting = (
    purpose: Purpose,
    actor: ActorSubject,
    change: (client: PoolClient) => Promise<unknown>,
  ) =>
    inTransaction(async (changing) => {
      const pid = await pidOf(changing);
      await change(changing);
      const pending = confirm(purpose, actor);
      pending.catch(() => undefined);
      await waitUntilBlockedBy(pid);
      await changing.query('COMMIT');
      return await pending;
    });

  const lockForUpdate = (client: PoolClient) =>
    client.query(
      'SELECT 1 FROM group_aggregate_record WHERE group_id = $1 FOR UPDATE NOWAIT',
      [groupId.value],
    );

  describe('状態ごとの結果', () => {
    it.each<[string, Group[], ActorSubject, unknown, unknown, number]>([
      ['ActiveのOwner', [joined], owner, both, viewable, 2],
      ['Activeの参加者', [joined], me, both, viewable, 2],
      ['Closing中の参加者', [joined, closing], me, notAvailable, viewable, 2],
      [
        'ArchivedのownerAtArchive',
        [joined, archived],
        owner,
        notAvailable,
        viewable,
        2,
      ],
      [
        'Archivedの元参加者',
        [joined, archived],
        me,
        notAvailable,
        notAvailable,
        0,
      ],
      ['退出した人', [joined, left], me, notAvailable, notAvailable, 0],
      ['招待中の人', [joined], other, notAvailable, notAvailable, 0],
      ['参加していない人', [alone], me, notAvailable, notAvailable, 0],
      ['不在のGroup', [], me, notAvailable, notAvailable, 0],
    ])(
      '%sの登録・参照の結果と、復号の有無',
      async (_, groups, actor, registered, viewed, expectedDecryptions) => {
        for (const [index, group] of groups.entries()) {
          await save(group, index === 0 ? 'Absent' : index);
        }
        decryptions = 0;

        expect(await confirm('registration', actor)).toEqual(registered);
        expect(await confirm('viewing', actor)).toEqual(viewed);
        expect(decryptions).toBe(expectedDecryptions);
        expect(signals).toEqual([]);
      },
    );

    it.each<[string, Group[], ActorSubject, unknown, unknown, number]>([
      [
        'ActiveのOwner',
        [joined],
        owner,
        changeable(1, true),
        detailed(true, true),
        2,
      ],
      [
        'Activeの参加者',
        [joined],
        me,
        changeable(2, false),
        detailed(false, true),
        2,
      ],
      [
        'Closing中のOwner',
        [joined, closing],
        owner,
        notAvailable,
        detailed(true, false),
        2,
      ],
      [
        'ArchivedのownerAtArchive',
        [joined, archived],
        owner,
        notAvailable,
        detailed(false, false),
        2,
      ],
      ['退出した人', [joined, left], me, notAvailable, notAvailable, 0],
      ['招待中の人', [joined], other, notAvailable, notAvailable, 0],
      ['参加していない人', [alone], me, notAvailable, notAvailable, 0],
      ['不在のGroup', [], me, notAvailable, notAvailable, 0],
    ])(
      '%sの変更・詳細の結果と、復号の有無',
      async (_, groups, actor, changed, viewed, expectedDecryptions) => {
        for (const [index, group] of groups.entries()) {
          await save(group, index === 0 ? 'Absent' : index);
        }
        decryptions = 0;

        expect(await confirm('change', actor)).toEqual(changed);
        expect(await confirm('detail', actor)).toEqual(viewed);
        expect(decryptions).toBe(expectedDecryptions);
        expect(signals).toEqual([]);
      },
    );

    it.each<[string, Group[], ActorSubject, unknown, unknown, number]>([
      [
        'ActiveのOwner',
        [joined],
        owner,
        changeable(1, true),
        settlementViewable(1, true, true),
        2,
      ],
      [
        'Activeの参加者',
        [joined],
        me,
        changeable(2, false),
        settlementViewable(2, false, true),
        2,
      ],
      [
        'Closing中のOwner',
        [joined, closing],
        owner,
        notAvailable,
        settlementViewable(1, true, false),
        2,
      ],
      [
        'Closing中の参加者',
        [joined, closing],
        me,
        notAvailable,
        settlementViewable(2, false, false),
        2,
      ],
      [
        'ArchivedのownerAtArchive',
        [joined, archived],
        owner,
        notAvailable,
        settlementViewable(1, true, false),
        2,
      ],
      ...(
        [
          ['Archivedの元参加者', [joined, archived], me],
          ['退出した人', [joined, left], me],
          ['招待中の人', [joined], other],
          ['参加していない人', [alone], me],
          ['不在のGroup', [], me],
        ] as [string, Group[], ActorSubject][]
      ).map((row): [...typeof row, unknown, unknown, number] => [
        ...row,
        notAvailable,
        notAvailable,
        0,
      ]),
    ])(
      '%sの精算の操作・参照の結果と、復号の有無',
      async (_, groups, actor, operated, viewed, expectedDecryptions) => {
        for (const [index, group] of groups.entries()) {
          await save(group, index === 0 ? 'Absent' : index);
        }
        decryptions = 0;

        expect(await confirm('settlementOperation', actor)).toEqual(operated);
        expect(await confirm('settlementViewing', actor)).toEqual(viewed);
        expect(decryptions).toBe(expectedDecryptions);
        expect(signals).toEqual([]);
      },
    );
  });

  describe('Lockの競合', () => {
    it.each(purposes)(
      '索引のmissは、他の接続がGroupを固定していても待たない（%s）',
      async (purpose) => {
        await save(joined);

        await inTransaction(async (holder) => {
          await lockForUpdate(holder);
          await expect(confirm(purpose, other)).resolves.toEqual(notAvailable);
        });
      },
      5_000,
    );

    it.each(purposes)(
      '先に確定した退出を反映し、復号も通知もしない（%s）',
      async (purpose) => {
        await save(joined);
        decryptions = 0;

        const result = await confirmAfterWaiting(purpose, me, (client) =>
          persistWith(client, left, 1),
        );

        expect(result).toEqual(notAvailable);
        expect(decryptions).toBe(0);
        expect(signals).toEqual([]);
      },
    );

    it.each(purposes)(
      'Lock待ちの間に削除されたGroupは、復号せずNotAvailableにする（%s）',
      async (purpose) => {
        await save(joined);
        decryptions = 0;

        const result = await confirmAfterWaiting(purpose, me, (client) =>
          client.query(
            'DELETE FROM group_aggregate_record WHERE group_id = $1',
            [groupId.value],
          ),
        );

        expect(result).toEqual(notAvailable);
        expect(decryptions).toBe(0);
      },
    );

    it('先に確定したClosing開始では登録を断り、参照は通す', async () => {
      await save(joined);

      await expect(
        confirmAfterWaiting('registration', me, (client) =>
          persistWith(client, closing, 1),
        ),
      ).resolves.toEqual(notAvailable);
      await expect(confirm('viewing', me)).resolves.toEqual(viewable);
      expect(signals).toEqual([]);
    });

    it('先に確定した参加者の増加を、登録の全員へ含める', async () => {
      await save(joined);

      await expect(
        confirmAfterWaiting('registration', me, (client) =>
          persistWith(client, accept(joined, other, 3), 1),
        ),
      ).resolves.toEqual({
        kind: 'Confirmed',
        participants: [participant(1), participant(2), participant(3)],
      });
    });

    it.each<[string, Purpose, Group, unknown]>([
      ['Closing開始', 'change', closing, notAvailable],
      ['Closing開始', 'detail', closing, detailed(false, false)],
      ['Owner移譲', 'change', transferred, changeable(2, true)],
      ['Owner移譲', 'detail', transferred, detailed(true, true)],
      ['Closing開始', 'settlementOperation', closing, notAvailable],
      [
        'Closing開始',
        'settlementViewing',
        closing,
        settlementViewable(2, false, false),
      ],
      ['Owner移譲', 'settlementOperation', transferred, changeable(2, true)],
      [
        'Owner移譲',
        'settlementViewing',
        transferred,
        settlementViewable(2, true, true),
      ],
    ])(
      '先に確定した%sを、結果へ反映する（%s）',
      async (_, purpose, changed, expected) => {
        await save(joined);

        await expect(
          confirmAfterWaiting(purpose, me, (client) =>
            persistWith(client, changed, 1),
          ),
        ).resolves.toEqual(expected);
        expect(signals).toEqual([]);
      },
    );

    const beforeOperation = changeable(2, false);
    const beforeViewing = settlementViewable(2, false, true);
    it.each<[string, Purpose, Group, unknown, unknown]>([
      ...(['change', 'settlementOperation'] as const).flatMap(
        (purpose): [string, Purpose, Group, unknown, unknown][] => [
          ['退出', purpose, left, beforeOperation, notAvailable],
          ['Closing開始', purpose, closing, beforeOperation, notAvailable],
          [
            'Owner移譲',
            purpose,
            transferred,
            beforeOperation,
            changeable(2, true),
          ],
        ],
      ),
      ['退出', 'settlementViewing', left, beforeViewing, notAvailable],
      [
        'Closing開始',
        'settlementViewing',
        closing,
        beforeViewing,
        settlementViewable(2, false, false),
      ],
      [
        'Owner移譲',
        'settlementViewing',
        transferred,
        beforeViewing,
        settlementViewable(2, true, true),
      ],
    ])(
      '確認の後に始めた%sは、呼出し側のcommitまで待つ（%s）',
      async (_, purpose, changed, before, after) => {
        await save(joined);

        await inTransaction(async (borrower) => {
          const pid = await pidOf(borrower);
          await expect(confirmWith(borrower, purpose, me)).resolves.toEqual(
            before,
          );
          let settled = false;
          const changing = save(changed, 1).finally(() => {
            settled = true;
          });
          changing.catch(() => undefined);
          await waitUntilBlockedBy(pid);
          expect(settled).toBe(false);

          await borrower.query('COMMIT');
          await changing;
        });

        await expect(confirm(purpose, me)).resolves.toEqual(after);
      },
    );

    it.each([
      ['退出', left],
      ['Closing開始', closing],
    ])('確認の後に始めた%sは、呼出し側のcommitまで待つ', async (_, changed) => {
      await save(joined);

      await inTransaction(async (borrower) => {
        const pid = await pidOf(borrower);
        await expect(
          confirmWith(borrower, 'registration', me),
        ).resolves.toEqual(both);
        let settled = false;
        const changing = save(changed, 1).finally(() => {
          settled = true;
        });
        changing.catch(() => undefined);
        await waitUntilBlockedBy(pid);
        expect(settled).toBe(false);

        await borrower.query('COMMIT');
        await changing;
      });

      await expect(confirm('registration', me)).resolves.toEqual(notAvailable);
    });

    it('確認どうしは待たずに並行する', async () => {
      await save(joined);

      await inTransaction(async (first) => {
        await expect(confirmWith(first, 'registration', me)).resolves.toEqual(
          both,
        );
        await expect(confirm('registration', owner)).resolves.toEqual(both);
        await expect(confirm('viewing', me)).resolves.toEqual(viewable);
        await expect(confirm('change', me)).resolves.toEqual(
          changeable(2, false),
        );
        await expect(confirm('detail', me)).resolves.toEqual(
          detailed(false, true),
        );
        await expect(confirm('settlementOperation', me)).resolves.toEqual(
          changeable(2, false),
        );
        await expect(confirm('settlementViewing', me)).resolves.toEqual(
          settlementViewable(2, false, true),
        );
      });
    }, 5_000);
  });

  describe('Transactionの所有', () => {
    it.each(purposes)(
      'SELECTだけを発行し、Transactionと行のLockを呼出し側に残す（%s）',
      async (purpose) => {
        await save(joined);
        const statements: string[] = [];

        await inTransaction(async (borrower) => {
          await borrower.query('CREATE TABLE borrower_write (id integer)');
          await confirmWith(borrower, purpose, me, statements);

          await expect(inTransaction(lockForUpdate)).rejects.toMatchObject({
            code: '55P03',
          });
          await borrower.query('ROLLBACK');
        });

        expect(statements).toHaveLength(4);
        expect(statements.every((sql) => /^SELECT\b/.test(sql))).toBe(true);
        // 呼出し側のrollbackで、確認より前の書込みも消え、Lockも解ける。
        const written = await pool.query<{ found: string | null }>(
          "SELECT to_regclass('borrower_write')::text AS found",
        );
        expect(written.rows[0]?.found).toBeNull();
        await expect(inTransaction(lockForUpdate)).resolves.toBeDefined();
      },
    );
  });

  describe('不整合と障害', () => {
    it.each(purposes)(
      '索引行が残るのに対象者でなければ、groupIdだけを通知してNotAvailableを返す（%s）',
      async (purpose) => {
        await save(joined);
        const { digest, digestKeyVersion } = await accessDigests.digest(
          actorAccessIndexDigestInput(groupId, other),
        );
        await pool.query(
          `INSERT INTO group_actor_access_index
             (group_id, actor_digest, digest_key_version, created_at, updated_at)
           VALUES ($1, $2, $3, now(), now())`,
          [groupId.value, Buffer.from(digest), digestKeyVersion],
        );

        await expect(confirm(purpose, other)).resolves.toEqual(notAvailable);
        expect(signals).toEqual([
          {
            kind: isForSettlement(purpose)
              ? 'SettlementMembershipDeniedIndexHit'
              : 'ExpenseMembershipDeniedIndexHit',
            groupId: groupId.value,
          },
        ]);
      },
    );

    it.each<[string, () => unknown]>([
      ['復号鍵の喪失', () => (keyLost = true)],
      [
        '保存行の版の改変',
        () =>
          pool.query('UPDATE group_aggregate_record SET aggregate_version = 9'),
      ],
      ['SQLの障害', () => pool.query('DROP TABLE group_actor_access_index')],
    ])(
      '%sは例外にし、呼出し側のrollbackでLockが解ける',
      async (_, breakStorage) => {
        await save(joined);
        await breakStorage();

        for (const purpose of purposes) {
          const failure = await confirm(purpose, me).catch(
            (error: unknown) => error,
          );
          expect(failure).toBeInstanceOf(
            isForSettlement(purpose)
              ? SettlementMembershipUnavailable
              : ExpenseMembershipUnavailable,
          );
          expect((failure as Error).cause).toBeUndefined();
        }
        await expect(inTransaction(lockForUpdate)).resolves.toBeDefined();
      },
    );
  });
});
