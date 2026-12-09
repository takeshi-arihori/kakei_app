import { createHash, createHmac, randomBytes } from 'node:crypto';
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

import {
  invitationRecipientIndexDigestInput,
  type GroupInvitationRecipientIndexCandidate,
  type GroupInvitationRecipientIndexKeyPort,
  type GroupOperationLocatorKeyPort,
  type GroupPolicyDigestPort,
} from '../src/group-management/application/group-access-policy.js';
import {
  GroupCommandService,
  acceptInvitationFingerprint,
} from '../src/group-management/application/group-command-service.js';
import {
  CommandFingerprint,
  OperationId,
  type CommitGroupRequest,
  type LoadedGroup,
} from '../src/group-management/application/group-repository.js';
import {
  RecipientInvitationAcceptanceApplicationError,
  RecipientInvitationAcceptanceService,
  type AcceptRecipientInvitationCommand,
} from '../src/group-management/application/use-cases/accept-recipient-invitation.js';
import {
  ActorSubject,
  GroupId,
  InvitationId,
  ParticipantId,
  UtcInstant,
} from '../src/group-management/domain/group.js';
import { PostgresGroupReadRepository } from '../src/group-management/infrastructure/postgres/group-read-repository.js';
import { PostgresGroupRepository } from '../src/group-management/infrastructure/postgres/group-repository.js';
import { PostgresGroupStateWriter } from '../src/group-management/infrastructure/postgres/group-state-writer.js';
import { PostgresRecipientInvitationAcceptance } from '../src/group-management/infrastructure/postgres/recipient-invitation-acceptance.js';
import {
  applySqlMigrations,
  type SqlMigration,
} from '../src/group-management/infrastructure/postgres/sql-migration.js';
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
import { groupInvitationRecipientIndexMigration } from './support/group-invitation-recipient-index.js';

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://kakei:kakei_local_password@localhost:5432/kakei_test';

const migration = async (
  version: 1 | 2 | 3,
  file: string,
): Promise<SqlMigration> => ({
  version,
  name: file.slice(5).replaceAll('_', '-'),
  sql: await readFile(
    resolve(import.meta.dirname, `../migrations/group-management/${file}.sql`),
    'utf8',
  ),
});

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

/** 宛先索引の鍵のFake。鍵版ごとに独立したMaterialを持ち、現行とRetiredを切り替えられる。 */
class FakeRecipientIndexKeys implements GroupInvitationRecipientIndexKeyPort {
  current = 'recipient-v1';
  retired: string[] = [];
  candidateFailure:
    'none' | 'throw' | 'none-left' | 'empty' | 'badVersion' | 'duplicate' =
    'none';
  /** 書込（State Writer）の鍵の失敗。保存の障害を再現する。 */
  currentFailure = false;
  private readonly materials = new Map<string, Buffer>();

  private digest(version: string, input: Uint8Array) {
    let material = this.materials.get(version);
    if (material === undefined) {
      material = randomBytes(32);
      this.materials.set(version, material);
    }
    return importPurposeSeparatedDigest(
      createHmac('sha256', material).update(input).digest(),
    );
  }

  currentDigest(
    input: Parameters<GroupInvitationRecipientIndexKeyPort['currentDigest']>[0],
  ) {
    if (this.currentFailure) {
      return Promise.reject(new Error('recipient key provider down'));
    }
    return Promise.resolve({
      digest: this.digest(this.current, input.canonicalInput),
      digestKeyVersion: this.current,
    });
  }

  candidateDigests(
    input: Parameters<
      GroupInvitationRecipientIndexKeyPort['candidateDigests']
    >[0],
  ): Promise<readonly GroupInvitationRecipientIndexCandidate[]> {
    const candidates = [this.current, ...this.retired].map((version) => ({
      digest: this.digest(version, input.canonicalInput),
      digestKeyVersion: version,
    }));
    switch (this.candidateFailure) {
      case 'throw':
        return Promise.reject(new Error('recipient key provider down'));
      case 'none-left':
        return Promise.resolve([]);
      case 'empty':
        return Promise.resolve([
          { digest: new Uint8Array() as never, digestKeyVersion: this.current },
        ]);
      case 'badVersion':
        return Promise.resolve([
          { digest: candidates[0].digest, digestKeyVersion: 'bad version' },
        ]);
      case 'duplicate':
        return Promise.resolve([candidates[0], candidates[0]]);
      default:
        return Promise.resolve(candidates);
    }
  }

  /** 宛先索引の行を直接確かめるためのdigest。 */
  digestFor(subject: ActorSubject, version = this.current): Buffer {
    return Buffer.from(
      this.digest(
        version,
        invitationRecipientIndexDigestInput(subject).canonicalInput,
      ),
    );
  }
}

const locatorKeys = (): GroupOperationLocatorKeyPort => {
  const material = randomBytes(32);
  const currentDigest: GroupOperationLocatorKeyPort['currentDigest'] = (
    input,
  ) =>
    Promise.resolve({
      digest: importPurposeSeparatedDigest(
        createHmac('sha256', material).update(input.canonicalInput).digest(),
      ),
      digestKeyVersion: 'locator-v1',
    });
  return {
    currentDigest,
    candidateDigests: async (input) => [await currentDigest(input)],
  };
};

const owner = ActorSubject.from('acceptance-353-owner');
const me = ActorSubject.from('acceptance-353-me');
const other = ActorSubject.from('acceptance-353-other');
const at = (day: number, hour = 0): UtcInstant =>
  UtcInstant.from(new Date(Date.UTC(2026, 10, day, hour)));
