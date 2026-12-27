import type {
  ProtectedRecordCodec,
  ProtectedRecordHeader,
} from '../../../shared/infrastructure/protected-record/index.js';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

import type { LoadedGroup } from '../../application/group-repository.js';
import { GroupId } from '../../domain/group.js';
import { borrowConnection, returnConnection } from './borrowed-connection.js';
import { PostgresGroupReadRepository } from './group-read-repository.js';

/**
 * Context単位の用途鍵で作る、Actorから全Groupを横断して引く射影索引（#306・#334）。
 * 表名はSQLへ埋め込むので、この固定値以外を受け付けない。
 */
export type ContextIndexTable =
  'group_actor_membership_index' | 'group_invitation_recipient_index';

/** 鍵Portが返す読取候補。鍵版ごとに1件で、索引の`actor_digest`と`digest_key_version`に対応する。 */
export type ContextIndexCandidate = Readonly<{
  /** 用途鍵で作った非空のdigest。 */
  digest: Uint8Array;
  /** digestを作った鍵版。`^[A-Za-z0-9._:-]+$`で255文字以下。 */
  digestKeyVersion: string;
}>;

/** 候補を照会するSQLの条件とbind値。条件は表の別名`i`を参照し、bind値は`$2`から始まる。 */
export type ContextIndexPredicate = Readonly<{
  /** `(i.actor_digest = $2 AND i.digest_key_version = $3) OR ...`の形の条件。 */
  sql: string;
  /** 条件のbind値。`$1`は呼出し側が件数上限やGroupIdに使う。 */
  values: readonly unknown[];
}>;

/** 索引からの読取の失敗。原因・入力・SQLを持たず、呼出し側が`Unavailable`へまとめる。 */
export class ContextIndexReadFailure extends Error {
  constructor() {
    super('Context index read failed');
    this.name = 'ContextIndexReadFailure';
  }
}

type LockedGroupRow = QueryResultRow & {
  aggregate_version: string;
  access_policy_version: string;
};

const keyVersionPattern = /^[A-Za-z0-9._:-]+$/;

const contextIndexTables: ReadonlySet<string> = new Set<ContextIndexTable>([
  'group_actor_membership_index',
  'group_invitation_recipient_index',
]);

/**
 * 保存行の版（`aggregate_version`・`access_policy_version`のtext表現）を読む。先頭0、0以下、
 * safe integerを超える値は保存の契約に反するので受け付けない。
 * @param value 保存行から読んだ版のtext表現。復号の前に検査する。
 * @returns 検査を通った版（1以上のsafe integer）。
 * @throws ContextIndexReadFailure 保存の形でない場合。
 */
export const storedVersion = (value: string): number => {
  if (!/^[1-9][0-9]*$/.test(value)) throw new ContextIndexReadFailure();
  const version = Number(value);
  if (!Number.isSafeInteger(version)) throw new ContextIndexReadFailure();
  return version;
};

/**
 * 鍵Portの候補を検証し、索引照会のOR条件とbind値へ写す。候補0件、空digest、不正または
 * 重複した鍵版は照会せずに失敗する（全候補でmissしたと誤って扱わない）。
 * @param candidates 鍵Portの`candidateDigests`が返した現行とRetiredの候補。
 * @returns 別名`i`を参照し、bind値が`$2`から始まる条件。
 * @throws ContextIndexReadFailure 候補が不正な場合。
 */
export const contextIndexPredicate = (
  candidates: readonly ContextIndexCandidate[],
): ContextIndexPredicate => {
  if (candidates.length === 0) throw new ContextIndexReadFailure();
  const versions = new Set<string>();
  const values: unknown[] = [];
  const predicates = candidates.map(({ digest, digestKeyVersion }, index) => {
    if (
      !(digest instanceof Uint8Array) ||
      digest.length === 0 ||
      typeof digestKeyVersion !== 'string' ||
      digestKeyVersion.length > 255 ||
      !keyVersionPattern.test(digestKeyVersion) ||
      versions.has(digestKeyVersion)
    ) {
      throw new ContextIndexReadFailure();
    }
    versions.add(digestKeyVersion);
    values.push(Buffer.from(digest), digestKeyVersion);
    const digestParameter = 2 + index * 2;
    return `(i.actor_digest = $${digestParameter} AND i.digest_key_version = $${digestParameter + 1})`;
  });
  return Object.freeze({
    sql: `(${predicates.join(' OR ')})`,
    values: Object.freeze(values),
  });
};

