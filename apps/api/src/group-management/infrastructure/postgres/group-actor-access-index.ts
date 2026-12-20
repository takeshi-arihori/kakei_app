import {
  actorAccessIndexDigestInput,
  type GroupPolicyDigestPort,
} from '../../application/group-policy-digest.js';
import type { ActorSubject, GroupId } from '../../domain/group.js';
import { ContextIndexReadFailure } from './context-index-candidate-read.js';
import type { GroupSqlQuery } from './group-storage-contracts.js';

/** 索引の照会と、Lock後の再照合で同じ文を使う。PKが`(group_id, actor_digest)`なので高々1行。 */
const ACCESS_INDEX_SQL = `SELECT 1
  FROM group_actor_access_index
 WHERE group_id = $1
   AND actor_digest = $2
   AND digest_key_version = $3`;

const keyVersionPattern = /^[A-Za-z0-9._:-]+$/;

/**
 * `group_actor_access_index`を照会する値。Group単位の用途鍵による現行版のdigestを、業務接続を
 * 取る前に求めて固定する。中身は照会にだけ使い、外へ出さない。
 */
export type GroupActorAccessIndexLookup = Readonly<{
  /** 照会文のbind値（GroupId、digest、鍵版）。 */
  values: readonly [string, Buffer, string];
}>;

/**
 * 閲覧者・操作者のaccess索引の照会値を作る（ADR #55 §4、ADR
 * `group-overview-and-owner-invitation-cancel-contract` §3・§4）。コード入力の
 * `loadForInvitation`と同じく、書込と同じGroup単位の用途鍵の現行版digestだけで照会する。
 * 鍵Providerの待機中に業務接続を占有しないよう、接続を取る前に呼ぶ。
 * @param digests 書込と同じGroup単位の用途鍵。
 * @param groupId 照会するGroup。
 * @param actorSubject 認証で確立した閲覧者・操作者。
 * @returns 照会文のbind値。
 * @throws ContextIndexReadFailure digestが空、鍵版が不正（missと誤って扱わないため）。
 * @throws Error 鍵Portの失敗。呼出し側は`Unavailable`にする。
 */
export const prepareGroupActorAccessIndexLookup = async (
  digests: Pick<GroupPolicyDigestPort, 'digest'>,
  groupId: GroupId,
  actorSubject: ActorSubject,
): Promise<GroupActorAccessIndexLookup> => {
  const { digest, digestKeyVersion } = await digests.digest(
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
    throw new ContextIndexReadFailure();
  }
  return Object.freeze({
    values: [groupId.value, Buffer.from(digest), digestKeyVersion] as const,
  });
};

/**
 * 照会値の索引行があるかを、呼出し側のTransactionで確かめる。索引のhitは認可の根拠ではなく、
 * 復号してよい候補であることだけを示す。
 * @param query 呼出し側が開始したTransactionの接続。
 * @param lookup `prepareGroupActorAccessIndexLookup`で作った照会値。
 * @returns 索引行が1行あれば`true`、なければ`false`。
 * @throws ContextIndexReadFailure 2行以上（PKの契約違反）。
 * @throws Error SQLの障害。
 */
export const isGroupActorAccessIndexed = async (
  query: GroupSqlQuery,
  lookup: GroupActorAccessIndexLookup,
): Promise<boolean> => {
  const { rows } = await query.query(ACCESS_INDEX_SQL, lookup.values);
  if (rows.length > 1) {
    throw new ContextIndexReadFailure();
  }
  return rows.length === 1;
};
