import type {
  ProtectedRecordCodec,
  ProtectedRecordHeader,
} from '../../../shared/infrastructure/protected-record/index.js';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

import type {
  GroupOverviewReadPort,
  GroupOverviewReadResult,
} from '../../application/group-overview-read-port.js';
import {
  actorAccessIndexDigestInput,
  type GroupPolicyDigestPort,
} from '../../application/group-policy-digest.js';
import type { LoadedGroup } from '../../application/group-repository.js';
import { ActorSubject, GroupId } from '../../domain/group.js';
import {
  ContextIndexReadFailure,
  runIndexReadTransaction,
  storedVersion,
} from './context-index-candidate-read.js';
import { PostgresGroupReadRepository } from './group-read-repository.js';

type LockedGroupRow = QueryResultRow & {
  aggregate_version: string;
  access_policy_version: string;
};

const keyVersionPattern = /^[A-Za-z0-9._:-]+$/;

/** 索引の照会と、Lock後の再照合で同じ文を使う。PKが`(group_id, actor_digest)`なので高々1行。 */
const ACCESS_INDEX_SQL = `SELECT 1
  FROM group_actor_access_index
 WHERE group_id = $1
   AND actor_digest = $2
   AND digest_key_version = $3`;

/**
 * Group概要のGroupを、`group_actor_access_index`で事前認可してから固定版で読む（#358、ADR
 * `group-overview-and-owner-invitation-cancel-contract` §3の判定順2〜4）。業務Pool上の
 * 1 Transactionで次の順に処理し、commitしてから返す。
 *
 * 1. Group単位の用途鍵による閲覧者の現行版digest（コード入力の`loadForInvitation`と同じ）で
 *    索引を照会する。missならGroupをLockも復号もせず`NotIndexed`
 * 2. hitならGroupの保存行を`FOR SHARE`で固定する。Lock待ちの間にRetention等でGroup行が
 *    消えていれば（索引行もcascadeで消える）、復号せず`NotIndexed`
 * 3. 同じ条件で索引を再照合し、消えていれば並行の変更（退出、Archive等）との正常な競合として
 *    復号せず`NotIndexed`。Alertはしない
 * 4. 既存の共通Readerで復号し、固定した版・Policy版と一致することを確かめる
 *
 * 対象者の再認可、不整合のAlert、Clock、要約はApplicationが行う。digestは接続を取る前に
 * 求め、鍵Providerの待機中に業務接続を占有しない。障害は`Unavailable`にまとめ、原因・入力・
 * digestを返さない。Lock timeout等のTransaction設定はPoolを作るCompositionが持つ。
 */
export class PostgresGroupOverviewReader implements GroupOverviewReadPort {
  /**
   * @param options 業務Poolと既存GM Envelopeの復号、Group単位のaccess索引の用途鍵。
   *   認証Poolを渡さない。
   */
  constructor(
    private readonly options: Readonly<{
      /** 業務Pool。読取のTransactionをこのAdapterが所有する。 */
      pool: Pick<Pool, 'connect'>;
      /** 期待Header照合を行う既存AEAD。 */
      codec: Pick<ProtectedRecordCodec, 'open'>;
      /** 既存Envelopeのcanonical AAD。 */
      encodeAad: (header: ProtectedRecordHeader) => Uint8Array;
      /** 書込と同じGroup単位の用途鍵。現行版のdigestだけで照会する。 */
      accessIndexDigests: Pick<GroupPolicyDigestPort, 'digest'>;
      /** 入力・元例外を含まない障害通知。 */
      onUnavailable?: () => void;
    }>,
  ) {}

