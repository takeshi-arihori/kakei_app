import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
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
  type GroupInvitationRecipientIndexKeyPort,
  type GroupOperationLocatorKeyPort,
  type GroupPolicyDigestPort,
} from '../src/group-management/application/group-access-policy.js';
import {
  GroupCommandService,
  cancelInvitationFingerprint,
} from '../src/group-management/application/group-command-service.js';
import { actorAccessIndexDigestInput } from '../src/group-management/application/group-policy-digest.js';
import {
  CommandFingerprint,
  OperationId,
  type CommitGroupRequest,
  type LoadedGroup,
} from '../src/group-management/application/group-repository.js';
import {
  RecipientInvitationAcceptanceApplicationError,
  RecipientInvitationAcceptanceService,
} from '../src/group-management/application/use-cases/accept-recipient-invitation.js';
import {
  OwnerInvitationCancellationApplicationError,
  OwnerInvitationCancellationService,
  type CancelOwnerInvitationCommand,
} from '../src/group-management/application/use-cases/cancel-owner-invitation.js';
import {
  ActorSubject,
  CloseIntentId,
  GroupId,
  InvitationId,
  ParticipantId,
  UtcInstant,
} from '../src/group-management/domain/group.js';
import { PostgresGroupReadRepository } from '../src/group-management/infrastructure/postgres/group-read-repository.js';
import { PostgresGroupRepository } from '../src/group-management/infrastructure/postgres/group-repository.js';
import { PostgresGroupStateWriter } from '../src/group-management/infrastructure/postgres/group-state-writer.js';
import { PostgresOwnerInvitationCancellation } from '../src/group-management/infrastructure/postgres/owner-invitation-cancellation.js';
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
import {
  RecipientInvitationFixture,
  actors,
  sessionCredential,
} from './support/recipient-invitation-fixture.js';

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://kakei:kakei_local_password@localhost:5432/kakei_test';

const ACCESS_INDEX_PURPOSE = 'group-actor-access-index/v1';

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

/** State Writerとこのテストの照合が使うaccess索引等のdigest。 */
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

/** 宛先索引の鍵のFake。`currentFailure`で書込（State Writer）の鍵の失敗を再現する。 */
class FakeRecipientIndexKeys implements GroupInvitationRecipientIndexKeyPort {
  readonly current = 'recipient-v1';
  currentFailure = false;
  private readonly material = randomBytes(32);

  private digest(input: Uint8Array) {
    return importPurposeSeparatedDigest(
      createHmac('sha256', this.material).update(input).digest(),
    );
  }

  currentDigest(
    input: Parameters<GroupInvitationRecipientIndexKeyPort['currentDigest']>[0],
  ) {
    if (this.currentFailure) {
      return Promise.reject(new Error('recipient key provider down'));
    }
    return Promise.resolve({
      digest: this.digest(input.canonicalInput),
      digestKeyVersion: this.current,
    });
  }

  candidateDigests(
    input: Parameters<
      GroupInvitationRecipientIndexKeyPort['candidateDigests']
    >[0],
  ) {
    return Promise.resolve([
      {
        digest: this.digest(input.canonicalInput),
        digestKeyVersion: this.current,
      },
    ]);
  }

