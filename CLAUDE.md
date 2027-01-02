# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

開発ルール・Gate・Routing・完了条件は`AGENTS.md`を唯一の正本とする（`apps/web/CLAUDE.md`と同じ方式）。ここへルールを複製しない。

@AGENTS.md

## Commands

Node 24+（`mise.toml`）、pnpm 10.15.1、Turborepo。DBはDocker Compose。

```bash
cp .env.example .env && pnpm install && pnpm db:up   # 初期構築（db:down / db:ps / db:logs）
pnpm dev            # Web(:3000)とAPI(:3001)を並列起動
pnpm check          # CI相当の全検証（skill-governance, github-item, api-docs, codegen:check, lint, typecheck, test, build）
pnpm lint | typecheck | test | build | test:e2e
pnpm codegen        # apps/api/schema.graphql からAPI Resolver型とWeb Operation型を生成（codegen:checkで差分検査）
pnpm api-docs:check # docs/api/openapi.yaml の検証
```

単一Testの実行（Vitest／Playwright）:

```bash
pnpm --filter @kakei/api exec vitest run src/path/to/file.spec.ts
pnpm --filter @kakei/web exec vitest run path/to/file.spec.ts
pnpm --filter @kakei/web exec playwright test e2e/xxx.spec.ts
```

- API: `test`は`vitest run src dev`、`test:e2e`は`test/`配下。型検査は`tsc6`。
- 認証付きAPI起動は`@kakei/api`の`dev:auth`（明示環境変数が必要、`.env`は自動読込しない。`docs/operations/authentication-local-development.md`）。Webは`test:auth:e2e`。

## Architecture

pnpmモノレポ（`apps/web`=Next.js 16／React 19、`apps/api`=Hono＋GraphQL Yoga）。`apps/worker`は存在しない。

APIは3つのBounded Context（`group-management`、`expense-recording`、`settlement`）と`shared`、Transport共通の`presentation/`で構成する。

- 4層必須: `Presentation -> Application -> Domain <- Infrastructure`。DomainはHono／GraphQL／pg／Cloud SDKをImportしない。未利用Layerの空Directoryは作らない。
- 現状: Group Managementはdomain／application／infrastructure(postgres)／presentation(graphql)。Expense RecordingはDomain（精算前の訂正・取消の#425を含む。保存は暗号境界（#428）、複数の操作を記録するMigration・再送照合用Digest（#429）、保存Adapter（#430）まで。精算の状態と履歴（#453）は、保存形式とMigration（#455）まで）と、手入力支出の登録のApplication（#384）、保存Schemaと再送照合用Digest（#398）、支出の暗号化と復号（#399）、登録の保存Adapter（#385）、一覧のApplicationと読取Adapter（#386）、1件の詳細のApplicationと読取Adapter（#431）、精算前の訂正・取消のApplication（#427）と保存Adapter（#430）、登録と一覧（#388）、訂正・取消・詳細（#432）のGraphQL Presentation、SettlementはDomainと、精算の申請のApplication（#458）だけ。Context固有のGraphQL PresentationはGroup Managementの`createGroup`・`myGroups`（#312）、コード入力・本人Pending一覧・受諾（#337）、Group概要・招待取消（#360）と、Expense Recordingの`registerExpense`・`groupExpenses`（#388）・`correctExpense`・`cancelExpense`・`groupExpense`（#432）だけ。Use Caseは`createApp`の`groupManagement`と`expenseRecording`へ注入する。作成・一覧（#314）と招待の組・招待コード3操作（#338）、概要・取消の組（#361）、支出の登録・一覧（#389）と訂正・取消・詳細（#433）を注入するのは開発Composition（`dev/`）だけで、通常mainは未注入（層ごとの状況表は`docs/engineering/backend.md`）。
- `src/shared/*`は技術契約・Port・暗号／認証Adapter。`pg`本体を参照できるのは`shared/infrastructure/authentication/postgres/`だけ。Context横断Importや、複数Contextで使うだけを理由にした独立Package化は不可。
- 依存方向は`apps/api/src/architecture-dependencies.spec.ts`が機械検査する。Import追加後はこのTestを確認する。
- GraphQL業務契約の正本は`apps/api/schema.graphql`、HTTP transportは`docs/api/openapi.yaml`。
- 業務Ruleは`docs/product/current-model.md`、未決事項は`docs/product/design-gates.md`、認証・暗号は`docs/security/`。
