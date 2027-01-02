import type {
  ProtectedRecordCodec,
  ProtectedRecordHeader,
} from '../../../shared/infrastructure/protected-record/index.js';
import type { QueryResultRow } from 'pg';

import type { LoadedGroup } from '../../application/group-repository.js';
import type { GroupId } from '../../domain/group.js';
import {
  ContextIndexReadFailure,
  storedVersion,
} from './context-index-candidate-read.js';
import {
  isGroupActorAccessIndexed,
  type GroupActorAccessIndexLookup,
} from './group-actor-access-index.js';
import { PostgresGroupReadRepository } from './group-read-repository.js';
import type { GroupSqlQuery } from './group-storage-contracts.js';

type LockedGroupRow = QueryResultRow & {
  aggregate_version: string;
  access_policy_version: string;
};

/** 索引で事前認可したGroupを復号するための、既存GM Envelopeの能力。 */
export type AccessIndexedGroupDecryption = Readonly<{
  /** 期待Header照合を行う既存AEAD。 */
  codec: Pick<ProtectedRecordCodec, 'open'>;
  /** 既存Envelopeのcanonical AAD。 */
  encodeAad: (header: ProtectedRecordHeader) => Uint8Array;
}>;

/**
 * `group_actor_access_index`で事前認可したGroupを、`FOR SHARE`で固定した版で読む。
 * Group概要（#358）と、支出・精算のための在籍確認（#383・#454）が共有する。
 *
 * 1. 索引を照会する。missならGroupをLockも復号もしない
 * 2. Groupの保存行を`FOR SHARE`で固定する。Lock待ちの間にGroup行が消えていれば
 *    （索引行もcascadeで消える）、復号しない
 * 3. 同じ条件で索引を再照合し、消えていれば並行の変更（退出、Archive等）との正常な競合として
 *    復号しない
 * 4. 既存の共通Readerで復号し、固定した版・Policy版と一致することを確かめる
 *
 * `SELECT`だけを発行し、Transactionを開始も終了もしない。3はLock待ちの間のcommitを読む必要が
 * あるので、呼出し側はREAD COMMITTEDのTransactionで呼ぶ。索引のhitは認可の根拠ではないので、
 * 返したGroupの再認可は呼出し側が行う。
 * @param query 呼出し側が開始したTransactionのquery能力。
 * @param groupId 読むGroup。
 * @param lookup 同じGroupと閲覧者・操作者の索引の照会値。
 * @param decryption 復号の能力。
 * @returns 固定した版のGroup。索引のmissと、Lock後のGroup行・索引行の消滅は区別せず`null`。
 * @throws ContextIndexReadFailure 行数や版が保存の契約に反する。
 * @throws Error SQL、Lock、復号の障害。
 */
export const readAccessIndexedGroup = async (
  query: GroupSqlQuery,
  groupId: GroupId,
  lookup: GroupActorAccessIndexLookup,
  decryption: AccessIndexedGroupDecryption,
): Promise<LoadedGroup | null> => {
  if (!(await isGroupActorAccessIndexed(query, lookup))) {
    return null;
  }
  const locked = await query.query<LockedGroupRow>(
    `SELECT aggregate_version, access_policy_version
       FROM group_aggregate_record
      WHERE group_id = $1
      FOR SHARE`,
    [groupId.value],
  );
  if (locked.rows.length === 0) {
    return null;
  }
  const fixed = locked.rows[0];
  if (locked.rows.length !== 1 || fixed === undefined) {
    throw new ContextIndexReadFailure();
  }
  const version = storedVersion(fixed.aggregate_version);
  const accessPolicyVersion = storedVersion(fixed.access_policy_version);
  if (!(await isGroupActorAccessIndexed(query, lookup))) {
    return null;
  }
  const loaded = await new PostgresGroupReadRepository({
    database: query,
    codec: decryption.codec,
    encodeAad: decryption.encodeAad,
    // operation locatorは読まないので、locatorの鍵は誤って使えば失敗させる。
    locatorKeys: {
      currentDigest: () => Promise.reject(new ContextIndexReadFailure()),
      candidateDigests: () => Promise.reject(new ContextIndexReadFailure()),
    },
  }).load(groupId);
  if (
    loaded === null ||
    !loaded.group.id.equals(groupId) ||
    loaded.version !== version ||
    loaded.group.accessPolicyVersion !== accessPolicyVersion
  ) {
    throw new ContextIndexReadFailure();
  }
  return loaded;
};