  /** 宛先索引の行を直接確かめるためのdigest。 */
  digestFor(subject: ActorSubject): Buffer {
    return Buffer.from(
      this.digest(invitationRecipientIndexDigestInput(subject).canonicalInput),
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

const owner = ActorSubject.from('cancel-359-owner');
const member = ActorSubject.from('cancel-359-member');
const recipient = ActorSubject.from('cancel-359-recipient');
const other = ActorSubject.from('cancel-359-other');
const at = (day: number, hour = 0): UtcInstant =>
  UtcInstant.from(new Date(Date.UTC(2026, 10, day, hour)));
const uuid = (prefix: string, n: number) =>
  `00000000-0000-4000-${prefix}-${String(359_000 + n).padStart(12, '0')}`;

/**
 * 取消の接続の終了処理を差し替える。`committed-then-lost`は確定後に応答を失い、
 * `lost-before-commit`は確定前に接続を失い、`rollback-lost`はROLLBACKを送れない。
 */
type CommitFault =
  'none' | 'committed-then-lost' | 'lost-before-commit' | 'rollback-lost';

/** 取消Adapterだけに渡すaccess索引の鍵の失敗。State Writerの書込は壊さない。 */
type AccessDigestFailure = 'none' | 'throw' | 'empty' | 'badVersion';

/** 最初のCOMMITを止める関門。到達を知らせ、`release`の解決までCOMMITを送らない。 */
type CommitGate = Readonly<{ reached: () => void; release: Promise<void> }>;

describe('PostgresOwnerInvitationCancellation（#359）', () => {
  const admin = new Pool({ connectionString: TEST_DATABASE_URL });
  let sequence = 0;
  let schemaName = '';
  let pool: Pool;
  let recipientKeys: FakeRecipientIndexKeys;
  let commands: GroupCommandService;
  let adapter: PostgresOwnerInvitationCancellation;
  let acceptance: PostgresRecipientInvitationAcceptance;
  let writer: PostgresGroupStateWriter;
  let reads: PostgresGroupReadRepository;
  let connects = 0;
  let readKeyCalls = 0;
  let readKeyFailure = false;
  let accessDigestFailure: AccessDigestFailure = 'none';
  let unavailableSignals = 0;
  let commandNow = at(1);
  let cancelNow = at(5);
  let clockFailure = false;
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
    schemaName = `test_issue_359_${process.pid}_${sequence++}`;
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
      max: 6,
    });
    await pool.query(
      "UPDATE group_operation_locator_key_state SET current_key_version = 'locator-v1' WHERE id = 1",
    );
    recipientKeys = new FakeRecipientIndexKeys();
    readKeyCalls = 0;
    readKeyFailure = false;
    accessDigestFailure = 'none';
    unavailableSignals = 0;
    commandNow = at(1);
    cancelNow = at(5);
    clockFailure = false;
    commitFault = 'none';
    commitGate = null;
    idCounter = 0;
    connects = 0;
    const dataKey = importProtectedRecordKey(new Uint8Array(32).fill(59));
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
      recipientIndexKeys: recipientKeys,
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
        nextCloseIntentId: () => CloseIntentId.from(nextUuid('b000')),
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
    /** 取消Adapterのaccess索引の照会だけを壊せるdigest。State Writerは`accessDigests`を使う。 */
    const adapterDigests: GroupPolicyDigestPort = {
      digest: async (input) => {
        if (input.purpose === ACCESS_INDEX_PURPOSE) {
          switch (accessDigestFailure) {
            case 'throw':
              throw new Error('access key provider down');
            case 'empty':
              return {
                digest: new Uint8Array() as never,
                digestKeyVersion: 'test-access-v1',
              };
            case 'badVersion':
              return {
                ...(await accessDigests.digest(input)),
                digestKeyVersion: 'bad version',
              };
            default:
              break;
          }
        }
        return accessDigests.digest(input);
      },
    };
    const common = {
      pool: faultyPool,
      stateWriter: writer,
      codec,
      encodeAad: encodeCanonicalAad,
      locatorKeys: locator,
      onUnavailable: () => {
        unavailableSignals += 1;
      },
    };
    adapter = new PostgresOwnerInvitationCancellation({
      ...common,
      accessIndexDigests: adapterDigests,
    });
    acceptance = new PostgresRecipientInvitationAcceptance({
      ...common,
      accessIndexDigests: accessDigests,
      recipientIndexKeys: recipientKeys,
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

  type Arranged = {
    groupId: GroupId;
    ownerParticipantId: ParticipantId;
    memberParticipantId: ParticipantId | null;
    invitations: InvitationId[];
    version: number;
  };

  /**
   * ownerがGroupを作り（11月1日）、`withMember`ならmemberを参加させ、宛先を順に招待する
   * （11月2日）。
   */
  const groupInviting = async (
    targets: readonly ActorSubject[],
    options: Readonly<{ withMember?: boolean; creator?: ActorSubject }> = {},
  ): Promise<Arranged> => {
    commandNow = at(1);
    const creator = options.creator ?? owner;
    const created = await commands.createGroup({
      actorSubject: creator,
      operationId: operation(),
    });
    let version = created.version;
    let memberParticipantId: ParticipantId | null = null;
    if (options.withMember === true) {
      const invited = await commands.inviteParticipant({
        actorSubject: creator,
        operationId: operation(),
        groupId: created.groupId,
        targetSubject: member,
        expectedVersion: version,
      });
      const joined = await commands.acceptInvitation({
        actorSubject: member,
        operationId: operation(),
        groupId: created.groupId,
        invitationId: invited.invitationId,
        expectedVersion: invited.version,
      });
      memberParticipantId = joined.participantId;
      version = joined.version;
    }
    const invitations: InvitationId[] = [];
    commandNow = at(2);
    for (const target of targets) {
      const invited = await commands.inviteParticipant({
        actorSubject: creator,
        operationId: operation(),
        groupId: created.groupId,
        targetSubject: target,
        expectedVersion: version,
      });
      invitations.push(invited.invitationId);
      version = invited.version;
    }
    return {
      groupId: created.groupId,
      ownerParticipantId: created.participantId,
      memberParticipantId,
      invitations,
      version,
    };
  };

  /** 取消のUse Caseを実Adapterで組み立てる。 */
  const service = () =>
    new OwnerInvitationCancellationService(adapter, {
      now: () => {
        if (clockFailure) throw new Error('clock down');
        return cancelNow;
      },
    });

  const cancel = (command: CancelOwnerInvitationCommand) =>
    service().cancel(command);

  const cancelError = async (command: CancelOwnerInvitationCommand) => {
    const error = await cancel(command).then(
      () => {
        throw new Error('expected the cancellation to fail');
      },
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(OwnerInvitationCancellationApplicationError);
    return (error as OwnerInvitationCancellationApplicationError).code;
  };

  /** 取消の結果か、失敗のcodeを返す（並行の検証用）。 */
  const cancelOutcome = (command: CancelOwnerInvitationCommand) =>
    cancel(command).then(
      () => 'Cancelled',
      (error: unknown) =>
        error instanceof OwnerInvitationCancellationApplicationError
          ? error.code
          : 'unexpected',
    );

  const commandFor = (
    arranged: Arranged,
    overrides: Partial<CancelOwnerInvitationCommand> = {},
  ): CancelOwnerInvitationCommand => ({
    actorSubject: owner,
    operationId: operation(),
    groupId: arranged.groupId,
    invitationId: arranged.invitations[0],
    expectedVersion: arranged.version,
    ...overrides,
  });

  const load = async (groupId: GroupId): Promise<LoadedGroup> => {
    const loaded = await reads.load(groupId);
    if (loaded === null) throw new Error('expected the Group to exist');
    return loaded;
  };

  const invitationStatus = async (
    groupId: GroupId,
    invitationId: InvitationId,
  ) =>
    (await load(groupId)).group.invitations.find(({ id }) =>
      id.equals(invitationId),
    )?.status;

  const isRecipientIndexed = async (groupId: GroupId, subject: ActorSubject) =>
    (
      await pool.query<{ actor_digest: Buffer; digest_key_version: string }>(
        'SELECT actor_digest, digest_key_version FROM group_invitation_recipient_index WHERE group_id = $1',
        [groupId.value],
      )
    ).rows.some(
      (row) =>
        row.digest_key_version === recipientKeys.current &&
        row.actor_digest.equals(recipientKeys.digestFor(subject)),
    );

  const isAccessIndexed = async (groupId: GroupId, subject: ActorSubject) => {
    const { digest, digestKeyVersion } = await accessDigests.digest(
      actorAccessIndexDigestInput(groupId, subject),
    );
    return (
      (
        await pool.query(
          'SELECT 1 FROM group_actor_access_index WHERE group_id = $1 AND actor_digest = $2 AND digest_key_version = $3',
          [groupId.value, Buffer.from(digest), digestKeyVersion],
        )
      ).rows.length === 1
    );
  };

  const operationResults = async (groupId: GroupId) =>
    (
      await pool.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM group_operation_result_record WHERE group_id = $1',
        [groupId.value],
      )
    ).rows[0].count;

  const expectConnectionsReleased = () => {
    expect(pool.totalCount).toBe(pool.idleCount);
  };

  /**
   * 取消の後、対象GroupのLockが残っていないことを、Poolを通さない別Sessionの`FOR UPDATE`で
   * 確かめる（Poolの接続を再利用するとrollbackの欠落を見逃す）。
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

  /** 何も保存していないこと（版・招待・宛先索引・operation結果・Lock・接続）を確かめる。 */
  const expectUnchanged = async (arranged: Arranged, before: number) => {
    const loaded = await load(arranged.groupId);
    expect(loaded.version).toBe(arranged.version);
    expect(
      loaded.group.invitations.find(({ id }) =>
        id.equals(arranged.invitations[0]),
      )?.status,
    ).toBe('Pending');
    expect(await operationResults(arranged.groupId)).toBe(before);
    await expectNoLockLeft(arranged.groupId);
    expectConnectionsReleased();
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

  /**
   * このTestの業務Poolの接続のうち、指定した数がLockを待つまで待つ。並列に動く他のSuiteの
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
    throw new Error('the cancellation never waited for the Group lock');
  };

  /** 2秒以内に終わらなければ失敗させる（Lockを待ってしまう実装を検出する）。 */
  const withinTwoSeconds = <T>(promise: Promise<T>): Promise<T> =>
    Promise.race([
      promise,
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error('waited for a lock')), 2000),
      ),
    ]);

  describe('access索引にない者への非開示（AC-1、OC-PRE-3）', () => {
    it('別Groupの在籍者（非在籍者）には、期待版が合っていても違っていてもGroupを復号せずNOT_FOUNDにする', async () => {
      // otherは別GroupのOwnerとしてaccess索引に載る。照会がGroupで絞られていることを確かめる。
      const elsewhere = await groupInviting([], { creator: other });
      const arranged = await groupInviting([recipient]);
      const before = await operationResults(arranged.groupId);
      readKeyCalls = 0;

      for (const expectedVersion of [arranged.version, arranged.version + 1]) {
        await expect(
          cancelError(
            commandFor(arranged, { actorSubject: other, expectedVersion }),
          ),
        ).resolves.toBe('NOT_FOUND');
      }

      expect(readKeyCalls).toBe(0);
      expect(await isAccessIndexed(elsewhere.groupId, other)).toBe(true);
      expect(await isRecipientIndexed(arranged.groupId, recipient)).toBe(true);
      await expectUnchanged(arranged, before);
    });

    it('自分宛てのPendingだけがある非在籍者（宛先本人）にも、復号せずNOT_FOUNDにする', async () => {
      const arranged = await groupInviting([recipient]);
      const before = await operationResults(arranged.groupId);
      readKeyCalls = 0;

      for (const expectedVersion of [arranged.version, 1]) {
        await expect(
          cancelError(
            commandFor(arranged, { actorSubject: recipient, expectedVersion }),
          ),
        ).resolves.toBe('NOT_FOUND');
      }

      expect(readKeyCalls).toBe(0);
      await expectUnchanged(arranged, before);
    });

    it('退出したParticipant（Left）にも、復号せずNOT_FOUNDにする', async () => {
      const joined = await groupInviting([recipient], { withMember: true });
      commandNow = at(3);
      const left = await commands.leaveGroup({
        actorSubject: member,
        operationId: operation(),
        groupId: joined.groupId,
        participantId: joined.memberParticipantId!,
        expectedVersion: joined.version,
      });
      const arranged = { ...joined, version: left.version };
      const before = await operationResults(arranged.groupId);
      expect(await isAccessIndexed(arranged.groupId, member)).toBe(false);
      readKeyCalls = 0;

      for (const expectedVersion of [arranged.version, joined.version]) {
        await expect(
          cancelError(
            commandFor(arranged, { actorSubject: member, expectedVersion }),
          ),
        ).resolves.toBe('NOT_FOUND');
      }

      expect(readKeyCalls).toBe(0);
      await expectUnchanged(arranged, before);
    });

    it('存在しないGroupでも同じNOT_FOUNDで、復号しない', async () => {
      await groupInviting([recipient]);
      readKeyCalls = 0;

      await expect(
        cancelError({
          actorSubject: owner,
          operationId: operation(),
          groupId: GroupId.from(uuid('8000', 999)),
          invitationId: InvitationId.from(uuid('a000', 999)),
          expectedVersion: 2,
        }),
      ).resolves.toBe('NOT_FOUND');
      expect(readKeyCalls).toBe(0);
      expectConnectionsReleased();
    });

    it('access索引にない者はGroupのLockを待たない', async () => {
      const arranged = await groupInviting([recipient]);
      const holder = await lockGroup(arranged.groupId);
      try {
        await expect(
          withinTwoSeconds(
            cancelError(commandFor(arranged, { actorSubject: other })),
          ),
        ).resolves.toBe('NOT_FOUND');
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
    });
  });

  describe('期待版と判定順（AC-2、OC-PRE-4・OC-PRE-5）', () => {
    it('Ownerの期待版が違えば、Domainより前にCONFLICTにして何も変えない', async () => {
      const arranged = await groupInviting([recipient]);
      const before = await operationResults(arranged.groupId);

      await expect(
        cancelError(
          commandFor(arranged, { expectedVersion: arranged.version - 1 }),
        ),
      ).resolves.toBe('CONFLICT');
      expect(await isRecipientIndexed(arranged.groupId, recipient)).toBe(true);
      await expectUnchanged(arranged, before);
    });

    it('在籍する非Ownerは、期待版が一致すればNOT_FOUND、違えばCONFLICTになる', async () => {
      const arranged = await groupInviting([recipient], { withMember: true });
      const before = await operationResults(arranged.groupId);

      await expect(
        cancelError(commandFor(arranged, { actorSubject: member })),
      ).resolves.toBe('NOT_FOUND');
      await expect(
        cancelError(
          commandFor(arranged, {
            actorSubject: member,
            expectedVersion: arranged.version + 1,
          }),
        ),
      ).resolves.toBe('CONFLICT');
      await expectUnchanged(arranged, before);
    });

    it('期限ちょうど（作成の7日後）の取消はNOT_FOUNDにし、宛先索引行は残る', async () => {
      const arranged = await groupInviting([recipient]);
      const before = await operationResults(arranged.groupId);
      cancelNow = at(9);

      await expect(cancelError(commandFor(arranged))).resolves.toBe(
        'NOT_FOUND',
      );
      expect(await isRecipientIndexed(arranged.groupId, recipient)).toBe(true);
      await expectUnchanged(arranged, before);
    });

    it('取消済み・受諾済みの招待はNOT_FOUNDにする', async () => {
      const arranged = await groupInviting([recipient, other]);
      commandNow = at(3);
      const cancelled = await commands.cancelInvitation({
        actorSubject: owner,
        operationId: operation(),
        groupId: arranged.groupId,
        invitationId: arranged.invitations[0],
        expectedVersion: arranged.version,
      });
      const accepted = await commands.acceptInvitation({
        actorSubject: other,
        operationId: operation(),
        groupId: arranged.groupId,
        invitationId: arranged.invitations[1],
        expectedVersion: cancelled.version,
      });

      for (const invitationId of arranged.invitations) {
        await expect(
          cancelError(
            commandFor(arranged, {
              invitationId,
              expectedVersion: accepted.version,
            }),
          ),
        ).resolves.toBe('NOT_FOUND');
      }
      expect((await load(arranged.groupId)).version).toBe(accepted.version);
    });

    it('別Groupの招待IDを組み合わせるとNOT_FOUNDにし、どちらのGroupも変えない', async () => {
      const target = await groupInviting([recipient]);
      const another = await groupInviting([recipient]);
      const beforeTarget = await operationResults(target.groupId);
      const beforeAnother = await operationResults(another.groupId);

      await expect(
        cancelError(
          commandFor(target, { invitationId: another.invitations[0] }),
        ),
      ).resolves.toBe('NOT_FOUND');
      await expectUnchanged(target, beforeTarget);
      await expectUnchanged(another, beforeAnother);
    });

    it('Closing中のGroupではNOT_FOUNDにする（GROUP_NOT_ACTIVE）', async () => {
      const arranged = await groupInviting([recipient]);
      commandNow = at(3);
      const closing = await commands.startGroupClosing({
        actorSubject: owner,
        operationId: operation(),
        groupId: arranged.groupId,
        expectedVersion: arranged.version,
      });
      const before = await operationResults(arranged.groupId);

      await expect(
        cancelError(commandFor(arranged, { expectedVersion: closing.version })),
      ).resolves.toBe('NOT_FOUND');
      expect((await load(arranged.groupId)).version).toBe(closing.version);
      expect(await operationResults(arranged.groupId)).toBe(before);
    });
  });

  describe('取消の保存（AC-3、OC-POST-1・OC-INV-1）', () => {
    it('Ownerの取消を1 Transactionで保存し、宛先索引の対象行だけを消し、groupIdとinvitationIdだけを返す', async () => {
      const arranged = await groupInviting([recipient, other]);
      const before = await load(arranged.groupId);
      const results = await operationResults(arranged.groupId);

      const result = await cancel(commandFor(arranged));

      expect(Object.keys(result).sort()).toEqual(['groupId', 'invitationId']);
      expect(result.groupId.equals(arranged.groupId)).toBe(true);
      expect(result.invitationId.equals(arranged.invitations[0])).toBe(true);
      const saved = await load(arranged.groupId);
      expect(saved.version).toBe(arranged.version + 1);
      expect(saved.group.accessPolicyVersion).toBe(
        before.group.accessPolicyVersion + 1,
      );
      const cancelled = saved.group.invitations.find(({ id }) =>
        id.equals(arranged.invitations[0]),
      );
      expect(cancelled?.status).toBe('Cancelled');
      expect(
        saved.group.invitations.find(({ id }) =>
          id.equals(arranged.invitations[1]),
        )?.status,
      ).toBe('Pending');
      expect(await isRecipientIndexed(arranged.groupId, recipient)).toBe(false);
      expect(await isRecipientIndexed(arranged.groupId, other)).toBe(true);
      expect(await isAccessIndexed(arranged.groupId, owner)).toBe(true);
      expect(await operationResults(arranged.groupId)).toBe(results + 1);
      expect(unavailableSignals).toBe(0);
      await expectNoLockLeft(arranged.groupId);
      expectConnectionsReleased();
    });

    it('Owner譲渡の後は、旧Ownerが作った招待を現在Ownerが取り消せ、旧OwnerはNOT_FOUNDになる', async () => {
      const arranged = await groupInviting([recipient], { withMember: true });
      commandNow = at(3);
      const transferred = await commands.transferGroupOwnership({
        actorSubject: owner,
        operationId: operation(),
        groupId: arranged.groupId,
        targetParticipantId: arranged.memberParticipantId!,
        expectedVersion: arranged.version,
      });

      await expect(
        cancelError(
          commandFor(arranged, { expectedVersion: transferred.version }),
        ),
      ).resolves.toBe('NOT_FOUND');
      await expect(
        cancel(
          commandFor(arranged, {
            actorSubject: member,
            expectedVersion: transferred.version,
          }),
        ),
      ).resolves.toMatchObject({ invitationId: arranged.invitations[0] });
      expect(
        await invitationStatus(arranged.groupId, arranged.invitations[0]),
      ).toBe('Cancelled');
    });
  });

  describe('再送とMismatch（AC-4、OC-POST-2）', () => {
    it('同じ内容の再送は、Owner譲渡と退出で索引から消えた後も保存済みの結果を返す', async () => {
      const arranged = await groupInviting([recipient], { withMember: true });
      const command = commandFor(arranged);
      const first = await cancel(command);
      commandNow = at(6);
      const transferred = await commands.transferGroupOwnership({
        actorSubject: owner,
        operationId: operation(),
        groupId: arranged.groupId,
        targetParticipantId: arranged.memberParticipantId!,
        expectedVersion: arranged.version + 1,
      });
      const left = await commands.leaveGroup({
        actorSubject: owner,
        operationId: operation(),
        groupId: arranged.groupId,
        participantId: arranged.ownerParticipantId,
        expectedVersion: transferred.version,
      });
      expect(await isAccessIndexed(arranged.groupId, owner)).toBe(false);
      readKeyCalls = 0;

      await expect(cancel(command)).resolves.toEqual(first);
      expect((await load(arranged.groupId)).version).toBe(left.version);
    });

    it('内部Commandで保存した取消を、同じ内容なら公開経路の取消が再送として返す', async () => {
      const arranged = await groupInviting([recipient]);
      const command = commandFor(arranged);
      commandNow = at(5);
      const internal = await commands.cancelInvitation(command);

      await expect(cancel(command)).resolves.toEqual({
        groupId: internal.groupId,
        invitationId: internal.invitationId,
      });
      expect((await load(arranged.groupId)).version).toBe(internal.version);
    });

    it('同じoperationIdを別の期待版で使うとOPERATION_MISMATCHにする', async () => {
      const arranged = await groupInviting([recipient]);
      const command = commandFor(arranged);
      await cancel(command);

      await expect(
        cancelError({ ...command, expectedVersion: arranged.version + 1 }),
      ).resolves.toBe('OPERATION_MISMATCH');
    });

    it('別Commandで使ったoperationIdはOPERATION_MISMATCHにし、取り消さない', async () => {
      const arranged = await groupInviting([recipient]);
      const operationId = operation();
      await commands.createGroup({ actorSubject: owner, operationId });
      const before = await operationResults(arranged.groupId);

      await expect(
        cancelError(commandFor(arranged, { operationId })),
      ).resolves.toBe('OPERATION_MISMATCH');
      await expectUnchanged(arranged, before);
    });

    it('同じoperationの取消が並行してLockを待つと、一方が保存し他方は保存済みの結果へ収束する（CONFLICTにしない）', async () => {
      const arranged = await groupInviting([recipient]);
      const command = commandFor(arranged);
      const results = await operationResults(arranged.groupId);
      const holder = await lockGroup(arranged.groupId);
      let first: Promise<unknown>;
      let second: Promise<unknown>;
      try {
        first = cancel(command);
        second = cancel(command);
        await waitForWaiters(2);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }

      const [left, right] = await Promise.all([first, second]);
      expect(left).toEqual(right);
      expect((await load(arranged.groupId)).version).toBe(arranged.version + 1);
      expect(await operationResults(arranged.groupId)).toBe(results + 1);
    });
  });

  describe('競合とLock後の再照合（AC-5、OC-INV-3）', () => {
    /** 宛先本人の受諾を公開経路のUse Caseで行い、結果か失敗のcodeを返す。 */
    const acceptOutcome = (arranged: Arranged) =>
      new RecipientInvitationAcceptanceService(acceptance, {
        nextParticipantId: () => ParticipantId.from(nextUuid('9000')),
        now: () => cancelNow,
      })
        .accept({
          actorSubject: recipient,
          operationId: operation(),
          groupId: arranged.groupId,
          invitationId: arranged.invitations[0],
          expectedVersion: arranged.version,
        })
        .then(
          () => 'Accepted',
          (error: unknown) =>
            error instanceof RecipientInvitationAcceptanceApplicationError
              ? error.code
              : 'unexpected',
        );

    it.each([
      ['取消が先', 'cancel', ['Cancelled', 'NOT_FOUND'], 'Cancelled'],
      ['受諾が先', 'accept', ['Accepted', 'CONFLICT'], 'Consumed'],
    ] as const)(
      '受諾と取消が並行してLockを待つと片方だけが成立する（%s）',
      async (_, firstWaiter, expected, status) => {
        const arranged = await groupInviting([recipient]);
        const holder = await lockGroup(arranged.groupId);
        let outcomes: Promise<string[]>;
        try {
          const cancelling = () => cancelOutcome(commandFor(arranged));
          const accepting = () => acceptOutcome(arranged);
          const first = firstWaiter === 'cancel' ? cancelling() : accepting();
          await waitForWaiters(1);
          const second = firstWaiter === 'cancel' ? accepting() : cancelling();
          await waitForWaiters(2);
          outcomes = Promise.all(
            firstWaiter === 'cancel' ? [first, second] : [second, first],
          );
        } finally {
          await holder.query('ROLLBACK');
          holder.release();
        }

        const [cancelResult, acceptResult] = await outcomes;
        expect(
          firstWaiter === 'cancel'
            ? [cancelResult, acceptResult]
            : [acceptResult, cancelResult],
        ).toEqual(expected);
        const saved = await load(arranged.groupId);
        expect(saved.version).toBe(arranged.version + 1);
        expect(
          saved.group.invitations.find(({ id }) =>
            id.equals(arranged.invitations[0]),
          )?.status,
        ).toBe(status);
        expect(await isRecipientIndexed(arranged.groupId, recipient)).toBe(
          false,
        );
      },
    );

    it('別operationの取消が並行してLockを待つと、一方が保存し、後の取消は版の進行でCONFLICTになる', async () => {
      const arranged = await groupInviting([recipient]);
      const holder = await lockGroup(arranged.groupId);
      let results: Promise<string[]>;
      try {
        results = Promise.all([
          cancelOutcome(commandFor(arranged)),
          cancelOutcome(commandFor(arranged)),
        ]);
        await waitForWaiters(2);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }

      expect((await results).sort()).toEqual(['CONFLICT', 'Cancelled']);
      expect((await load(arranged.groupId)).version).toBe(arranged.version + 1);
    });

    it('Lockを待つ間に別の招待で版が進み、自分の索引行が残っていればCONFLICTにする', async () => {
      const arranged = await groupInviting([recipient]);
      const current = await load(arranged.groupId);
      const invitedAt = at(3);
      const invited = current.group.inviteParticipant({
        actorSubject: owner,
        invitationId: InvitationId.from(uuid('a000', 900)),
        targetSubject: other,
        createdAt: invitedAt,
      });
      const holder = await lockGroup(arranged.groupId);
      let pending: Promise<string>;
      try {
        pending = cancelError(commandFor(arranged));
        await waitForWaiters(1);
        const outcome = await writer.persist(holder, {
          group: invited.group,
          expectedVersion: arranged.version,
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
            groupId: arranged.groupId,
            invitationId: invited.invitation.id,
          },
        });
        expect(outcome.kind).toBe('Committed');
        await holder.query('COMMIT');
      } finally {
        holder.release();
      }

      await expect(pending).resolves.toBe('CONFLICT');
      expect((await load(arranged.groupId)).version).toBe(arranged.version + 1);
      expect(
        await invitationStatus(arranged.groupId, arranged.invitations[0]),
      ).toBe('Pending');
    });

    it('Lockを待つ間に自分のaccess索引行が消えたら、Groupを復号せずNOT_FOUNDにする', async () => {
      const arranged = await groupInviting([recipient]);
      const holder = await lockGroup(arranged.groupId);
      let pending: Promise<string>;
      try {
        readKeyCalls = 0;
        pending = cancelError(commandFor(arranged));
        await waitForWaiters(1);
        await holder.query(
          'DELETE FROM group_actor_access_index WHERE group_id = $1',
          [arranged.groupId.value],
        );
        await holder.query('COMMIT');
      } finally {
        holder.release();
      }

      await expect(pending).resolves.toBe('NOT_FOUND');
      expect(readKeyCalls).toBe(0);
      expect(
        await invitationStatus(arranged.groupId, arranged.invitations[0]),
      ).toBe('Pending');
    });

    it('Lockを待つ間にGroupが削除されたら、復号せずNOT_FOUNDにする', async () => {
      const arranged = await groupInviting([recipient]);
      const holder = await lockGroup(arranged.groupId);
      let pending: Promise<string>;
      try {
        readKeyCalls = 0;
        pending = cancelError(commandFor(arranged));
        await waitForWaiters(1);
        await holder.query(
          'DELETE FROM group_aggregate_record WHERE group_id = $1',
          [arranged.groupId.value],
        );
        await holder.query('COMMIT');
      } finally {
        holder.release();
      }

      await expect(pending).resolves.toBe('NOT_FOUND');
      expect(readKeyCalls).toBe(0);
      expect(await reads.load(arranged.groupId)).toBeNull();
    });

    it('同じoperationIdを別Groupの取消で並行に使うと、locatorで後になった側はOPERATION_MISMATCHにして何も保存しない', async () => {
      const first = await groupInviting([recipient]);
      const second = await groupInviting([recipient]);
      const beforeSecond = await operationResults(second.groupId);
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

      // 先の取消はlocatorを書いたままCOMMITの前で止まる。
      const winner = cancel(commandFor(first, { operationId }));
      await reachedCommit;
      // 後の取消は同じlocatorの挿入で先の取消の確定を待つ。
      const loser = cancelError(commandFor(second, { operationId }));
      await waitForWaiters(1);
      release();

      await expect(winner).resolves.toMatchObject({
        invitationId: first.invitations[0],
      });
      await expect(loser).resolves.toBe('OPERATION_MISMATCH');
      expect(unavailableSignals).toBe(0);
      await expectUnchanged(second, beforeSecond);
    });
  });

  describe('障害（AC-7、OC-FAIL-1・OC-FAIL-2）', () => {
    it.each(['throw', 'empty', 'badVersion'] as const)(
      'access索引の鍵が%sならUNAVAILABLEにし、接続を取らず何も変えない',
      async (failure) => {
        const arranged = await groupInviting([recipient]);
        const before = await operationResults(arranged.groupId);
        accessDigestFailure = failure;
        readKeyCalls = 0;
        connects = 0;

        await expect(cancelError(commandFor(arranged))).resolves.toBe(
          'UNAVAILABLE',
        );
        expect(connects).toBe(0);
        expect(readKeyCalls).toBe(0);
        expect(unavailableSignals).toBe(1);
        await expectUnchanged(arranged, before);
      },
    );

    it('Groupの復号に失敗したらUNAVAILABLEにし、rollbackしてLockを残さない', async () => {
      const arranged = await groupInviting([recipient]);
      const before = await operationResults(arranged.groupId);
      readKeyFailure = true;

      await expect(cancelError(commandFor(arranged))).resolves.toBe(
        'UNAVAILABLE',
      );
      readKeyFailure = false;
      await expectUnchanged(arranged, before);
    });

    it('Clockが失敗したらUNAVAILABLEにし、何も変えない', async () => {
      const arranged = await groupInviting([recipient]);
      const before = await operationResults(arranged.groupId);
      clockFailure = true;

      await expect(cancelError(commandFor(arranged))).resolves.toBe(
        'UNAVAILABLE',
      );
      await expectUnchanged(arranged, before);
    });

    it('保存の途中（宛先索引の置き換え）で失敗したら全体をrollbackし、部分保存とLockを残さない', async () => {
      const arranged = await groupInviting([recipient, other]);
      const before = await operationResults(arranged.groupId);
      recipientKeys.currentFailure = true;

      await expect(cancelError(commandFor(arranged))).resolves.toBe(
        'UNAVAILABLE',
      );
      recipientKeys.currentFailure = false;
      expect(await isRecipientIndexed(arranged.groupId, recipient)).toBe(true);
      expect(await isRecipientIndexed(arranged.groupId, other)).toBe(true);
      await expectUnchanged(arranged, before);
    });

    it('COMMITの後に応答を失っても、同じoperationの照合で保存した取消を返す', async () => {
      const arranged = await groupInviting([recipient]);
      commitFault = 'committed-then-lost';

      await expect(cancel(commandFor(arranged))).resolves.toMatchObject({
        invitationId: arranged.invitations[0],
      });
      commitFault = 'none';
      expect((await load(arranged.groupId)).version).toBe(arranged.version + 1);
      expect(unavailableSignals).toBe(1);
    });

    it('COMMITの前に接続を失った場合は、照合で見つからないのでUNAVAILABLEにし、何も変えない', async () => {
      const arranged = await groupInviting([recipient]);
      const before = await operationResults(arranged.groupId);
      commitFault = 'lost-before-commit';

      await expect(cancelError(commandFor(arranged))).resolves.toBe(
        'UNAVAILABLE',
      );
      commitFault = 'none';
      expect(await isRecipientIndexed(arranged.groupId, recipient)).toBe(true);
      await expectUnchanged(arranged, before);
    });

    it('ROLLBACKを送れなかった接続はPoolへ戻さず破棄し、Lockを残さない', async () => {
      const arranged = await groupInviting([recipient]);
      const before = await operationResults(arranged.groupId);
      commitFault = 'rollback-lost';

      await expect(
        cancelError(
          commandFor(arranged, { expectedVersion: arranged.version - 1 }),
        ),
      ).resolves.toBe('CONFLICT');
      commitFault = 'none';
      await expectUnchanged(arranged, before);
    });
  });

  describe('Adapterの判断と計画の検証（Port契約）', () => {
    /** ownerの取消計画を、Lock後の固定版から作る。 */
    const cancelPlan = (
      locked: LoadedGroup,
      invitationId: InvitationId,
      operationId: OperationId,
      fingerprint = cancelInvitationFingerprint(
        locked.group.id,
        invitationId,
        locked.version,
      ),
    ): CommitGroupRequest => {
      const cancelled = locked.group.cancelInvitation({
        actorSubject: owner,
        invitationId,
        cancelledAt: at(5),
      });
      return {
        group: cancelled.group,
        expectedVersion: locked.version,
        stateChanged: true,
        membershipChanges: [],
        invitationChanges: [{ kind: 'Cancelled', invitationId, at: at(5) }],
        groupCloseChanges: [],
        operation: { actorSubject: owner, operationId, fingerprint },
        result: {
          kind: 'InvitationCancelled',
          groupId: locked.group.id,
          invitationId,
        },
      };
    };

    it('判断が例外を投げたら保存せずUnavailableにし、障害を通知する', async () => {
      const arranged = await groupInviting([recipient]);
      const before = await operationResults(arranged.groupId);

      await expect(
        adapter.cancelAsOwner({
          actorSubject: owner,
          operationId: operation(),
          fingerprint: cancelInvitationFingerprint(
            arranged.groupId,
            arranged.invitations[0],
            arranged.version,
          ),
          groupId: arranged.groupId,
          decide: () => {
            throw new Error('decision failed');
          },
        }),
      ).resolves.toEqual({ kind: 'Unavailable' });
      expect(unavailableSignals).toBe(1);
      await expectUnchanged(arranged, before);
    });

    it.each([
      ['別のfingerprint', 'fingerprint'],
      ['別のActor', 'actor'],
      ['同じ版の別Group', 'group'],
      ['取消以外の結果', 'kind'],
    ] as const)(
      '判断の取消計画が事前認可と違う（%s）なら保存せずUnavailableにする',
      async (_, mismatch) => {
        const arranged = await groupInviting([recipient]);
        // ownerが在籍し、版も同じ別Group。事前認可していないGroupへの保存を検出する。
        const another = await groupInviting([recipient]);
        const anotherLoaded = await load(another.groupId);
        expect(anotherLoaded.version).toBe(arranged.version);
        const before = await operationResults(arranged.groupId);
        const beforeAnother = await operationResults(another.groupId);
        const operationId = operation();
        const fingerprint = cancelInvitationFingerprint(
          arranged.groupId,
          arranged.invitations[0],
          arranged.version,
        );

        const outcome = await adapter.cancelAsOwner({
          actorSubject: owner,
          operationId,
          fingerprint,
          groupId: arranged.groupId,
          decide: (locked) => {
            const plan = cancelPlan(
              locked,
              arranged.invitations[0],
              operationId,
            );
            switch (mismatch) {
              case 'fingerprint':
                return {
                  kind: 'Cancel',
                  request: {
                    ...plan,
                    operation: {
                      ...plan.operation,
                      fingerprint: CommandFingerprint.from('other'),
                    },
                  },
                };
              case 'actor':
                return {
                  kind: 'Cancel',
                  request: {
                    ...plan,
                    operation: { ...plan.operation, actorSubject: member },
                  },
                };
              case 'group':
                return {
                  kind: 'Cancel',
                  request: cancelPlan(
                    anotherLoaded,
                    another.invitations[0],
                    operationId,
                    plan.operation.fingerprint,
                  ),
                };
              case 'kind':
                return {
                  kind: 'Cancel',
                  request: {
                    ...plan,
                    result: {
                      kind: 'InvitationCreated',
                      groupId: arranged.groupId,
                      invitationId: arranged.invitations[0],
                    },
                  },
                };
            }
          },
        });

        expect(outcome).toEqual({ kind: 'Unavailable' });
        await expectUnchanged(arranged, before);
        await expectUnchanged(another, beforeAnother);
      },
    );

    it('判断の取消計画が事前認可と一致すれば保存する（上の拒否の対照）', async () => {
      const arranged = await groupInviting([recipient]);
      const operationId = operation();

      const outcome = await adapter.cancelAsOwner({
        actorSubject: owner,
        operationId,
        fingerprint: cancelInvitationFingerprint(
          arranged.groupId,
          arranged.invitations[0],
          arranged.version,
        ),
        groupId: arranged.groupId,
        decide: (locked) => ({
          kind: 'Cancel',
          request: cancelPlan(locked, arranged.invitations[0], operationId),
        }),
      });

      expect(outcome).toMatchObject({
        kind: 'Committed',
        result: {
          kind: 'InvitationCancelled',
          version: arranged.version + 1,
        },
      });
      expect(await isRecipientIndexed(arranged.groupId, recipient)).toBe(false);
    });

    it('判断の拒否は保存せずRejectedで返し、障害を通知しない', async () => {
      const arranged = await groupInviting([recipient]);
      const before = await operationResults(arranged.groupId);

      await expect(
        adapter.cancelAsOwner({
          actorSubject: owner,
          operationId: operation(),
          fingerprint: cancelInvitationFingerprint(
            arranged.groupId,
            arranged.invitations[0],
            arranged.version,
          ),
          groupId: arranged.groupId,
          decide: () => ({ kind: 'Reject', rejection: 'UNAVAILABLE' }),
        }),
      ).resolves.toEqual({ kind: 'Rejected', rejection: 'UNAVAILABLE' });
      expect(unavailableSignals).toBe(0);
      await expectUnchanged(arranged, before);
    });
  });
});

describe('取消は消費済みの招待コードを戻さない（AC-6、OC-INV-2）', () => {
  const f = new RecipientInvitationFixture(TEST_DATABASE_URL);
  beforeAll(() => f.initialize());
  beforeEach(() => f.reset());
  afterAll(() => f.dispose());

  it('コード入力で作った招待をOwnerが取り消しても、コードはconsumedのままで再入力でも招待できない', async () => {
    const issued = await f.issue();
    const created = await f.runtime.create({
      code: issued.code,
      groupId: f.groupId,
      operationId: OperationId.from(`from-code-${randomUUID()}`),
      credential: sessionCredential(10),
      expectedVersion: 1,
    });
    if (created.status !== 'authenticated') {
      throw new Error('expected the invitation to be created from the code');
    }
    const body = JSON.parse(created.value.body) as {
      invitationId: string;
      version: number;
    };
    const consumed = (await f.codes())[0];
    expect(consumed.status).toBe('consumed');
    const { codec, encodeAad, stateWriter, accessIndexDigests, locatorKeys } =
      f.runtimeOptions.group;
    const cancellation = new OwnerInvitationCancellationService(
      new PostgresOwnerInvitationCancellation({
        pool: f.pool,
        codec,
        encodeAad,
        stateWriter,
        accessIndexDigests,
        locatorKeys,
        now: () => new Date(f.now),
      }),
      { now: () => UtcInstant.from(new Date(f.now)) },
    );

    await expect(
      cancellation.cancel({
        actorSubject: ActorSubject.from(actors.owner),
        operationId: OperationId.from(`cancel-${randomUUID()}`),
        groupId: f.groupId,
        invitationId: InvitationId.from(body.invitationId),
        expectedVersion: body.version,
      }),
    ).resolves.toMatchObject({ groupId: f.groupId });

    const loaded = await f.standalone.load(f.groupId);
    expect(loaded?.version).toBe(body.version + 1);
    expect(loaded?.group.invitations.map(({ status }) => status)).toEqual([
      'Cancelled',
    ]);
    const after = (await f.codes())[0];
    expect(after).toEqual(consumed);
    expect(await f.crypto.verifyRecord(after)).toBe(true);
    // 同じコードの再入力は消費済みとして非開示で拒否され、招待は増えない。
    expect(
      await f.runtime.create({
        code: issued.code,
        groupId: f.groupId,
        operationId: OperationId.from(`from-code-${randomUUID()}`),
        credential: sessionCredential(10),
        expectedVersion: body.version + 1,
      }),
    ).toEqual({ status: 'unavailable-to-actor' });
    expect(
      (await f.standalone.load(f.groupId))?.group.invitations,
    ).toHaveLength(1);
  });
});
