# 家計アプリ

1〜4人のGroupで共有支出を記録し、負担割合、精算候補、支払報告・受取確認、Archiveを追跡するアプリです。個人だけの収入・支出管理は対象外です。pnpm WorkspaceとTurborepoで管理するモノレポです。

## 現行仕様

- [GitHubの正本入口](docs/governance/README.md)から、現行文書の固定Commitと作業Boardを確認します。Notionは使用しません。
- [現行Product Scope・業務モデル](docs/product/current-model.md)が確定済みの業務Ruleを管理します。
- [未確定・未移行Gate](docs/product/design-gates.md)でAccepted範囲と未決事項を確認します。3 Bounded ContextとGroup Managementの最初のAggregate／Data Owner／Port／内部認可は関連ADRに従い、他Context、Persistence、本番認証等の未決事項を採用済みとして実装しません。

## 構成

```text
apps/
  web/       Next.js
  api/       Hono＋GraphQL Yoga API
infra/
  docker/    ローカル開発用のContainer設定
docs/
  api/       HTTP transport設計書とSwagger UI入力
```

`apps/worker`は現時点では存在しません。空のScaffoldは先行作成せず、対応Taskへ着手するときに責務、所有者、Runtime、最初の利用者を決めて追加します。`pnpm-workspace.yaml`は実在するApplicationを管理します。

保存レコードの暗号基盤は[API内の共有Infrastructure](apps/api/src/shared/infrastructure/protected-record/README.md)へ配置しています。現在の利用者はAPIだけです。`packages`は、複数Applicationで共有する必要性がAcceptedされた場合に追加します。

## 必要な環境

- Node.js 24以上
- pnpm 10.15.1
- Docker DesktopまたはDocker Engine＋Compose

## 初期構築

```bash
cp .env.example .env
pnpm install
pnpm db:up
```

PostgreSQLの起動状態を確認します。

```bash
pnpm db:ps
```

## Googleログインの設定例

GoogleのClient IDを設定するための準備用テンプレートをApplicationごとに置いています。ルートの`.env.example`／`.env`はDB・Docker用です。

```bash
cp -n apps/web/.env.example apps/web/.env.local
cp -n apps/api/.env.example apps/api/.env
```

`cp -n`は既存ファイルを上書きしません。既にファイルがある場合は必要なKEYだけ追記します。Webの`NEXT_PUBLIC_GOOGLE_CLIENT_ID`とAPIの`GOOGLE_CLIENT_ID`へ同じ開発用Client IDを設定する想定です。実値を`.env.example`へ書き込まず、Git管理外のコピー先へ記載します。Client IDは公開識別子ですが、Client SecretやAPI Keyは今回のIDトークン検証方式では使用せず、テンプレートに含めません。

Webの開発`/login`は公開IDを読み、Google buttonから同一Origin認証APIへ接続します。APIは明示環境変数を受け取る専用`dev:auth`を使い、通常main/Productionでは認証を有効にしません。APIの`.env`自動読込は行わず、専用DB/実SDK/使い捨て鍵の起動手順は[開発Runbook](docs/operations/authentication-local-development.md)、画面/検証は[認証UI契約](docs/security/google-authentication-ui.md)に従います。[Google検証境界と後続Gate](docs/security/google-id-token-verification.md)を参照してください。

## 開発コマンド

```bash
pnpm dev
pnpm lint
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm build
```

`pnpm dev`はWebとAPIを並列起動します。

- Web: <http://localhost:3000>
- API: <http://localhost:3001>

APIのLivenessは`GET /health`、GraphQL endpointは`POST /graphql`です。`pnpm codegen`でRepository管理のSDLからAPI Resolver型とWeb Operation型を生成します。

## API設計書

HTTP transport設計書は[`docs/api/openapi.yaml`](docs/api/openapi.yaml)、GraphQL業務契約の正本は[`apps/api/schema.graphql`](apps/api/schema.graphql)です。Swagger UIはローカル閲覧専用で、Request送信と外部Validator通信を無効化しています。

```bash
docker compose up -d swagger-ui
```

<http://localhost:8081>で確認できます。Portは`.env`の`SWAGGER_UI_PORT`で変更できます。停止は`docker compose stop swagger-ui`です。更新手順と契約境界は[API設計書の入口](docs/api/README.md)を参照してください。

## 開発ガイド

- 実装ルールと文書の入口: [開発ガイド](docs/engineering/README.md)
- Project／Epic／Task／仕様／設計／ADRの正本はGitHubです。正本の所在は[正本入口](docs/governance/README.md)、ADRの要否は[ADR必須条件](docs/engineering/delivery-workflow.md#adr必須条件)、手順は[Delivery WorkflowのADR節](docs/engineering/delivery-workflow.md#adr)にあります。
- 実装対象はDependenciesが解消済みのGitHub Taskから選び、着手時にReady判定を行い、PR前に関連文書を更新します。
- `prepare-github-work`でEpicの目的、Task名、依存関係を決め、`implement-github-task`でTaskの詳細記入とReady判定を行ってTDD実装します。

### 独立Evaluator

- 設計判断を含むPlanningでは、Issueを保存する前に`work-planning-evaluator`で評価します。起動条件は[Engineering LoopのD3](docs/engineering/engineering-loop.md)に従います。
- 実装後は最新Diff、Issue、検証結果、Self Reviewを独立Reviewerへ渡します。全員が`pass`でFindingと不足Evidenceがない場合だけDraft PRへ進みます。
- `fail`は修正後に修正差分を再評価し、`blocked`は阻害要因を解消するまで依存作業を止めます。
- [独立Reviewの契約](docs/engineering/implementation-review.md)

## TypeScript

- `tsc`: TypeScript 7 native compiler
- `tsc6`／`typescript` module: Framework・ESLint互換用のTypeScript 6

TypeScript 7.0にprogrammatic APIがない間は、公式推奨どおり両方を併用します。

## PostgreSQL

- 開発DB: `kakei`
- テスト用DB: `kakei_test`
- ポート: `5432`

値は`.env`で上書きできます。Volumeを削除しない限りデータは保持されます。

現在のDB疎通テストは`kakei_test`内の`test_task_92_api_probe` TEMP TABLEだけを使い、Commit時に自動削除します。永続Migrationは作成しません。
