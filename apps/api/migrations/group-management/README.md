# Group ManagementのMigration

`0001_group_management_storage.sql`は、ADR #55で採用した初期PostgreSQL 17保存構造の正本です。`applySqlMigrations`で番号順に適用します。Runnerは正確なSHA-256 Checksumを`app_schema_migrations`へ記録し、同じ内容の再実行をSkipします。適用済みVersionのFile内容が変更されている場合は拒否します。

`0002_group_locator_v2.sql`は、ADR #85のLocator構造とADR #73の保護されたGroup終了履歴構造を追加します。Migrationはv1 Locator Tableの行数を確認する前に`ACCESS EXCLUSIVE` Lockを取得します。v1に1行でもあればErrorとしてMigration Transaction全体をRollbackし、別のOwner Decisionによる解決を必要とします。行数が0ならv1 Tableを保持したまま、`group_operation_locator_v2`、`group_operation_locator_key_state`、`group_close_history_record`を追加します。v1の行・Table・Columnは削除しません。未使用v1 Tableの除去は、別途互換性Reviewを行った後のContract Migrationでのみ可能です。

`0003_close_intent_registry.sql`は、[ADR #102](../../../../docs/adr/close-intent-id-retention-boundary.md)に従ってCloseIntent Registryを追加します。Groupの存在中からGroup削除の1年後までCloseIntentIdの一意性を強制します。Group ManagementのRetention Transactionで行を退役させるまでは、Group FKは`ON DELETE RESTRICT`です。保護された終了履歴が存在し、Review済みBackfillがない場合、Migration 0003は拒否します。本番適用は、文書化した履歴0件の事前確認、またはReview済み復号・Backfill・重複検査が完了するまで保留します。

`0004_group_management_retention.sql`は、Task #103の保存境界を実装します。`created_at`をNullableにし、既存の退役行からその値を除去します。Registryの構造制約を変更し、生存行は`group_id`と`created_at`を持ち、退役行は不透明な`close_intent_id`と`retain_until`だけを持つようにします。operation IDをKeyとし、正のIntent Versionと不透明なCanonical Receiptを持つ`group_management_deletion_receipt_record`も追加します。この制御Recordは、Group ID、Actor、終了詳細、他ContextのData、業務Ciphertextを持ちません。`PostgresGroupManagementRetentionAdapter`は、Registry行の退役、Group Management業務行のCascade削除、Receipt Recordの追加を1つのTransactionで行います。応答喪失後の再試行では再削除せず、同じoperation／VersionのRecordを読み取ります。別のPurge Transactionは`BEGIN`後に注入されたUTCの`txNow`を1回取得し、`retain_until <= txNow`の退役行だけを削除します。

`0003_close_intent_registry.down.sql`は、Registryが空の場合に限る開発用Rollbackです。`0004_group_management_retention.down.sql`は、退役Registryまたは削除Receiptが存在する場合もRollbackを拒否します。削除状態がCommitされた後は、両Migrationを保持してForward-fixします。一意性や復旧履歴を削除しません。

Key-stateのSingletonは、現行鍵VersionがNullの状態で始まります。承認済みKey Providerが初期化するまでCommand Writerは拒否する必要があります。この行は、Commandの`FOR SHARE`とRotationの`FOR UPDATE`が共有するLock対象です。Migrationは鍵を生成・保存しません。

## Dataの境界

Schemaが保存するのは、RandomなRecord識別子、CASとAccess PolicyのVersion、Envelope Metadata、Ciphertext、96-bit Nonce、128-bit Authentication Tag、技術Timestamp、用途別Digest、Request Fingerprintだけです。Participantの本人参照、Actor Subject、Owner参照、Invitation Payload、operation結果は暗号化Record内に保持します。鍵、Token平文、復号済みPayloadをColumnやFixtureへ保存しません。

v2 Locatorは、Canonical Actor Subjectとoperation IDから作る1つのDigest、その鍵Version、Command Fingerprint Digest、RandomなGroup ID、保護されたoperation結果のFKを保存します。Actorやoperation入力は保存しません。Group終了履歴Tableは他の不変履歴と同じ保護Envelope Columnを使い、Task #95が追記専用Writerを提供します。RegistryはActor、operation ID、終了詳細、暗号化Payloadを複製せず、退役後は技術的作成時刻とGroup IDも保持しません。期限切れ行もPurgeがCommitするまで再利用を阻止します。Commit後はDBによる一意性強制が終了し、UUIDv4の実用上の一意性に従います。

## 読取Adapterと保護Payload

Task #94の`PostgresGroupReadRepository`は、読取専用の`load(groupId)`と`findOperation(actorSubject, operationId)`を実装します。Task #96の公開`PostgresGroupRepository`は、この読取AdapterとTransaction境界を組み合わせます。Group ManagementのLocator Key Portから現行・旧Locator候補を導出し、GroupのData Keyを取得する前にv2 Locatorを検索します。一致した場合だけ、FKで結ばれた保護operation結果を読みます。候補や行がない場合、鍵読取・復号を行わず`Missing`を返します。不正Metadata、認証失敗、鍵喪失、不正Payload、DB失敗は、同じ汎用読取失敗になります。このAdapterは、別の候補ベースの`GroupOperationReplayPort`を実装しません。

保護されたGroupとoperation結果のPayloadは、AES-256-GCM Envelope内のVersion付きJSONです。読取Adapterは、行のRecord ID、Random Group ID、Record種別、Schema／鍵／Aggregate VersionからCanonical AADを再構築します。保護Payloadと行を照合し、PostgreSQL行をDomain型として公開せず、Domain Groupを復元します。Codec、Canonical AAD Encoder、Locator Key Portは注入されます。このTaskは本番Key Providerを導入せず、APIにもAdapterを接続しません。Task #95は状態保存、Task #96は公開Atomic CommitとLocator／結果保存を担当します。

Task #95のState Writerは呼出し側のPostgreSQL Transactionを受け取り、現行Aggregate VersionをLock・検証します。その上で、保護された現行Participant／Invitation行とActor Access Indexを原子的に置き換え、Membership・Invitation・Group終了履歴を追記します。現行行は最新Aggregate Versionの置換可能なProjectionであり、追記専用なのは履歴Tableだけです。Writerは呼出し側のTransactionを開始・Commit・Rollbackしません。Task #96の公開Repositoryは、Locator Key-state行を`FOR SHARE`で固定し、候補operationを確認します。状態保存前に新しいCloseIntent Registry Keyを予約し、保護状態とoperation結果を保存してから、現行Locator Digestだけを`ON CONFLICT DO NOTHING`で追加します。Locator競合時は敗者のTransactionをRollbackしてから勝者を解決します。終了履歴は専用AAD種別`group-close-history`を使い、Group終了のIntentとReceiptを暗号化し、Membership／Invitation履歴との混同を防ぎます。

## RollbackとForward-fix

`0001_group_management_storage.down.sql`は、空の開発・Test Schemaでのみ使用できます。Group行が存在すると失敗します。業務Dataの適用後は、破壊的なDownやDropを実行しません。新しい番号のExpand Migrationを追加し、互換性のあるReader／WriterをDeployした上で、旧構造が参照されなくなってからContract MigrationまたはForward-fixを行います。

MigrationはCredential、Connection Pool、Timeout、本番Deploy設定を選びません。#42のTask分割後、Repositoryの`load`／`findOperation`は#94、状態・履歴のCASは#95、Locator／結果CommitとKey-state Lockは#96、固定Access Policy Lockは#97の担当です。#103はGMのGroup削除Transaction、CloseIntent Registryの退役・Purge、同一Transaction内のCanonical GM削除後Receipt Record保存を担当します。Task #118はGM所有Receipt Portと不変Record契約を定義します。#119は型付きの検証済み削除Evidence入力契約を定義し、他の2 ContextのReceipt結果と全3 Contextの鍵破棄確認を1つのPrepared Intentへ束縛します。Coordinator、他Contextの削除・Verifier、Checkpoint／Witness、Backup／Restore、本番接続は後続Gateです。`pnpm --filter @kakei/api test:e2e`はPostgreSQL上でMigrationを検証し、CIも一時的なPostgreSQL 17 Serviceで同じCommandを実行します。本番Migrationは、運用者がv1行数の事前確認、Reader／Writerの互換性、Forward-fix経路を確認してから適用します。本番削除・Trafficは、ADR #55のReceipt・鍵破棄・Checkpoint／Witness・Backup／Restore・Runbook要件を満たすまで保留します。


## Version 10: 招待コードからのGM保存参加（#242）

[`0010_recipient_invitation_enlistment.sql`](0010_recipient_invitation_enlistment.sql)はAccepted招待コード設計R4とADR #55のGM所有Inventoryへ、次の最小Metadataだけを追加する。既存version1〜9のChecksum/Envelope/AAD/locatorは変更しない。Migration番号は認証と共通の`app_schema_migrations`全体で10を使用する。

| Table | 平文Inventoryと制約 | 保持/責務 |
| --- | --- | --- |
| `group_recipient_code_proof_key_state` | singleton id、nullable current世代、updated_at。初期currentはnull、鍵Material/Actor参照なし | GM所有。新規writerは共有Lock、rotationは同じ行の排他Lock。未設定の新規はfail closed |
| `group_recipient_invitation_audit_record` | server request UUID、UTC、固定CreateInvitationFromRecipientCode/allow/InvitationCreated、正のPolicy版、独立32-byte Actor/Group/Invitation仮名、32-byte request fingerprint、Audit鍵世代。request ID PKと世代/指紋Unique | Group FK/cascadeなし。90日保持、関連Audit鍵は90日とBackup35日を保持。原コード/proof/直接ID/Profileを保存しない |

新proof世代/値とcodeId/宛先bindingは既存Group Envelope内の新payloadVersion2だけに置く。平文のproof世代参照索引や認証Table FKを追加しない。GM Adapterは保持結果を検証してlive参照数を数え、0件だけでproof鍵を破棄しない。関連Backup35日closureと具体Providerの保持Evidenceが別途必要。

追加DDLは既存RunnerでTransaction適用・Checksum記録・再実行Skipを行う。適用後もcurrentを自動初期化せず、Provider/GM側の明示準備まで新規経路を開かない。[down](0010_recipient_invitation_enlistment.down.sql)は未初期化かつAuditと保持operationが空の開発・Test環境だけに限定し、Data/制御済み環境はforward-fixする。operationの新旧形式を復号せず保守的に全件確認し、Audit清掃済み/current=nullを未使用の証拠にしない。Downはproof key-state→結果→AuditのTable Lockを取り、確認とDROPを一つのStatementで行う。保存済みAuditやoperationを削除して切り戻し条件を満たさず、古いコード/破棄鍵を復活させない。

実PG検証では追加Migrationの再実行/初期null/形式制約/許可Columnと、GM保存・Audit故障の全rollbackを確認する。認証owner/コードWriterは合成であり、実消費/両Context業務atomicityは#243、清掃/Restoreと具体Provider運用・通常起動接続は既存Gateに残す。

## Version 12: Actor単位のGroup索引（#309）

[`0012_group_actor_membership_index.sql`](0012_group_actor_membership_index.sql)は[Actor単位のGroup索引ADR](../../../../docs/adr/group-actor-membership-index.md)（#306）に従い、自分のGroup一覧の候補列挙専用の`group_actor_membership_index`を追加する。Migration番号は認証と共通の`app_schema_migrations`全体で12を使用する。

| Table | 平文Inventoryと制約 | 保持/責務 |
| --- | --- | --- |
| `group_actor_membership_index` | Context単位の用途鍵`group-actor-membership-index/v1`による非空Actor digest、鍵版、Random Group ID、技術Timestamp。主キー`(actor_digest, digest_key_version, group_id)`、`group_id`副索引 | `group_aggregate_record`へFK `ON DELETE CASCADE`。Retention削除と同じTransactionで消える。唯一のState Writerが既存の`group_actor_access_index`と同じActor集合を同じTransactionで置き換える。認可の根拠にしない |

Actor subjectは暗号化Payload内にあり、既存Group行からSQLだけでは索引を作れない。0012は`group_aggregate_record`を`SHARE`ModeでLockし、1行でもあれば中断してSchemaを変えない。既存Dataのある環境のbackfillは別のOwner Decisionで扱う。[down](0012_group_actor_membership_index.down.sql)は索引が空の開発・Test環境だけで使い、表をLockして0件を確認してからDROPする。Data適用後はForward-fixする。

鍵の具体Providerとkey-stateは持たない。書込は現行鍵版だけで、旧鍵版の行は次の置き換えで消える。Rotation用の再構築処理、本番Provider、Restoreの再構築はProduction Gateに残す。実PG検証は`test/group-actor-membership-index.integration.spec.ts`（中断・適用・再実行・Down、全遷移後の両索引一致、鍵故障と後続故障の全rollback、鍵版の置き換え）と、Retention削除後0件（`test/group-management-retention.integration.spec.ts`）で行う。

## Version 13: 宛先索引（#334）

[`0013_group_invitation_recipient_index.sql`](0013_group_invitation_recipient_index.sql)は[招待の公開契約ADR](../../../../docs/adr/recipient-invitation-public-contract.md)（#246）§5に従い、本人Pending一覧の候補列挙と受諾の事前認可だけに使う`group_invitation_recipient_index`を追加する。Migration番号は認証と共通の`app_schema_migrations`全体で13を使用する。

| Table | 平文Inventoryと制約 | 保持/責務 |
| --- | --- | --- |
| `group_invitation_recipient_index` | Context単位の用途鍵`group-invitation-recipient-index/v1`による非空の宛先Actor digest、鍵版、Random Group ID、技術Timestamp。主キー`(actor_digest, digest_key_version, group_id)`、`group_id`副索引。invitationId、状態、期限、業務時刻は保存しない | `group_aggregate_record`へFK `ON DELETE CASCADE`。Retention削除と同じTransactionで消え、ADR #55 §7の0件確認の対象になる。唯一のState Writerが、GroupがActiveでPendingの宛先のうちActive Participantでない者を、同じTransactionで置き換える。期限では絞らない。認可の根拠にしない |

宛先のActor subjectは暗号化Payload内にあり、既存Group行からSQLだけでは索引を作れない。0013は0012と同じく`group_aggregate_record`を`SHARE`ModeでLockし、1行でもあれば中断してSchemaを変えない。既存Dataのある環境のbackfillは別のOwner Decisionで扱う。[down](0013_group_invitation_recipient_index.down.sql)は索引が空の開発・Test環境だけで使い、表をLockして0件を確認してからDROPする。Data適用後はForward-fixする。

鍵の具体Providerとkey-stateは持たない。書込は現行鍵版だけで、旧鍵版の行は次の置き換えで消える。#338で開発用Composition（`dev/`）がこのMigrationを適用し、使い捨ての宛先索引の鍵をWriterへ配る（[招待の開発Composition ADR](../../../../docs/adr/development-composition-recipient-invitation.md)）。鍵を配らないCompositionでは、Writerは宛先索引の表に触れず、宛先がいる保存を拒否する。Groupのある既存DBでは中断するので、開発DBは適用前に明示resetする。Rotation用の再構築処理、本番Provider、Restoreの再構築はProduction Gateに残す。実PG検証は`test/group-invitation-recipient-index.integration.spec.ts`（中断・適用・再実行・Down、全遷移後の集合、鍵版の置き換え、鍵故障と後続故障の全rollback、鍵未注入時、cascade）と、Retention削除後0件（`test/group-management-retention.integration.spec.ts`）で行う。