  /**
   * @param input 読むGroupと、認証で確立した閲覧者。
   * @returns Lock後にも索引行が残っていたGroupと固定版、索引にない（`NotIndexed`）、
   *   または鍵・接続・SQL・Lock・復号・版の不一致の障害時の`Unavailable`。
   */
  async readForViewer(
    input: Readonly<{ groupId: GroupId; actorSubject: ActorSubject }>,
  ): Promise<GroupOverviewReadResult> {
    const { groupId, actorSubject } = input;
    if (
      !(groupId instanceof GroupId) ||
      !(actorSubject instanceof ActorSubject)
    ) {
      return this.unavailable();
    }

    let values: unknown[];
    try {
      // 鍵Providerの待機中に業務接続を占有しない。
      const { digest, digestKeyVersion } =
        await this.options.accessIndexDigests.digest(
          actorAccessIndexDigestInput(groupId, actorSubject),
        );
      if (
        !(digest instanceof Uint8Array) ||
        digest.length === 0 ||
        typeof digestKeyVersion !== 'string' ||
        digestKeyVersion.length > 255 ||
        !keyVersionPattern.test(digestKeyVersion)
      ) {
        // 不正なdigestで照会して、missと誤って扱わない。
        return this.unavailable();
      }
      values = [groupId.value, Buffer.from(digest), digestKeyVersion];
    } catch {
      return this.unavailable();
    }

    const read = await runIndexReadTransaction(
      this.options.pool,
      async (client): Promise<LoadedGroup | null> => {
        if (!indexed((await client.query(ACCESS_INDEX_SQL, values)).rows)) {
          return null;
        }
        const locked = await client.query<LockedGroupRow>(
          `SELECT aggregate_version, access_policy_version
             FROM group_aggregate_record
            WHERE group_id = $1
            FOR SHARE`,
          [groupId.value],
        );
        if (locked.rows.length === 0) {
          // Lock待ちの間にRetention等で削除された。索引行もcascadeで消えている。
          return null;
        }
        const fixed = locked.rows[0];
        if (locked.rows.length !== 1 || fixed === undefined) {
          throw new ContextIndexReadFailure();
        }
        const version = storedVersion(fixed.aggregate_version);
        const accessPolicyVersion = storedVersion(fixed.access_policy_version);
        if (!indexed((await client.query(ACCESS_INDEX_SQL, values)).rows)) {
          // 並行の変更との正常な競合。復号せず、Alertもしない。
          return null;
        }
        const loaded = await this.reader(client).load(groupId);
        if (
          loaded === null ||
          !loaded.group.id.equals(groupId) ||
          loaded.version !== version ||
          loaded.group.accessPolicyVersion !== accessPolicyVersion
        ) {
          throw new ContextIndexReadFailure();
        }
        return loaded;
      },
    );
    if (!read.ok) {
      return this.unavailable();
    }
    if (read.value === null) {
      return Object.freeze({ kind: 'NotIndexed' });
    }
    return Object.freeze({
      kind: 'Read',
      group: read.value.group,
      version: read.value.version,
    });
  }

  /** operation locatorは読まないので、locatorの鍵は誤って使えば失敗させる。 */
  private reader(client: PoolClient): PostgresGroupReadRepository {
    return new PostgresGroupReadRepository({
      database: client,
      codec: this.options.codec,
      encodeAad: this.options.encodeAad,
      locatorKeys: {
        currentDigest: () => Promise.reject(new ContextIndexReadFailure()),
        candidateDigests: () => Promise.reject(new ContextIndexReadFailure()),
      },
    });
  }

  private unavailable(): GroupOverviewReadResult {
    try {
      this.options.onUnavailable?.();
    } catch {
      // 通知の失敗で汎用の読取失敗を置き換えない。
    }
    return Object.freeze({ kind: 'Unavailable' });
  }
}

/**
 * 索引の照会結果を判定する。PKにより高々1行なので、2行以上は保存の契約違反として失敗させる。
 * @throws ContextIndexReadFailure 2行以上の場合。
 */
const indexed = (rows: readonly unknown[]): boolean => {
  if (rows.length > 1) {
    throw new ContextIndexReadFailure();
  }
  return rows.length === 1;
};
