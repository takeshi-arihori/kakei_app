import type {
  ProtectedRecordCodec,
  ProtectedRecordHeader,
} from '../../../shared/infrastructure/protected-record/index.js';
import type { Pool, QueryResultRow } from 'pg';

import {
  invitationRecipientIndexDigestInput,
  type GroupInvitationRecipientIndexKeyPort,
} from '../../application/group-access-policy.js';
import type {
  MyPendingInvitationCandidateReadResult,
  MyPendingInvitationListReadPort,
} from '../../application/my-pending-invitation-list-read-port.js';
import { MY_PENDING_INVITATION_CANDIDATE_LIMIT } from '../../application/use-cases/list-my-pending-invitations.js';
import type { ActorSubject } from '../../domain/group.js';
import {
  ContextIndexReadFailure,
  contextIndexPredicate,
  readLockedIndexedGroups,
  runIndexReadTransaction,
} from './context-index-candidate-read.js';

type IndexHitRow = QueryResultRow & { group_id: string };

/**
 * 本人宛てPending一覧の候補を宛先索引から読む（#352）。ADR
 * `recipient-invitation-public-contract` §5 一覧の読取1〜3に従い、業務Pool上の1 Transactionで
 * 次の順に処理する。
 *
 * 1. 鍵Portの現行＋Retiredの全候補digestで宛先索引を引き、索引行の作成時刻（Groupの最終書込）
 *    の新しい順（同時刻は`group_id`昇順）に`limit`＋1件までのGroupIdを得る。`limit`件を
 *    超えた分はLockも復号もせず、続きがあることだけを返す
 * 2. 先頭`limit`件のGroupをGroupId昇順に`FOR SHARE`で固定する
 * 3. Lock後に自分の索引行がまだあるかを確かめ、無ければ並行の受諾・取消等との競合として
 *    復号せずに除く
 * 4. 残ったGroupだけを復号し、固定した版・Policy版と一致することを確かめる
 *
 * 全候補missならGroupを読まず、Group鍵の取得と復号を行わない。宛先・状態・期限の再認可と
 * 不整合のAlertはApplicationが行う。障害は一部だけ返さず`Unavailable`にする。Lock timeout等の
 * Transaction設定はPoolを作るCompositionが持つ。
 */
export class PostgresMyPendingInvitationListReader implements MyPendingInvitationListReadPort {
  /**
   * @param options 業務Poolと既存GM Envelopeの復号、Context単位の宛先索引の鍵。認証Poolを渡さない。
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
      recipientIndexKeys: Pick<
        GroupInvitationRecipientIndexKeyPort,
        'candidateDigests'
      >;
      /** 入力・元例外を含まない障害通知。 */
      onUnavailable?: () => void;
    }>,
  ) {}

  /**
   * @param input 宛先本人（認証で確立したActor）と、Lock・復号するGroupの上限件数（1〜50）。
   * @returns Lock後にも自分の索引行が残っていたGroupと固定版（GroupId昇順）、索引の候補が
   *   上限を超えたか。上限外の件数、鍵・接続・SQL・Lock・復号・版の不一致の障害では
   *   `Unavailable`（一部だけは返さない）。
   */
  async readCandidates(
    input: Readonly<{ recipientSubject: ActorSubject; limit: number }>,
  ): Promise<MyPendingInvitationCandidateReadResult> {
    const { recipientSubject, limit } = input;
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > MY_PENDING_INVITATION_CANDIDATE_LIMIT
    ) {
      return this.unavailable();
    }

    let predicate: ReturnType<typeof contextIndexPredicate>;
    try {
      // 鍵Providerの待機中に業務接続を占有しない。
      predicate = contextIndexPredicate(
        await this.options.recipientIndexKeys.candidateDigests(
          invitationRecipientIndexDigestInput(recipientSubject),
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
             FROM group_invitation_recipient_index i
            WHERE ${predicate.sql}
            ORDER BY i.created_at DESC, i.group_id ASC
            LIMIT $1`,
          [limit + 1, ...predicate.values],
        );
        const hitIds = hits.rows.map(({ group_id }) => group_id);
        if (
          new Set(hitIds).size !== hitIds.length ||
          hitIds.length > limit + 1
        ) {
          // 1つのGroupが複数の鍵版でhitするのは書込の置き換え契約に反する。
          throw new ContextIndexReadFailure();
        }
        const groups = await readLockedIndexedGroups({
          client,
          table: 'group_invitation_recipient_index',
          groupIds: hitIds.slice(0, limit),
          predicate,
          codec: this.options.codec,
          encodeAad: this.options.encodeAad,
        });
        return { groups, moreCandidates: hitIds.length > limit };
      },
    );
    if (!read.ok) {
      return this.unavailable();
    }
    return Object.freeze({
      kind: 'Read',
      groups: Object.freeze(read.value.groups),
      moreCandidates: read.value.moreCandidates,
    });
  }

  private unavailable(): MyPendingInvitationCandidateReadResult {
    try {
      this.options.onUnavailable?.();
    } catch {
      // 通知の失敗で汎用の読取失敗を置き換えない。
    }
    return Object.freeze({ kind: 'Unavailable' });
  }
}