const uuid = (prefix: string, n: number) =>
  `00000000-0000-4000-${prefix}-${String(353_000 + n).padStart(12, '0')}`;

/**
 * 受諾の接続の終了処理を差し替える。`committed-then-lost`は確定後に応答を失い、
 * `lost-before-commit`は確定前に接続を失い、`rollback-lost`はROLLBACKを送れない。
 */
type CommitFault =
  'none' | 'committed-then-lost' | 'lost-before-commit' | 'rollback-lost';

/** 最初のCOMMITを止める関門。到達を知らせ、`release`の解決までCOMMITを送らない。 */
type CommitGate = Readonly<{ reached: () => void; release: Promise<void> }>;

describe('PostgresRecipientInvitationAcceptance（#353）', () => {
  const admin = new Pool({ connectionString: TEST_DATABASE_URL });
  let sequence = 0;
  let schemaName = '';
  let pool: Pool;
  let keys: FakeRecipientIndexKeys;
  let commands: GroupCommandService;
  let adapter: PostgresRecipientInvitationAcceptance;
  let writer: PostgresGroupStateWriter;
  let connects = 0;
  let reads: PostgresGroupReadRepository;
  let readKeyCalls = 0;
  let readKeyFailure = false;
  let unavailableSignals = 0;
  let commandNow = at(1);
  let acceptNow = at(5);
  let commitFault: CommitFault = 'none';
  let commitGate: CommitGate | null = null;
  let idCounter = 0;

  const nextUuid = (prefix: string) => {
    idCounter += 1;
    return uuid(prefix, idCounter);
  };

  beforeAll(async () => {
    await admin.query('SELECT 1');
  });

  beforeEach(async () => {
    schemaName = `test_issue_353_${process.pid}_${sequence++}`;
    await admin.query(`CREATE SCHEMA ${schemaName}`);
    const setup = new Client({ connectionString: TEST_DATABASE_URL });
    await setup.connect();
    try {
      await setup.query(`SET search_path TO ${schemaName}`);
      await applySqlMigrations(setup, [
        await migration(1, '0001_group_management_storage'),
        await migration(2, '0002_group_locator_v2'),
        await migration(3, '0003_close_intent_registry'),
        await groupActorMembershipIndexMigration(),
        await groupInvitationRecipientIndexMigration(),
      ]);
    } finally {
      await setup.end();
    }
    pool = new Pool({
      connectionString: TEST_DATABASE_URL,
      options: `-c search_path=${schemaName}`,
      // CIは結合Suiteをファイル並列で実行するので、Lockの待機をこのTestの接続だけで数える。
      application_name: schemaName,
      max: 5,
    });
    await pool.query(
      "UPDATE group_operation_locator_key_state SET current_key_version = 'locator-v1' WHERE id = 1",
    );
    keys = new FakeRecipientIndexKeys();
    readKeyCalls = 0;
    readKeyFailure = false;
    unavailableSignals = 0;
    commandNow = at(1);
    acceptNow = at(5);
    commitFault = 'none';
    commitGate = null;
    idCounter = 0;
    connects = 0;
    const dataKey = importProtectedRecordKey(new Uint8Array(32).fill(53));
    let sealCount = 0;
    const codec = createProtectedRecordCodec({
      keyPort: {
        allocateForSeal() {
          sealCount += 1;
          return Promise.resolve({
            status: 'allocated' as const,
            key: dataKey,
            keyVersion: 'test-data-v1',
            nonce: randomBytes(12),
            sealCount: BigInt(sealCount),
          });
        },
        readKey() {
          readKeyCalls += 1;
          return Promise.resolve(
            readKeyFailure
              ? { status: 'key-lost' as const }
              : {
                  status: 'available' as const,
                  key: dataKey,
                  lifecycle: 'current' as const,
                },
          );
        },
        async requestRotation() {},
      },
    });
    writer = new PostgresGroupStateWriter({
      codec,
      accessIndexDigests: accessDigests,
      membershipIndexKeys: createTestGroupActorMembershipIndexKeys(),
      recipientIndexKeys: keys,
    });
    const locator = locatorKeys();
    commands = new GroupCommandService(
      new PostgresGroupRepository({
        pool,
        stateWriter: writer,
        codec,
        encodeAad: encodeCanonicalAad,
        locatorKeys: locator,
        accessIndexDigests: accessDigests,
      }),
      {
        nextGroupId: () => GroupId.from(nextUuid('8000')),
        nextParticipantId: () => ParticipantId.from(nextUuid('9000')),
        nextInvitationId: () => InvitationId.from(nextUuid('a000')),
        nextCloseIntentId: () => {
          throw new Error('not used');
        },
        now: () => commandNow,
      },
    );
    /** COMMITの応答だけを差し替える業務Pool。それ以外はそのまま渡す。 */
    const faultyPool = {
      query: pool.query.bind(pool),
      async connect(): Promise<PoolClient> {
        connects += 1;
        const client = await pool.connect();
        return new Proxy(client, {
          get(target, property, receiver) {
            if (property !== 'query') {
              const value: unknown = Reflect.get(target, property, receiver);
              return typeof value === 'function'
                ? (value as (...args: unknown[]) => unknown).bind(target)
                : value;
            }
            return async (sql: unknown, values?: unknown) => {
              if (sql === 'COMMIT' && commitGate !== null) {
                const gate = commitGate;
                commitGate = null;
                gate.reached();
                await gate.release;
              }
              if (sql === 'ROLLBACK' && commitFault === 'rollback-lost') {
                throw new Error('connection lost before ROLLBACK');
              }
              if (sql === 'COMMIT' && commitFault === 'committed-then-lost') {
                await target.query('COMMIT');
                throw new Error('connection lost after COMMIT');
              }
              if (sql === 'COMMIT' && commitFault === 'lost-before-commit') {
                await target.query('ROLLBACK');
                throw new Error('connection lost before COMMIT');
              }
              return target.query(sql as string, values as unknown[]);
            };
          },
        });
      },
    };
    adapter = new PostgresRecipientInvitationAcceptance({
      pool: faultyPool,
      stateWriter: writer,
      codec,
      encodeAad: encodeCanonicalAad,
      locatorKeys: locator,
      accessIndexDigests: accessDigests,
      recipientIndexKeys: keys,
      onUnavailable: () => {
        unavailableSignals += 1;
      },
    });
    reads = new PostgresGroupReadRepository({
      database: pool,
      codec,
      encodeAad: encodeCanonicalAad,
      locatorKeys: locator,
    });
  });

  afterEach(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
  });

  afterAll(async () => {
    await admin.end();
  });

  const operation = () => OperationId.from(nextUuid('c000'));

  /** ownerがGroupを作り（11月1日）、宛先を順に招待する（11月2日）。 */
  const groupInviting = async (
    ...targets: ActorSubject[]
  ): Promise<{
    groupId: GroupId;
    invitations: InvitationId[];
    version: number;
  }> => {
    commandNow = at(1);
    const created = await commands.createGroup({
      actorSubject: owner,
      operationId: operation(),
    });
    let version = created.version;
    const invitations: InvitationId[] = [];
    commandNow = at(2);
    for (const target of targets) {
      const invited = await commands.inviteParticipant({
        actorSubject: owner,
        operationId: operation(),
        groupId: created.groupId,
        targetSubject: target,
        expectedVersion: version,
      });
      invitations.push(invited.invitationId);
      version = invited.version;
    }
    return { groupId: created.groupId, invitations, version };
  };

  /** 受諾のUse Caseを実Adapterで組み立てる。 */
  const service = () =>
    new RecipientInvitationAcceptanceService(adapter, {
      nextParticipantId: () => ParticipantId.from(nextUuid('9000')),
      now: () => acceptNow,
    });

  const accept = (command: AcceptRecipientInvitationCommand) =>
    service().accept(command);

  const acceptError = async (command: AcceptRecipientInvitationCommand) => {
    const error = await accept(command).then(
      () => {
        throw new Error('expected the acceptance to fail');
      },
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(RecipientInvitationAcceptanceApplicationError);
    return (error as RecipientInvitationAcceptanceApplicationError).code;
  };

  const load = async (groupId: GroupId): Promise<LoadedGroup> => {
    const loaded = await reads.load(groupId);
    if (loaded === null) throw new Error('expected the Group to exist');
    return loaded;
  };

  const indexedRecipients = async (groupId: GroupId) => {
    const rows = await pool.query<{
      actor_digest: Buffer;
      digest_key_version: string;
    }>(
      'SELECT actor_digest, digest_key_version FROM group_invitation_recipient_index WHERE group_id = $1',
      [groupId.value],
    );
    return rows.rows;
  };

  const isIndexed = async (
    groupId: GroupId,
    subject: ActorSubject,
    version = keys.current,
  ) =>
    (await indexedRecipients(groupId)).some(
      (row) =>
        row.digest_key_version === version &&
        row.actor_digest.equals(keys.digestFor(subject, version)),
    );

  const expectConnectionsReleased = () => {
    expect(pool.totalCount).toBe(pool.idleCount);
  };

  /**
   * 受諾の後、対象GroupのLockが残っていないことを、Poolを通さない別Sessionの`FOR UPDATE`で
   * 確かめる（Poolの接続を再利用するとrollbackの欠落を見逃す）。破棄した接続のBackendが
   * 終わるまでの間だけ待ち、Transactionを残した接続がPoolに戻っていれば2秒で失敗する。
   */
  const expectNoLockLeft = async (groupId: GroupId) => {
    const client = new Client({
      connectionString: TEST_DATABASE_URL,
      options: `-c search_path=${schemaName}`,
    });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout = '2s'");
      await client.query(
        'SELECT 1 FROM group_aggregate_record WHERE group_id = $1 FOR UPDATE',
        [groupId.value],
      );
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
  };

  /** 対象GroupをFOR UPDATEで固定した別接続のTransactionを開始する。 */
  const lockGroup = async (groupId: GroupId): Promise<PoolClient> => {
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query(
      'SELECT 1 FROM group_aggregate_record WHERE group_id = $1 FOR UPDATE',
      [groupId.value],
    );
    return holder;
  };

  /** Lockを持つ接続のTransactionで、State Writerに直接保存させる。 */
  const persistWithin = async (
    holder: PoolClient,
    plan: Parameters<PostgresGroupStateWriter['persist']>[1],
  ) => {
    const outcome = await writer.persist(holder, plan);
    expect(outcome.kind).toBe('Committed');
  };

  /**
   * このTestの業務Poolの接続のうち、指定した数がLockを待つまで待つ。2つ目以降の待機者は先の
   * 待機者の後ろに並ぶので、Lockを持つ接続が直接の阻害元とは限らない。並列に動く他のSuiteの
   * 待機を数えないよう、Poolに付けた`application_name`で絞る。
   */
  const waitForWaiters = async (count: number) => {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const waiting = await admin.query(
        'SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND cardinality(pg_blocking_pids(pid)) > 0',
        [schemaName],
      );
      if (waiting.rowCount === count) return;
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
    throw new Error('the acceptance never waited for the Group lock');
  };

  /** 2秒以内に終わらなければ失敗させる（Lockを待ってしまう実装を検出する）。 */
  const withinTwoSeconds = <T>(promise: Promise<T>): Promise<T> =>
    Promise.race([
      promise,
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error('waited for a lock')), 2000),
      ),
    ]);

  describe('宛先でない者への非開示（AC-1、V04）', () => {
    // 各Testで`me`を別GroupのPending宛先として索引に載せ、索引の照会がGroupで絞られている
    // （どこかのGroupの宛先であるだけでは対象Groupを復号できない）ことを確かめる。
    it('他人宛てのPendingだけのGroupでは、期待版が合っていても違っていてもGroupを復号せずNOT_FOUNDにする', async () => {
      const elsewhere = await groupInviting(me);
      const { groupId, invitations, version } = await groupInviting(other);
      readKeyCalls = 0;

      for (const expectedVersion of [version, version + 1, 1]) {
        await expect(
          acceptError({
            actorSubject: me,
            operationId: operation(),
            groupId,
            invitationId: invitations[0],
            expectedVersion,
          }),
        ).resolves.toBe('NOT_FOUND');
      }

      expect(readKeyCalls).toBe(0);
      expect((await load(groupId)).version).toBe(version);
      expect(await isIndexed(groupId, other)).toBe(true);
      expect(await isIndexed(elsewhere.groupId, me)).toBe(true);
      expectConnectionsReleased();
    });

    it('存在しないGroupでも同じNOT_FOUNDで、復号しない', async () => {
      await groupInviting(me);
      readKeyCalls = 0;

      await expect(
        acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId: GroupId.from(uuid('8000', 999)),
          invitationId: InvitationId.from(uuid('a000', 999)),
          expectedVersion: 2,
        }),
      ).resolves.toBe('NOT_FOUND');
      expect(readKeyCalls).toBe(0);
    });

    it('宛先でない者はGroupのLockを待たない（Lockを取らずに索引のmissで終わる）', async () => {
      await groupInviting(me);
      const { groupId, invitations, version } = await groupInviting(other);
      const holder = await lockGroup(groupId);
      try {
        await expect(
          withinTwoSeconds(
            acceptError({
              actorSubject: me,
              operationId: operation(),
              groupId,
              invitationId: invitations[0],
              expectedVersion: version,
            }),
          ),
        ).resolves.toBe('NOT_FOUND');
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
    });

    it('受諾して自分の索引行が消えた後、新しいoperationでの受諾は復号せずNOT_FOUNDにする', async () => {
      await groupInviting(me);
      const { groupId, invitations, version } = await groupInviting(me);
      await accept({
        actorSubject: me,
        operationId: operation(),
        groupId,
        invitationId: invitations[0],
        expectedVersion: version,
      });
      readKeyCalls = 0;

      await expect(
        acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId,
          invitationId: invitations[0],
          expectedVersion: version,
        }),
      ).resolves.toBe('NOT_FOUND');
      expect(readKeyCalls).toBe(0);
    });
  });

  describe('受諾の保存（AC-2・AC-4、V20）', () => {
    it('宛先本人の受諾を1 Transactionで保存し、自分の索引行だけを消す', async () => {
      const { groupId, invitations, version } = await groupInviting(me, other);
      acceptNow = at(5);

      const result = await accept({
        actorSubject: me,
        operationId: operation(),
        groupId,
        invitationId: invitations[0],
        expectedVersion: version,
      });

      expect(result.kind).toBe('InvitationAccepted');
      expect(result.groupId.equals(groupId)).toBe(true);
      expect(result.invitationId.equals(invitations[0])).toBe(true);
      expect(result.version).toBe(version + 1);
      const saved = await load(groupId);
      expect(saved.version).toBe(version + 1);
      const joined = saved.group.participants.find(({ id }) =>
        id.equals(result.participantId),
      );
      expect(joined?.subject.equals(me)).toBe(true);
      expect(joined?.status).toBe('Active');
      expect(joined?.joinedAt.value).toBe(at(5).value);
      expect(
        saved.group.invitations.map(({ id, status }) => [id.value, status]),
      ).toEqual([
        [invitations[0].value, 'Consumed'],
        [invitations[1].value, 'Pending'],
      ]);
      expect(await isIndexed(groupId, me)).toBe(false);
      expect(await isIndexed(groupId, other)).toBe(true);
      expect(unavailableSignals).toBe(0);
      expectConnectionsReleased();
    });

    it('宛先索引でhitし期待版が違えば、Domainの判断より前にCONFLICTにして何も変えない', async () => {
      const { groupId, invitations, version } = await groupInviting(me);

      await expect(
        acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId,
          invitationId: invitations[0],
          expectedVersion: version - 1,
        }),
      ).resolves.toBe('CONFLICT');
      expect((await load(groupId)).version).toBe(version);
      expect(await isIndexed(groupId, me)).toBe(true);
      await expectNoLockLeft(groupId);
    });

    it('自分宛てのPendingがあるGroupで他人宛ての招待を受諾しようとするとNOT_FOUNDにする', async () => {
      const { groupId, invitations, version } = await groupInviting(me, other);

      await expect(
        acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId,
          invitationId: invitations[1],
          expectedVersion: version,
        }),
      ).resolves.toBe('NOT_FOUND');
      expect((await load(groupId)).version).toBe(version);
    });

    it('自分が宛先のGroupに、別Groupの自分宛ての招待IDを組み合わせるとNOT_FOUNDにし、どちらのGroupも変えない（V20）', async () => {
      const target = await groupInviting(me);
      const another = await groupInviting(me);

      await expect(
        acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId: target.groupId,
          invitationId: another.invitations[0],
          expectedVersion: target.version,
        }),
      ).resolves.toBe('NOT_FOUND');
      for (const group of [target, another]) {
        expect((await load(group.groupId)).version).toBe(group.version);
        expect(await isIndexed(group.groupId, me)).toBe(true);
      }
      await expectNoLockLeft(target.groupId);
    });

    it('期限ちょうど（作成の7日後）の受諾はNOT_FOUNDにし、索引行は残る', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      acceptNow = at(9);

      await expect(
        acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId,
          invitationId: invitations[0],
          expectedVersion: version,
        }),
      ).resolves.toBe('NOT_FOUND');
      expect((await load(groupId)).version).toBe(version);
      expect(await isIndexed(groupId, me)).toBe(true);
    });

    it('Active Participantが4人のGroupではNOT_FOUNDにし、空き枠を超えて参加させない', async () => {
      const members = [1, 2, 3].map((n) =>
        ActorSubject.from(`acceptance-353-member-${n}`),
      );
      const { groupId, invitations } = await groupInviting(...members, me);
      let version = (await load(groupId)).version;
      for (const [index, member] of members.entries()) {
        version = (
          await accept({
            actorSubject: member,
            operationId: operation(),
            groupId,
            invitationId: invitations[index],
            expectedVersion: version,
          })
        ).version;
      }

      await expect(
        acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId,
          invitationId: invitations[3],
          expectedVersion: version,
        }),
      ).resolves.toBe('NOT_FOUND');
      const saved = await load(groupId);
      expect(saved.version).toBe(version);
      expect(saved.group.activeParticipantCount).toBe(4);
    });

    it('Retired鍵版で書いた自分の索引行でもhitして受諾できる', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      keys.retired = [keys.current];
      keys.current = 'recipient-v2';

      await expect(
        accept({
          actorSubject: me,
          operationId: operation(),
          groupId,
          invitationId: invitations[0],
          expectedVersion: version,
        }),
      ).resolves.toMatchObject({ kind: 'InvitationAccepted' });
      expect(await indexedRecipients(groupId)).toEqual([]);
    });
  });

  describe('再送とMismatch（AC-5）', () => {
    it('受諾後に自分の索引行が消えていても、同じ内容の再送は保存済みの結果を返す', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      const command = {
        actorSubject: me,
        operationId: operation(),
        groupId,
        invitationId: invitations[0],
        expectedVersion: version,
      };
      const first = await accept(command);

      await expect(accept(command)).resolves.toEqual(first);
      expect((await load(groupId)).version).toBe(version + 1);
    });

    it('同じoperationIdを別の期待版で使うとOPERATION_MISMATCHにする', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      const operationId = operation();
      await accept({
        actorSubject: me,
        operationId,
        groupId,
        invitationId: invitations[0],
        expectedVersion: version,
      });

      await expect(
        acceptError({
          actorSubject: me,
          operationId,
          groupId,
          invitationId: invitations[0],
          expectedVersion: version + 1,
        }),
      ).resolves.toBe('OPERATION_MISMATCH');
    });

    it('別Commandで使ったoperationIdはOPERATION_MISMATCHにし、受諾しない', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      const operationId = operation();
      await commands.createGroup({ actorSubject: me, operationId });

      await expect(
        acceptError({
          actorSubject: me,
          operationId,
          groupId,
          invitationId: invitations[0],
          expectedVersion: version,
        }),
      ).resolves.toBe('OPERATION_MISMATCH');
      expect((await load(groupId)).version).toBe(version);
    });

    it('内部Commandで保存した受諾を、同じ内容なら公開経路の受諾が再送として返す', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      const command = {
        actorSubject: me,
        operationId: operation(),
        groupId,
        invitationId: invitations[0],
        expectedVersion: version,
      };
      commandNow = at(5);
      const internal = await commands.acceptInvitation(command);

      await expect(accept(command)).resolves.toEqual(internal);
    });
  });

  describe('Lock後の再照合（AC-6）', () => {
    it('Lockを待つ間に招待が取り消されて索引行が消えたら、Groupを復号せずNOT_FOUNDにする', async () => {
      // 別Groupの宛先のままでも、対象Groupの索引行が消えたら復号しない（再照会のGroup絞り込み）。
      const elsewhere = await groupInviting(me);
      const { groupId, invitations, version } = await groupInviting(me);
      const current = await load(groupId);
      const cancelledAt = at(4);
      const cancelled = current.group.cancelInvitation({
        actorSubject: owner,
        invitationId: invitations[0],
        cancelledAt,
      }).group;
      const holder = await lockGroup(groupId);
      let pending: Promise<string>;
      try {
        readKeyCalls = 0;
        pending = acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId,
          invitationId: invitations[0],
          expectedVersion: version,
        });
        await waitForWaiters(1);
        // Lockを持つ接続でownerの取消を保存する。State Writerが同じTransactionで索引行を消す。
        await persistWithin(holder, {
          group: cancelled,
          expectedVersion: version,
          stateChanged: true,
          membershipChanges: [],
          invitationChanges: [
            {
              kind: 'Cancelled',
              invitationId: invitations[0],
              at: cancelledAt,
            },
          ],
          groupCloseChanges: [],
          result: {
            kind: 'InvitationCancelled',
            groupId,
            invitationId: invitations[0],
          },
        });
        await holder.query('COMMIT');
      } finally {
        holder.release();
      }

      await expect(pending).resolves.toBe('NOT_FOUND');
      expect(readKeyCalls).toBe(0);
      expect((await load(groupId)).version).toBe(version + 1);
      expect(await isIndexed(groupId, me)).toBe(false);
      expect(await isIndexed(elsewhere.groupId, me)).toBe(true);
    });

    it('Lockを待つ間に別の招待で版が進み、自分の索引行が残っていればCONFLICTにする', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      const current = await load(groupId);
      const invitedAt = at(3);
      const invited = current.group.inviteParticipant({
        actorSubject: owner,
        invitationId: InvitationId.from(uuid('a000', 900)),
        targetSubject: other,
        createdAt: invitedAt,
      });
      const holder = await lockGroup(groupId);
      let pending: Promise<string>;
      try {
        pending = acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId,
          invitationId: invitations[0],
          expectedVersion: version,
        });
        await waitForWaiters(1);
        await persistWithin(holder, {
          group: invited.group,
          expectedVersion: version,
          stateChanged: true,
          membershipChanges: [],
          invitationChanges: [
            {
              kind: 'Created',
              invitationId: invited.invitation.id,
              targetSubject: other,
              issuerParticipantId: invited.invitation.issuerParticipantId,
              createdAt: invitedAt,
              expiryAt: invited.invitation.expiryAt,
            },
          ],
          groupCloseChanges: [],
          result: {
            kind: 'InvitationCreated',
            groupId,
            invitationId: invited.invitation.id,
          },
        });
        await holder.query('COMMIT');
      } finally {
        holder.release();
      }

      await expect(pending).resolves.toBe('CONFLICT');
      const saved = await load(groupId);
      expect(saved.version).toBe(version + 1);
      expect(
        saved.group.invitations.find(({ id }) => id.equals(invitations[0]))
          ?.status,
      ).toBe('Pending');
      expect(await isIndexed(groupId, me)).toBe(true);
    });

    it('Lockを待つ間にGroupが削除されたら、復号せずNOT_FOUNDにする', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      const holder = await lockGroup(groupId);
      let pending: Promise<string>;
      try {
        readKeyCalls = 0;
        pending = acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId,
          invitationId: invitations[0],
          expectedVersion: version,
        });
        await waitForWaiters(1);
        await holder.query(
          'DELETE FROM group_aggregate_record WHERE group_id = $1',
          [groupId.value],
        );
        await holder.query('COMMIT');
      } finally {
        holder.release();
      }

      await expect(pending).resolves.toBe('NOT_FOUND');
      expect(readKeyCalls).toBe(0);
      expect(await reads.load(groupId)).toBeNull();
    });

    it('同じoperationIdを別Groupの受諾で並行に使うと、locatorで後になった側はOPERATION_MISMATCHにして何も保存しない', async () => {
      const first = await groupInviting(me);
      const second = await groupInviting(me);
      const operationId = operation();
      let reached!: () => void;
      const reachedCommit = new Promise<void>((resolveReached) => {
        reached = resolveReached;
      });
      let release!: () => void;
      commitGate = {
        reached: () => {
          reached();
        },
        release: new Promise<void>((resolveRelease) => {
          release = resolveRelease;
        }),
      };

      // 先の受諾はlocatorを書いたままCOMMITの前で止まる。
      const winner = accept({
        actorSubject: me,
        operationId,
        groupId: first.groupId,
        invitationId: first.invitations[0],
        expectedVersion: first.version,
      });
      await reachedCommit;
      // 後の受諾は同じlocatorの挿入で先の受諾の確定を待つ。
      const loser = acceptError({
        actorSubject: me,
        operationId,
        groupId: second.groupId,
        invitationId: second.invitations[0],
        expectedVersion: second.version,
      });
      await waitForWaiters(1);
      release();

      await expect(winner).resolves.toMatchObject({
        kind: 'InvitationAccepted',
        version: first.version + 1,
      });
      await expect(loser).resolves.toBe('OPERATION_MISMATCH');
      expect((await load(second.groupId)).version).toBe(second.version);
      expect(await isIndexed(second.groupId, me)).toBe(true);
      expect(unavailableSignals).toBe(0);
      await expectNoLockLeft(second.groupId);
    });

    it('別operationの受諾が並行してLockを待つと、一方が保存し、後の受諾は索引行の消失でNOT_FOUNDになり二重に参加しない', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      const outcome = (operationId: OperationId) =>
        accept({
          actorSubject: me,
          operationId,
          groupId,
          invitationId: invitations[0],
          expectedVersion: version,
        }).then(
          ({ kind }) => kind,
          (error: unknown) =>
            error instanceof RecipientInvitationAcceptanceApplicationError
              ? error.code
              : 'unexpected',
        );
      const holder = await lockGroup(groupId);
      let results: Promise<string[]>;
      try {
        results = Promise.all([outcome(operation()), outcome(operation())]);
        await waitForWaiters(2);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }

      expect((await results).sort()).toEqual([
        'InvitationAccepted',
        'NOT_FOUND',
      ]);
      const saved = await load(groupId);
      expect(saved.version).toBe(version + 1);
      expect(
        saved.group.participants.filter(({ subject }) => subject.equals(me)),
      ).toHaveLength(1);
      expect(await isIndexed(groupId, me)).toBe(false);
    });

    it('同じoperationの受諾が並行してLockを待つと、一方が保存し他方は保存済みの結果へ収束する', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      const command = {
        actorSubject: me,
        operationId: operation(),
        groupId,
        invitationId: invitations[0],
        expectedVersion: version,
      };
      const holder = await lockGroup(groupId);
      let first: Promise<unknown>;
      let second: Promise<unknown>;
      try {
        first = accept(command);
        second = accept(command);
        await waitForWaiters(2);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }

      const [left, right] = await Promise.all([first, second]);
      expect(left).toEqual(right);
      expect((await load(groupId)).version).toBe(version + 1);
      expect(
        (await load(groupId)).group.participants.filter(({ subject }) =>
          subject.equals(me),
        ),
      ).toHaveLength(1);
    });
  });

  describe('障害（AC-7・AC-8）', () => {
    it.each([
      'throw',
      'none-left',
      'empty',
      'badVersion',
      'duplicate',
    ] as const)(
      '宛先索引の鍵の候補が%sならUNAVAILABLEにし、接続を取らず何も変えない',
      async (candidateFailure) => {
        const { groupId, invitations, version } = await groupInviting(me);
        keys.candidateFailure = candidateFailure;
        readKeyCalls = 0;

        await expect(
          acceptError({
            actorSubject: me,
            operationId: operation(),
            groupId,
            invitationId: invitations[0],
            expectedVersion: version,
          }),
        ).resolves.toBe('UNAVAILABLE');
        expect(connects).toBe(0);
        expect(readKeyCalls).toBe(0);
        expect((await load(groupId)).version).toBe(version);
        expect(unavailableSignals).toBe(1);
      },
    );

    it('Groupの復号に失敗したらUNAVAILABLEにし、rollbackしてLockを残さない', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      readKeyFailure = true;

      await expect(
        acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId,
          invitationId: invitations[0],
          expectedVersion: version,
        }),
      ).resolves.toBe('UNAVAILABLE');
      readKeyFailure = false;
      expect((await load(groupId)).version).toBe(version);
      await expectNoLockLeft(groupId);
      expectConnectionsReleased();
    });

    it('保存の途中で失敗したら全体をrollbackし、部分保存とLockを残さない', async () => {
      const { groupId, invitations, version } = await groupInviting(me, other);
      keys.currentFailure = true;

      await expect(
        acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId,
          invitationId: invitations[0],
          expectedVersion: version,
        }),
      ).resolves.toBe('UNAVAILABLE');
      keys.currentFailure = false;
      expect((await load(groupId)).version).toBe(version);
      expect(await isIndexed(groupId, me)).toBe(true);
      const results = await pool.query(
        'SELECT count(*)::int AS count FROM group_operation_result_record WHERE group_id = $1',
        [groupId.value],
      );
      expect(results.rows[0]).toEqual({ count: version });
      await expectNoLockLeft(groupId);
    });

    it('COMMITの後に応答を失っても、同じoperationの照合で保存した受諾を返す', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      commitFault = 'committed-then-lost';

      const result = await accept({
        actorSubject: me,
        operationId: operation(),
        groupId,
        invitationId: invitations[0],
        expectedVersion: version,
      });

      expect(result.version).toBe(version + 1);
      expect((await load(groupId)).version).toBe(version + 1);
      expect(unavailableSignals).toBe(1);
    });

    it('COMMITの前に接続を失った場合は、照合で見つからないのでUNAVAILABLEにし、何も変えない', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      commitFault = 'lost-before-commit';

      await expect(
        acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId,
          invitationId: invitations[0],
          expectedVersion: version,
        }),
      ).resolves.toBe('UNAVAILABLE');
      commitFault = 'none';
      expect((await load(groupId)).version).toBe(version);
      expect(await isIndexed(groupId, me)).toBe(true);
      await expectNoLockLeft(groupId);
    });

    it('ROLLBACKを送れなかった接続はPoolへ戻さず破棄し、Lockを残さない', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      commitFault = 'rollback-lost';

      await expect(
        acceptError({
          actorSubject: me,
          operationId: operation(),
          groupId,
          invitationId: invitations[0],
          expectedVersion: version - 1,
        }),
      ).resolves.toBe('CONFLICT');
      commitFault = 'none';
      expectConnectionsReleased();
      await expectNoLockLeft(groupId);
      expect((await load(groupId)).version).toBe(version);
    });
  });

  describe('Adapterの判断と計画の検証（Port契約）', () => {
    /** 宛先本人`me`の受諾計画を、Lock後の固定版から作る。 */
    const acceptPlan = (
      locked: LoadedGroup,
      invitationId: InvitationId,
      operationId: OperationId,
      fingerprint = acceptInvitationFingerprint(
        locked.group.id,
        invitationId,
        locked.version,
      ),
    ): CommitGroupRequest => {
      const participantId = ParticipantId.from(nextUuid('9000'));
      const accepted = locked.group.acceptInvitation({
        actorSubject: me,
        invitationId,
        participantId,
        acceptedAt: at(5),
      });
      return {
        group: accepted.group,
        expectedVersion: locked.version,
        stateChanged: true,
        membershipChanges: [{ kind: 'Joined', participantId, at: at(5) }],
        invitationChanges: [
          { kind: 'Consumed', invitationId, participantId, at: at(5) },
        ],
        groupCloseChanges: [],
        operation: { actorSubject: me, operationId, fingerprint },
        result: {
          kind: 'InvitationAccepted',
          groupId: locked.group.id,
          invitationId,
          participantId,
        },
      };
    };

    const expectNothingSaved = async (groupId: GroupId, version: number) => {
      expect((await load(groupId)).version).toBe(version);
      expect(await isIndexed(groupId, me)).toBe(true);
      await expectNoLockLeft(groupId);
      expectConnectionsReleased();
    };

    it('判断が例外を投げたら保存せずUnavailableにし、障害を通知する', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      const operationId = operation();

      await expect(
        adapter.acceptAsRecipient({
          actorSubject: me,
          operationId,
          fingerprint: acceptInvitationFingerprint(
            groupId,
            invitations[0],
            version,
          ),
          groupId,
          decide: () => {
            throw new Error('decision failed');
          },
        }),
      ).resolves.toEqual({ kind: 'Unavailable' });
      expect(unavailableSignals).toBe(1);
      await expectNothingSaved(groupId, version);
    });

    it.each([
      ['別のoperationId', 'operation'],
      ['別のfingerprint', 'fingerprint'],
      ['固定版と違う期待版', 'version'],
      ['別のActor', 'actor'],
      ['同じ版の別Group', 'group'],
      ['別Groupの結果', 'result'],
      ['受諾以外の結果', 'kind'],
    ] as const)(
      '判断の受諾計画が事前認可と違う（%s）なら保存せずUnavailableにする',
      async (_, mismatch) => {
        const { groupId, invitations, version } = await groupInviting(me);
        // 自分宛てのPendingがあり、版も同じ別Group。事前認可していないGroupへの保存を検出する。
        const another = await groupInviting(me);
        const anotherLoaded = await load(another.groupId);
        expect(anotherLoaded.version).toBe(version);
        const operationId = operation();
        const fingerprint = acceptInvitationFingerprint(
          groupId,
          invitations[0],
          version,
        );

        const outcome = await adapter.acceptAsRecipient({
          actorSubject: me,
          operationId,
          fingerprint,
          groupId,
          decide: (locked) => {
            const plan = acceptPlan(locked, invitations[0], operationId);
            switch (mismatch) {
              case 'operation':
                return {
                  kind: 'Accept',
                  request: {
                    ...plan,
                    operation: { ...plan.operation, operationId: operation() },
                  },
                };
              case 'fingerprint':
                return {
                  kind: 'Accept',
                  request: {
                    ...plan,
                    operation: {
                      ...plan.operation,
                      fingerprint: CommandFingerprint.from('other'),
                    },
                  },
                };
              case 'version':
                return {
                  kind: 'Accept',
                  request: { ...plan, expectedVersion: locked.version - 1 },
                };
              case 'actor':
                return {
                  kind: 'Accept',
                  request: {
                    ...plan,
                    operation: { ...plan.operation, actorSubject: other },
                  },
                };
              case 'group':
                return {
                  kind: 'Accept',
                  request: acceptPlan(
                    anotherLoaded,
                    another.invitations[0],
                    operationId,
                    plan.operation.fingerprint,
                  ),
                };
              case 'result':
                return {
                  kind: 'Accept',
                  request: {
                    ...plan,
                    result: { ...plan.result, groupId: another.groupId },
                  },
                };
              case 'kind':
                return {
                  kind: 'Accept',
                  request: {
                    ...plan,
                    result: {
                      kind: 'InvitationCancelled',
                      groupId,
                      invitationId: invitations[0],
                    },
                  },
                };
            }
          },
        });

        expect(outcome).toEqual({ kind: 'Unavailable' });
        await expectNothingSaved(groupId, version);
        await expectNothingSaved(another.groupId, another.version);
      },
    );

    it('判断の受諾計画が事前認可と一致すれば保存する（上の拒否の対照）', async () => {
      const { groupId, invitations, version } = await groupInviting(me);
      const operationId = operation();

      const outcome = await adapter.acceptAsRecipient({
        actorSubject: me,
        operationId,
        fingerprint: acceptInvitationFingerprint(
          groupId,
          invitations[0],
          version,
        ),
        groupId,
        decide: (locked) => ({
          kind: 'Accept',
          request: acceptPlan(locked, invitations[0], operationId),
        }),
      });

      expect(outcome).toMatchObject({
        kind: 'Committed',
        result: { kind: 'InvitationAccepted', version: version + 1 },
      });
      expect(await isIndexed(groupId, me)).toBe(false);
    });

    it('判断の拒否は保存せずRejectedで返し、障害を通知しない', async () => {
      const { groupId, invitations, version } = await groupInviting(me);

      await expect(
        adapter.acceptAsRecipient({
          actorSubject: me,
          operationId: operation(),
          fingerprint: acceptInvitationFingerprint(
            groupId,
            invitations[0],
            version,
          ),
          groupId,
          decide: () => ({ kind: 'Reject', rejection: 'UNAVAILABLE' }),
        }),
      ).resolves.toEqual({ kind: 'Rejected', rejection: 'UNAVAILABLE' });
      expect(unavailableSignals).toBe(0);
      await expectNothingSaved(groupId, version);
    });
  });
});
