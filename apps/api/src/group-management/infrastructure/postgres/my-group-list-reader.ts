import type {
  ProtectedRecordCodec,
  ProtectedRecordHeader,
} from '../../../shared/infrastructure/protected-record/index.js';
import type { Pool, QueryResultRow } from 'pg';

import {
  actorMembershipIndexDigestInput,
  type GroupActorMembershipIndexKeyPort,
} from '../../application/group-access-policy.js';
import type {
  MyGroupCandidateReadResult,
  MyGroupListReadPort,
} from '../../application/my-group-list-read-port.js';
import { MY_GROUP_LIST_LIMIT } from '../../application/use-cases/list-my-groups.js';
import type { ActorSubject } from '../../domain/group.js';
import {
  ContextIndexReadFailure,
  contextIndexPredicate,
  readLockedIndexedGroups,
  runIndexReadTransaction,
} from './context-index-candidate-read.js';

type IndexHitRow = QueryResultRow & { group_id: string };

/** 1回の読取で引く候補の上限。Use Caseの上限＋続きの有無の判定用の1件。 */
const MAX_CANDIDATE_LIMIT = MY_GROUP_LIST_LIMIT + 1;

/**
 * 自分のGroup一覧の候補をActor単位のGroup索引から読む（#310）。
 * Group一覧ADR（#305）論点4とActor単位のGroup索引ADR（#306）§2に従い、業務Pool上の
 * 1 Transactionで次の順に処理する。
 *
 * 1. 鍵Portの現行＋Retiredの全候補digestで索引を引き、`group_aggregate_record.created_at`の
 *    新しい順（同時刻は`group_id`昇順）に最大`limit`件のGroupIdを得る
 * 2. hitしたGroupをGroupId昇順に`FOR SHARE`で固定する
 * 3. Lock後に自分の索引行がまだあるかを確かめ、無ければ競合として復号せずに除く
 * 4. 残ったGroupだけを復号し、固定した版・Policy版と一致することを確かめる
 *
 * 全候補missならGroupを読まず、Group鍵の取得と復号を行わない（存在非開示）。索引行が
 * 残っているGroupの再認可はApplicationが行い、否ならAlertする。障害は一部だけ返さず
 * `Unavailable`にする。Lock timeout等のTransaction設定はPoolを作るCompositionが持つ。
 */
export class PostgresMyGroupListReader implements MyGroupListReadPort {
  /**
   * @param options 業務Poolと既存GM Envelopeの復号、Context単位の索引鍵。認証Poolを渡さない。
   */
  constructor(
    private readonly options: Readonly<{
      /** 業務Pool。読取のTransactionをこのAdapterが所有する。 */
      pool: Pick<Pool, 'connect'>;
      /** 期待Header照合を行う既存AEAD。 */
      codec: Pick<ProtectedRecordCodec, 'open'>;
      /** 既存Envelopeのcanonical AAD。 */
      encodeAad: (header: ProtectedRecordHeader) => Uint8Array;
      /** 読取は現行＋Retiredの全候補を使う。書込用の`currentDigest`は使わない。 */
      membershipIndexKeys: Pick<
        GroupActorMembershipIndexKeyPort,
        'candidateDigests'
      >;
      /** 入力・元例外を含まない障害通知。 */
      onUnavailable?: () => void;
    }>,
  ) {}

  /**
   * @param input 一覧を読むActor（認証で確立したActor）と、索引から引く上限件数（1〜51）。
   * @returns Lock後にも自分の索引行が残っていたGroup（GroupId昇順）と、競合で除いた分を含む
   *   索引のhit数。上限外の件数、鍵・接続・SQL・Lock・復号・版の不一致の障害では
   *   `Unavailable`（一部だけは返さない）。
   */
  async readCandidates(
    input: Readonly<{ actorSubject: ActorSubject; limit: number }>,
  ): Promise<MyGroupCandidateReadResult> {
    const { actorSubject, limit } = input;
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > MAX_CANDIDATE_LIMIT
    ) {
      return this.unavailable();
    }

    let predicate: ReturnType<typeof contextIndexPredicate>;
    try {
      // 鍵Providerの待機中に業務接続を占有しない。
      predicate = contextIndexPredicate(
        await this.options.membershipIndexKeys.candidateDigests(
          actorMembershipIndexDigestInput(actorSubject),
        ),
      );
    } catch {
      return this.unavailable();
    }

    const read = await runIndexReadTransaction(
      this.options.pool,
      async (client) => {
        const hits = await client.query<IndexHitRow>(
          `SELECT i.group_id
             FROM group_actor_membership_index i
             JOIN group_aggregate_record g ON g.group_id = i.group_id
            WHERE ${predicate.sql}
            ORDER BY g.created_at DESC, i.group_id ASC
            LIMIT $1`,
          [limit, ...predicate.values],
        );
        const hitIds = hits.rows.map(({ group_id }) => group_id);
        if (new Set(hitIds).size !== hitIds.length || hitIds.length > limit) {
          // 1つのGroupが複数の鍵版でhitするのは書込の置き換え契約に反する。
          throw new ContextIndexReadFailure();
        }
        const groups = await readLockedIndexedGroups({
          client,
          table: 'group_actor_membership_index',
          groupIds: hitIds,
          predicate,
          codec: this.options.codec,
          encodeAad: this.options.encodeAad,
        });
        return { groups, indexHitCount: hitIds.length };
      },
    );
    if (!read.ok) {
      return this.unavailable();
    }
    return Object.freeze({
      kind: 'Read',
      groups: Object.freeze(read.value.groups.map(({ group }) => group)),
      indexHitCount: read.value.indexHitCount,
    });
  }

  private unavailable(): MyGroupCandidateReadResult {
    try {
      this.options.onUnavailable?.();
    } catch {
      // 通知の失敗で汎用の読取失敗を置き換えない。
    }
    return Object.freeze({ kind: 'Unavailable' });
  }
}
