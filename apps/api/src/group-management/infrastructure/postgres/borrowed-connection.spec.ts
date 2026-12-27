import type { Pool } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';

import {
  openSeveringPool,
  type SeveringPool,
  type SeveringPoint,
} from '../../../../test/support/severing-postgres-server.js';
import {
  GroupManagementDeletionReceiptRecord,
  RetentionIntentVersion,
} from '../../application/group-management-deletion-receipt-port.js';
import { OperationId } from '../../application/group-repository.js';
import { ActorSubject, CloseIntentId, GroupId } from '../../domain/group.js';
import { runIndexReadTransaction } from './context-index-candidate-read.js';
import { PostgresGroupAccessPolicy } from './group-access-policy.js';
import { PostgresGroupManagementRetentionAdapter } from './group-management-retention-adapter.js';
import { PostgresGroupRepository } from './group-repository.js';
import { PostgresPreauthorizedGroupCommand } from './preauthorized-group-command.js';

const groupId = GroupId.from('00000000-0000-4000-8000-000000000408');
const actorSubject = ActorSubject.from('actor-me');
const operationId = OperationId.from('00000000-0000-4000-8000-000000000409');
const intentVersion = RetentionIntentVersion.from(1);
const notUsed = () => Promise.reject(new Error('not used'));

const adapterOptions = (pool: Pool) => ({
  pool,
  stateWriter: { persist: notUsed },
  codec: { open: notUsed, seal: notUsed },
  encodeAad: () => new Uint8Array(),
  locatorKeys: { currentDigest: notUsed, candidateDigests: notUsed },
  accessIndexDigests: {
    digest: () =>
      Promise.resolve({
        digest: new Uint8Array([1]) as never,
        digestKeyVersion: 'access-v1',
      }),
  },
});

const unavailable = { kind: 'Unavailable' };

/** Poolから接続を借りてTransactionを所有する、Group Managementの全箇所。 */
const operations: readonly (readonly [
  name: string,
  run: (pool: Pool) => Promise<unknown>,
  failure: unknown,
])[] = [
  [
    '索引からの読取',
    (pool) => runIndexReadTransaction(pool, () => Promise.resolve('read')),
    { ok: false },
  ],
  [
    '認可を固定した読取',
    (pool) =>
      new PostgresGroupAccessPolicy(adapterOptions(pool)).withSnapshotRead({
        groupId,
        actorSubject,
        callback: notUsed,
      }),
    unavailable,
  ],
  [
    '認可を固定した変更',
    (pool) =>
      new PostgresGroupAccessPolicy(adapterOptions(pool)).withExclusiveMutation(
        {
          expectedPolicies: [
            { groupId, groupVersion: 1, accessPolicyVersion: 1 },
          ],
          callback: notUsed,
        },
      ),
    unavailable,
  ],
  [
    'Group Dataの削除',
    (pool) =>
      new PostgresGroupManagementRetentionAdapter({ pool }).deleteGroupData({
        groupId,
        closeIntentId: CloseIntentId.from(
          '00000000-0000-4000-8000-000000000410',
        ),
        operationId,
        intentVersion,
        receipt: GroupManagementDeletionReceiptRecord.create({
          operationId,
          intentVersion,
          canonicalReceipt: '{}',
        }),
      }),
    unavailable,
  ],
  [
    '退役したClose意図の清掃',
    (pool) =>
      new PostgresGroupManagementRetentionAdapter({
        pool,
      }).purgeRetiredCloseIntents(),
    unavailable,
  ],
  [
    '内部Commandの保存',
    (pool) =>
      // 保存計画を読む前の鍵世代の確認までで終わるので、計画は渡さない。
      new PostgresGroupRepository(adapterOptions(pool)).commit({} as never),
    unavailable,
  ],
  [
    '事前認可つきCommandの保存',
    (pool) =>
      new PostgresPreauthorizedGroupCommand(adapterOptions(pool)).run({
        actorSubject,
        operationId,
        fingerprint: {} as never,
        groupId,
        resultKind: 'InvitationAccepted',
        prepareIndexCheck: () => Promise.resolve(() => Promise.resolve(true)),
        decide: () => {
          throw new Error('not used');
        },
      }),
    unavailable,
  ],
];

describe('Group Managementが借りた接続の切断', () => {
  let severing: SeveringPool | undefined;
  afterEach(async () => {
    await severing?.close();
    severing = undefined;
  });

  describe.each<SeveringPoint>(['queryの実行中', 'queryを実行していない間'])(
    '%s',
    (point) => {
      it.each(operations)(
        '%s: Processを落とさず障害にし、次は新しい接続を使う',
        async (_name, run, failure) => {
          severing = await openSeveringPool(point);

          await expect(run(severing.pool)).resolves.toEqual(failure);

          expect(severing.uncaught).toEqual([]);
          expect(severing.statements).toEqual([['BEGIN']]);

          await run(severing.pool);
          expect(severing.statements).toHaveLength(2);
          expect(severing.statements[1][0]).toBe('BEGIN');
        },
      );
    },
  );

  it.each(operations)(
    '%s: 返した接続を繰り返し借りても、監視が増えない',
    async (_name, run) => {
      severing = await openSeveringPool('切らない');

      for (let count = 0; count < 3; count += 1) await run(severing.pool);

      // 貸し出す直前に残っているのは、Pool自身の監視だけである。
      expect(severing.listenersOnAcquire).toEqual([1, 1, 1]);
      expect(severing.statements).toHaveLength(1);
    },
  );
});
