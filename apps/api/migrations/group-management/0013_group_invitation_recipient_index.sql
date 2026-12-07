-- ADR recipient-invitation-public-contract（#246）§5。本人宛てPending一覧の候補列挙と
-- 受諾の事前認可だけに使う宛先索引。宛先のActor subjectは暗号化Payload内にあり、
-- 既存Group行からSQLだけでは索引を作れない。既存Group行があれば中断し、backfillは
-- 別のOwner Decisionで扱う（#306の0012と同じ）。SHARE ModeのLockで、行数確認から
-- DDLまでの間のGroup作成を止める。
LOCK TABLE group_aggregate_record IN SHARE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM group_aggregate_record LIMIT 1) THEN
    RAISE EXCEPTION 'existing group rows require an owner decision before adding the invitation recipient index';
  END IF;
END
$$;

-- 平文はContext単位の用途鍵による宛先Actorのdigest、その鍵版、Random Group ID、
-- 技術Timestampだけ。invitationId、状態、期限、業務時刻は保存しない。
CREATE TABLE group_invitation_recipient_index (
  actor_digest bytea NOT NULL CHECK (octet_length(actor_digest) > 0),
  digest_key_version text NOT NULL CHECK (digest_key_version ~ '^[A-Za-z0-9._:-]+$'),
  group_id uuid NOT NULL REFERENCES group_aggregate_record(group_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (actor_digest, digest_key_version, group_id)
);

CREATE INDEX group_invitation_recipient_index_group_idx
  ON group_invitation_recipient_index (group_id);
