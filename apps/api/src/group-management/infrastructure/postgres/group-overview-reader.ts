import type {
  ProtectedRecordCodec,
  ProtectedRecordHeader,
} from '../../../shared/infrastructure/protected-record/index.js';
import type { Pool } from 'pg';

import type {
  GroupOverviewReadPort,
  GroupOverviewReadResult,
} from '../../application/group-overview-read-port.js';
import type { GroupPolicyDigestPort } from '../../application/group-policy-digest.js';
import type { LoadedGroup } from '../../application/group-repository.js';
import { ActorSubject, GroupId } from '../../domain/group.js';
import { readAccessIndexedGroup } from './access-indexed-group-read.js';
import { runIndexReadTransaction } from './context-index-candidate-read.js';
import {
  prepareGroupActorAccessIndexLookup,
  type GroupActorAccessIndexLookup,
} from './group-actor-access-index.js';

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
 * 1〜4は、支出のための在籍確認（#383）と共通の[`readAccessIndexedGroup`](access-indexed-group-read.ts)が
 * 行う。対象者の再認可、不整合のAlert、Clock、要約はApplicationが行う。digestは接続を取る前に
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

    let lookup: GroupActorAccessIndexLookup;
    try {
      // 鍵Providerの待機中に業務接続を占有しない。不正なdigestはmissと誤って扱わない。
      lookup = await prepareGroupActorAccessIndexLookup(
        this.options.accessIndexDigests,
        groupId,
        actorSubject,
      );
    } catch {
      return this.unavailable();
    }

    const read = await runIndexReadTransaction(
      this.options.pool,
      (client): Promise<LoadedGroup | null> =>
        readAccessIndexedGroup(client, groupId, lookup, this.options),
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

  private unavailable(): GroupOverviewReadResult {
    try {
      this.options.onUnavailable?.();
    } catch {
      // 通知の失敗で汎用の読取失敗を置き換えない。
    }
    return Object.freeze({ kind: 'Unavailable' });
  }
}
