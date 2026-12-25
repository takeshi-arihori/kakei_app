# 家計アプリ API

Honoを薄いHTTP Adapter、GraphQL YogaをGraphQL実行基盤として使うTypeScript APIです。DomainとApplicationはFramework非依存に保ちます。

## コマンド

```bash
pnpm -C apps/api dev
pnpm -C apps/api lint
pnpm -C apps/api typecheck
pnpm -C apps/api test
pnpm -C apps/api test:e2e
pnpm -C apps/api build
```

## 起動設定と終了

通常main（`pnpm -C apps/api dev`、Build後の`pnpm -C apps/api start`）は、次の環境変数だけを起動設定として読みます。`.env`は自動で読み込みません。

| 環境変数 | 未指定時 | 受け付ける値 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | IPv4またはIPv6アドレス。`localhost`等のHost名は受け付けない |
| `PORT` | `3001` | 1〜65535の10進整数 |

- 既定では、同じ機械の中からだけ接続できます。コンテナ等で外から接続させる場合だけ、`HOST=0.0.0.0`のように明示します。本番の配置、TLS、Peerの識別はこの設定では決まらず、[認証HTTP境界ADR](../../docs/adr/authentication-http-and-development-boundary.md)のDeployment Gateに従います。
- 不正な値（空文字を含む）では待受を始めず、`API_START_FAILED`と対象の変数名を出して終了Code 1で終わります。入力値は出しません。
- SIGINT／SIGTERMを受けると新規接続を止め、処理中のRequestを最大8秒待ちます。すべて終われば終了Code 0、期限を過ぎたら残る接続を強制的に閉じ、`API_SHUTDOWN_TIMEOUT`を出して終了Code 1で終わります。同じSignalをもう一度送ると、待たずに終わります。

専用開発入口（`dev:auth`）の設定は別で、[専用開発Runbook](../../docs/operations/authentication-local-development.md)に従います。

## Endpoint

- `GET /health`: Liveness
- `POST /graphql`: GraphQL Yoga
- `POST /auth/google/attempt`: 試行開始201。nonce/CSRFとAttempt Cookie
- `POST /auth/google/login`: Session発行204。Session設定とAttempt削除
- `GET /auth/session`: idle非延長のSession照会200、本人性なし401
- `POST /auth/logout`: 現在Sessionだけ失効204

GraphQL契約の正本はRepositoryの[`apps/api/schema.graphql`](schema.graphql)です。Repository rootで`pnpm codegen`を実行し、Resolver型とWeb Operation型を更新します。

`apps/api/src/app.ts`は`/graphql`の全Methodを共通GraphQL入口へ渡し、`POST`＋`application/json`以外は実行前に拒否します（`GET`／`OPTIONS`等は405）。上限と拒否形は[入口制限ADR](../../docs/adr/graphql-entry-hardening.md)を参照します。全`POST`は`X-Kakei-Request: 1`を要求し（欠落は403）、Originは存在すれば設定Originと完全一致、Mutationは一致Originと`X-CSRF-Token`を要求します。公開Errorは`errors[].extensions.code`の9種類（招待操作の予算超過`RATE_LIMITED`を含む）と`requestId`だけで、全Responseを`Cache-Control: no-store`にします（[業務GraphQLの認証境界ADR](../../docs/adr/business-graphql-authentication-boundary.md)）。

HTTP transportのOpenAPI設計書とローカルSwagger UIの利用方法は[`docs/api/README.md`](../../docs/api/README.md)を参照してください。OpenAPIはGraphQL Type／Fieldを再定義しません。

## テスト専用DB例

`test/test-database.integration.spec.ts`は`kakei_test`にTEMP TABLEを作成します。`ON COMMIT DROP`によりテスト中だけ存在し、永続SchemaやMigrationを変更しません。

## Domain設計Gate

