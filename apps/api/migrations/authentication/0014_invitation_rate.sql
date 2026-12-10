-- 招待6操作のResource予算（ADR recipient-invitation-public-contract §7、S1）。
-- 0007の認証HTTP予算と表・policy・鍵を共有せず、既存の表・CHECKを変更しない。
CREATE TABLE authentication_http.invitation_rate_policy (
  state_id integer PRIMARY KEY CHECK (state_id = 1),
  policy_version integer NOT NULL CHECK (policy_version = 1),
  deployment_namespace text NOT NULL CHECK (deployment_namespace ~ '^[A-Za-z0-9_-]{1,100}$'),
  key_version text NOT NULL CHECK (key_version ~ '^[A-Za-z0-9_-]{1,64}$'),
  key_check bytea NOT NULL CHECK (octet_length(key_check) = 32)
);
CREATE TABLE authentication_http.invitation_rate_window (
  operation text NOT NULL CHECK (operation IN ('recipient-code-issue','recipient-code-inspect','recipient-code-revoke','recipient-code-use','pending-invitation-list','invitation-accept')),
  kind text NOT NULL CHECK (kind IN ('global','actor')),
  subject_digest bytea NOT NULL CHECK (octet_length(subject_digest) = 32),
  window_start_ms bigint NOT NULL CHECK (window_start_ms BETWEEN 0 AND 9007199254680991 AND window_start_ms % 60000 = 0),
  count bigint NOT NULL CHECK (count BETWEEN 1 AND 601),
  expires_at_ms bigint NOT NULL CHECK (expires_at_ms = window_start_ms + 60000),
  PRIMARY KEY (operation,kind,subject_digest,window_start_ms)
);
CREATE INDEX invitation_rate_window_expiry ON authentication_http.invitation_rate_window (expires_at_ms);
