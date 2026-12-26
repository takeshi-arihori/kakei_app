-- ADR expense-registration-consistency-and-protection §3〜§5（#398）。Expense Recordingの支出と、
-- 登録の再送照合の保存先。Group Managementの表へはFKを張らない（削除はDeletion Portで行う）。
--
-- 平文はRandom ID、版、暗号の技術項目、技術Timestamp、用途別Digestだけ。金額、発生日、内容、
-- 実支払者、登録時の参加者、割合、負担額、登録者、登録時刻はciphertextの中にだけ置く。
-- expense_idは、Envelopeの論理Record IDを兼ねる。
CREATE TABLE expense_aggregate_record (
  expense_id uuid PRIMARY KEY,
  group_id uuid NOT NULL,
  aggregate_version bigint NOT NULL CHECK (aggregate_version >= 1),
  envelope_version smallint NOT NULL CHECK (envelope_version > 0),
  algorithm_id text NOT NULL CHECK (algorithm_id = 'AES-256-GCM'),
  schema_version bigint NOT NULL CHECK (schema_version > 0),
  key_version text NOT NULL CHECK (key_version ~ '^[A-Za-z0-9._:-]+$'),
  ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) > 0),
  nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
  authentication_tag bytea NOT NULL CHECK (octet_length(authentication_tag) = 16),
  -- 並びと`after`の基準にだけ使う。公開する登録時刻は、ciphertextの中の値。
  created_at timestamptz NOT NULL,
  UNIQUE (group_id, expense_id)
);

-- 一覧の並び（登録の新しい順、同時刻はexpense_idの昇順）。
CREATE INDEX expense_aggregate_record_group_created_idx
  ON expense_aggregate_record (group_id, created_at DESC, expense_id);

-- 登録操作の成功記録。主キーで、同じ操作の同時実行を1件に確定させる。
-- 鍵は1世代だけを扱う。版を固定し、旧版の行を見落とした重複登録を防ぐ。
CREATE TABLE expense_operation_locator (
  group_id uuid NOT NULL,
  locator_digest bytea NOT NULL CHECK (octet_length(locator_digest) = 32),
  request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
  digest_key_version text NOT NULL CHECK (digest_key_version = 'expense-operation-v1'),
  expense_id uuid NOT NULL UNIQUE,
  PRIMARY KEY (group_id, locator_digest),
  FOREIGN KEY (group_id, expense_id)
    REFERENCES expense_aggregate_record (group_id, expense_id) ON DELETE CASCADE
);