現行Scopeは共有Groupの割り勘です。3 Bounded ContextとState modelはADR #24、Group Managementの最初のData Owner、Group Aggregate、Repository Port、内部Command認可はADR #35／#36で条件付き採用しています。Invitation lifecycle、受諾原子性、新Participantによる再参加はADR #52で採用し、Domain／Application内部契約とfake Repository検証をTask #57で実装しています。Group ManagementのPostgreSQL保存境界とRetention削除順序はADR #55／#73／#85／#102／#115に従います。他ContextのAggregate、本番本人性・配送・公開Error、Retention Coordinator、Context別削除、Checkpoint／Witness、Backup／Restore、Runbook、本番wiringは各Gateが完了するまで追加・接続しません。詳細はRepository rootの[ドメイン設計ルール](../../docs/engineering/domain-design.md)を参照してください。

## 将来のGo分離

現時点はTypeScript Modular Monolithを維持します。高並行I/OまたはCPU並列処理について計測済みのボトルネックが生じた場合だけ、対象WorkerをGoへ分離するADRを作成します。

## 保存レコードの保護基盤

[共有Infrastructureの保護基盤](src/shared/infrastructure/protected-record/README.md)をGroup ManagementのPostgreSQL Adapterで使用します。用途別Digestの型・Portは`src/shared/application/purpose-separated-digest.ts`に置き、Applicationから暗号Infrastructureへの依存を避けます。暗号基盤はAPI内で管理し、独立Packageにはしません。具体鍵Providerと本番接続は既存のGateに従います。

## 認証HTTPの起動境界

Knowledge State: Confirmed。[HTTP契約](../../docs/security/authentication-http-boundary.md)と[Accepted ADR](../../docs/adr/authentication-http-and-development-boundary.md)が4操作の詳細を定める。通常mainの認証能力は未接続で503。使い捨てlocalhost入口だけが実Google SDK/実pg Store/実CSPRNG/共有Rateを接続し、Production有効化とは区別する。[専用開発Runbook](../../docs/operations/authentication-local-development.md)に従い、再起動後の非空専用DBは明示resetを要する。

全操作にX-Kakei-Request: 1、POSTに固定Origin完全一致、Cookie/CSRF/厳格JSON/stream18KiB/5秒制限、no-store/nosniffを適用する。Loginのcanonical CSRF不一致と期限切れ/消費済み/不在AttemptはOwner追補で一律409。CSRF Header欠落/形式不正は403、Logout有効SessionのCSRF不一致も403。共有Rateは429/Retry-After、能力障害や結果不明は503でCookieを変更しない。再開始409のAttemptだけ削除する挙動は有効Session競合409と区別する。Errorはcode/requestIdだけ、Actor/Google識別子/診断を返さない。

既存Client契約への削除/変更はなく、認証経路を追加する。Production契約のCookie名/属性はOpenAPIとHTTP契約に示すが、本番Provider/Ingress/Backup/退会のGateを満たすまで有効化しない。Forward-fixで修正し、HTTPを止める場合は開発入口を閉じる。使用済み共有予算をDownで消さない。GraphQL SDL/生成型は変更しない。


## 招待コードの内部共通commit（#243）

[`createRecipientInvitationRuntime`](src/recipient-invitation-runtime.ts)は、同じregistryへ実Session lease、実コード消費、GM Application/参加保存Adapter、両用途Auditを一度だけ組む内部Factoryである。Provider/Clock/ID/timeout能力を注入し、create/issue/revoke/inspectだけを返す。接続/registry/証跡issuerは返さない。通常main・`app.ts`へは未接続で、#338で使い捨て開発Composition（`dev/`）だけがこのFactoryを組み、`/graphql`の招待コード3操作とコード入力へ接続する（[招待の開発Composition ADR](../../docs/adr/development-composition-recipient-invitation.md)）。同じ開発Compositionは、このFactoryを通さず業務Poolで、本人Pending一覧・受諾（#338）とGroup概要・招待取消（#361）も接続する。コードの清掃/Restore・本番Capabilityは別Gateとし、開発へも接続しない。

必要Schemaは既存1〜10と[認証Migration11](migrations/authentication/README.md#version-11-コード消費監査243)。実PG17の[`recipient-invitation-atomicity.integration.spec.ts`](test/recipient-invitation-atomicity.integration.spec.ts)で、実Session/実消費/GM/両Auditの一回保存、競合、全rollback、結果不明からの照合を検証する。合成鍵Providerを使うため、鍵耐久性/破棄/物理Backupの保証にはならない。