/**
 * 索引にhitしたGroupを固定し、Lock後にも自分の索引行が残るGroupだけを復号して返す
 * （#306 2A、ADR `recipient-invitation-public-contract` §5 一覧の読取2・3）。
 *
 * 1. CommandのFOR UPDATEと同じGroupId昇順に`FOR SHARE`する。Lock待ちの間に削除された
 *    Groupは除く
 * 2. Lock後に同じ候補digestで索引行を再確認し、消えていれば並行の変更との正常な競合として
 *    復号せずに除く
 * 3. 残ったGroupを既存の共通Readerで復号し、固定した版・Policy版との一致を確かめる
 *
 * operation locatorは読まない。誤って読もうとしたら失敗させる。
 * @param input 呼出し側が開始したTransactionの接続、索引の表、hitしたGroupId、照会条件、復号の能力。
 * @returns GroupId昇順の固定版Group。競合で除いたGroupは含めない。
 * @throws ContextIndexReadFailure 固定値以外の表名、Lockした行や版の不一致。
 * @throws Error SQL、Lock、復号の障害。呼出し側がrollbackして`Unavailable`にする。
 */
export const readLockedIndexedGroups = async (
  input: Readonly<{
    /** 呼出し側がBEGIN済みの接続。COMMIT／ROLLBACKはしない。 */
    client: Pick<PoolClient, 'query'>;
    /** 再確認する索引の表。 */
    table: ContextIndexTable;
    /** 索引でhitしたGroupId。重複がないことは呼出し側が確かめる。 */
    groupIds: readonly string[];
    /** hitの照会と同じ候補の条件。 */
    predicate: ContextIndexPredicate;
    /** 期待Header照合を行う既存AEAD。 */
    codec: Pick<ProtectedRecordCodec, 'open'>;
    /** 既存Envelopeのcanonical AAD。 */
    encodeAad: (header: ProtectedRecordHeader) => Uint8Array;
  }>,
): Promise<LoadedGroup[]> => {
  const { client, table, predicate } = input;
  if (!contextIndexTables.has(table)) {
    // 表名はSQLへ埋め込むので、型を迂回した値も照会前に拒否する。
    throw new ContextIndexReadFailure();
  }
  const reader = new PostgresGroupReadRepository({
    database: client,
    codec: input.codec,
    encodeAad: input.encodeAad,
    locatorKeys: {
      currentDigest: () => Promise.reject(new ContextIndexReadFailure()),
      candidateDigests: () => Promise.reject(new ContextIndexReadFailure()),
    },
  });
  const groups: LoadedGroup[] = [];
  for (const id of [...input.groupIds].sort()) {
    const groupId = GroupId.from(id);
    const locked = await client.query<LockedGroupRow>(
      `SELECT aggregate_version, access_policy_version
         FROM group_aggregate_record
        WHERE group_id = $1
        FOR SHARE`,
      [groupId.value],
    );
    if (locked.rows.length === 0) {
      // Lock待ちの間にRetention等で削除された。索引行もcascadeで消えている。
      continue;
    }
    const fixed = locked.rows[0];
    if (locked.rows.length !== 1 || fixed === undefined) {
      throw new ContextIndexReadFailure();
    }
    const stillIndexed = await client.query(
      `SELECT 1
         FROM ${table} i
        WHERE i.group_id = $1 AND ${predicate.sql}`,
      [groupId.value, ...predicate.values],
    );
    if (stillIndexed.rows.length === 0) {
      // 並行の変更との正常な競合。復号せず、Alertもしない。
      continue;
    }
    const loaded = await reader.load(groupId);
    if (
      loaded === null ||
      !loaded.group.id.equals(groupId) ||
      loaded.version !== storedVersion(fixed.aggregate_version) ||
      loaded.group.accessPolicyVersion !==
        storedVersion(fixed.access_policy_version)
    ) {
      throw new ContextIndexReadFailure();
    }
    groups.push(
      Object.freeze({ group: loaded.group, version: loaded.version }),
    );
  }
  return groups;
};

/**
 * 業務Poolの接続で読取の1 Transactionを所有する。失敗時はrollbackし、rollbackにも失敗した
 * 接続はTransactionが残り得るのでPoolへ戻さず破棄する。
 * @param pool 業務Pool。認証Poolを渡さない。
 * @param work BEGIN後に実行する読取。COMMIT／ROLLBACKはしない。
 * @returns commitできた読取結果、または失敗（原因は返さない）。
 */
export const runIndexReadTransaction = async <T>(
  pool: Pick<Pool, 'connect'>,
  work: (client: PoolClient) => Promise<T>,
): Promise<Readonly<{ ok: true; value: T }> | Readonly<{ ok: false }>> => {
  let client: PoolClient | undefined;
  let transactionOpen = false;
  let discardConnection = false;
  try {
    client = await borrowConnection(pool);
    await client.query('BEGIN');
    transactionOpen = true;
    const value = await work(client);
    await client.query('COMMIT');
    transactionOpen = false;
    return { ok: true, value };
  } catch {
    if (client !== undefined && transactionOpen) {
      discardConnection = !(await rollback(client));
    }
    return { ok: false };
  } finally {
    if (client !== undefined) returnConnection(client, discardConnection);
  }
};

const rollback = async (client: PoolClient): Promise<boolean> => {
  try {
    await client.query('ROLLBACK');
    return true;
  } catch {
    // 接続喪失でRollback不能でも、汎用の失敗結果を置き換えない。
    return false;
  }
};
