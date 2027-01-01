# テストとTDD

## TDDサイクル

新しい振る舞いはRed → Green → Refactorで進める。

1. RequirementとDone Criteriaを観測可能な振る舞いへ分解する。
2. 正常、境界、権限、失敗、競合、再試行から最小の次のCaseを選ぶ。
3. そのCaseを表すTestを追加し、意図した理由で失敗することを確認する（Red）。
4. Testを通す最小のProduction Codeを実装する（Green）。
5. TestをGreenに保ちながら重複、命名、責務、依存方向を改善する（Refactor）。
6. 次のCaseへ進み、Done Criteriaを満たすまで繰り返す。

Bug Fixでは、再現Testを先に追加する。既存Testが誤った仕様を固定している場合は、GitHub仕様を確認し、Testと実装を同じ変更で直す。

機械的なConfig、生成物、文言だけの変更で先行Testが価値を持たない場合は省略できる。その理由と代替検証をPRへ記載する。

## Testの責務

### ドメイン単体テスト

- DB、Hono、GraphQL、Prismaを使わず、業務Ruleを高速・決定的に検証する。
- Money、10%単位のSplit Allocation、最大剰余方式とTie-break、Group人数／Owner、Participant Balance、SettlementのLifecycleを対象にする。
- Snapshot Revisionの不変性、必要承認者の固定、Awaiting Approval／Rejectedからの理由付きWithdraw、Rejected後の訂正・再申請権限、Payment Attemptの差し戻し・再試行、Archive成立条件を検証する。
- 時刻、ID、乱数を外から渡し、Testを実時間や実行順に依存させない。

### Event Sourcingを採用する場合

Event Sourcingの適用対象は未確定である。Accepted ADRで対象が決まるまで、旧Transaction／Settlement Aggregateを前提とするTestを新規追加しない。

```text
Given: 過去Event列
実行: Command
期待: 新しく発生するEvent列 または Domain Error
```

- 最終StateだけでなくEvent Type、Version、非機密Payloadを確認する。
- Event全再生とSnapshot＋残Event再生が同じStateになることを確認する。
- expectedVersion競合、同一Command再送、旧Schema Upcast、破損Event／Snapshotを検証する。

### プロパティベース／パラメータ化テスト

- 任意の妥当なJPY金額・1〜4人・10%単位の割合で、負担額合計がGroup Expense額と一致する。
- 端数割当が最大剰余、実支払者、Group参加順の優先Ruleに従う。
- Participant BalanceのGroup合計が0円になる。
- 最少送金回数の候補が複数ある場合も、参加順のTie-breakで同じPayment Instructionを返す。
- Event Sourcingを採用した範囲だけ、Event Replayの結果が技術的Snapshotの有無に依存しないことを確認する。

### 結合テスト

- 採用済みのMigration、Repository、永続化Adapterを実PostgreSQLまたは合意した分離環境で検証する。
- Accepted ADRで採用した場合だけ、Event append、Projection、OutboxのAtomicityとRebuildを検証する。
- Idempotency、Version競合、同時承認、Withdrawと承認の競合、訂正と再申請の競合、Batch再実行、Retryを確認する。
- 未採用のPrisma、Firestore、KMS、Workerを前提にTest基盤を作らない。

### GraphQL API

- 認証、CSRF、CORS、Group Owner／Participant認可、Group IDOR
- Input Validation、Error Code、Field Error、Correlation ID
- Cursor Pagination、Filter、Sort、Depth／Complexity／件数制限
- DataLoaderによるN+1防止
- Schema差分と破壊的変更

### フロントエンド／E2E

- Component Testは表示、入力、Keyboard、Accessibilityを検証する。
- Storybookは状態とInteractionを独立して確認する。
- PlaywrightはGroup作成・招待、Group Expense登録、Settlement申請・承認、支払報告・受取確認、Archive参照など主要経路へ限定する。
- E2EだけでDomain Ruleの全分岐を検証しない。

### 運用テスト

- Group終了後のRetention Batch、部分失敗、冪等再実行
- Receipt画像のRetentionと、削除後も保持する確定済みItem情報
- Backup／Restoreと、採用済みProjectionがある場合のRebuild
- Migration Job、RollbackまたはForward-fix

## テスト品質

- 実装詳細より、業務Rule、契約、障害境界を検証する。
- 1 Testの失敗理由を明確にし、無関係な多数のAssertionを詰め込まない。
- Test名はGiven／When／Thenまたは期待する業務結果を表す。
- 実在する個人情報・金融情報をTest Dataへ使わない。
- Flaky TestをRetryで隠さない。隔離する場合はOwner、理由、解消期限を記録する。
- Mockは境界を置き換えるために使い、Mock呼出し回数だけでDomainの正しさを証明しない。

## 網羅率

- Global line／branchは初期目標80%。
- Money、Split Allocation、Participant Balance／Payment Instruction導出、Settlement Approval／Payment Attempt、認可PolicyはCritical Branch 100%を目標とする。
- Coverage数値をDone Criteriaの代替にしない。
- 生成Code、単純DTO、Migrationへ無意味なUnit Testを追加しない。

## 検証Command

実行Code、依存関係、Build／CI設定に影響する変更では、変更したPackageのScriptを先に実行し、最後にRootから存在するCheckを実行する。

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

文書・Skillだけの変更で実行CodeやBuildへ影響しない場合は、リンク、構造、指示・参照先の整合性を検証し、アプリのlint／typecheck／test／buildは省略できる。Skillを変更した場合はfrontmatter検証を行い、振る舞いを大きく変えた場合は代表的な依頼で適用範囲と判断境界も確認する。

検証に合格した後は、新たな変更・失敗・未解決の懸念がない限り同じ検証を繰り返さない。

必要に応じて`pnpm test:e2e`、Integration、Schema差分、Migration検証を追加する。実行しないCheckは理由と残リスクをPRへ記載する。

## Web入口のブラウザ検証

Webの `test:e2e` はPlaywrightを使用し、`*.e2e.ts` を対象にする。Vitestの `*.spec.ts` とは分離する。Production Buildを先に用意し、設定が専用の127.0.0.1:3180 Serverを起動・終了する。既存Serverは再利用しない。

```bash
pnpm install --frozen-lockfile
pnpm --filter @kakei/web exec playwright install --no-remove chromium
pnpm --filter @kakei/web build
pnpm --filter @kakei/web test:e2e
```

CIは `pnpm check` のBuild後、Chromiumを `playwright install --with-deps chromium` で準備して同じE2Eを実行する。Retriesは0。結果・Trace・Screenshotは `apps/web/test-results/` に生成し、Gitへ含めない。Screenshotは架空データのない入口のReflow確認用とする。

入口の検証は目的・日本語・Keyboard Focus・320px／Desktop・200%のCSS zoom／文字拡大・Contrast・Reduced Motion・不明Routeからの復帰を対象にする。Chromiumの検証結果から全BrowserやWCAG全適合を主張しない。NativeブラウザZoom、Screen Reader実機、Firefox／WebKitは別Evidenceが必要。機能接続後の主要業務journeyは各Sliceで追加する。

業務journeyはTest所有のAPI fixture（実SDK署名検証・実PostgreSQL 17・使い捨て鍵）が必要なため、`pnpm --filter @kakei/web test:auth:e2e`（localhost:3000のdev Server）で検証する。Group作成・一覧（#315）、招待コードの発行・表示・コピー・取消（#339）、Group概要とOwnerの招待取消（#362）、Ownerのコード入力（#340）、本人の受諾と、発行から参加までを2人の利用者でつなぐ招待の流れ（#341）、支出の一覧（#390）、支出の登録（#391）、支出の詳細と変更の履歴（#434）、支出の取消（#435）、支出の訂正と、登録から取消までの通し（#436）がこれに当たる。Production Buildの`test:e2e`では、業務Routeが開発APIへ接続しないことを確認する。Web Unit TestのVitestは、`server-only`をNext.jsのServer側と同じ空Moduleへ解決する（`apps/web/vitest.config.mts`）。

開発依存 `@playwright/test` は1.63.0に固定する。公式の[導入手順](https://playwright.dev/docs/intro)、[Release Notes](https://playwright.dev/docs/release-notes)、[Apache-2.0 License](https://github.com/microsoft/playwright/blob/main/LICENSE)、[Security Advisories](https://github.com/microsoft/playwright/security/advisories)を2026-10-01に確認。公開Advisory一覧に掲載なし。Production依存への追加は行わず、LockfileのNext optional peer解決とPlaywright自身だけを更新する。

開発依存 `axe-core` は4.12.1に固定する（#339）。業務journeyのE2Eで`page.addScriptTag`により注入し、WCAG 2.x A／AAの自動検査に使う。`apps/web`の`app`・`src`からはImportせず、Production Bundleに入らない。Lockfileは`eslint-plugin-jsx-a11y`経由で解決済みの同じ版を参照するだけで、ほかの解決を変えない。公式の[README](https://github.com/dequelabs/axe-core#readme)、[Release Notes（v4.12.1は型定義の修正だけ）](https://github.com/dequelabs/axe-core/releases/tag/v4.12.1)、[MPL-2.0 License](https://github.com/dequelabs/axe-core/blob/develop/LICENSE)、[Security Advisories](https://github.com/dequelabs/axe-core/security/advisories)とGitHub Advisory Databaseを2026-12-18に確認。公開Advisoryの掲載なし。install系のscriptはない。axeの結果は自動検査で見つかる違反だけで、WCAG適合の証明にはならない。

開発依存 `prettier`・`eslint-plugin-prettier`・`eslint-config-prettier` は、APIと同じ版範囲でWebにも追加した（#296）。Lockfileは、APIで解決済みの同じ版を参照するだけで、新しいPackageを増やさない。Sourceの整形とlintだけに使い、Production Bundleに入らない。install系のscriptはない。その後、3つともAPIとWebの範囲をそろえて更新した（#374、#412）。2026-12-27に次を確認した。

| Package（解決済みの版） | 公式文書 | Release Notes | License |
| --- | --- | --- | --- |
| `prettier` 3.10.3 | [Docs](https://prettier.io/docs/) | [3.10.0〜3.10.3](https://github.com/prettier/prettier/blob/3.10.3/CHANGELOG.md)（新しい構文への対応と整形の不具合修正。APIとWebの整形結果は変わらない） | [MIT](https://github.com/prettier/prettier/blob/main/LICENSE) |
| `eslint-plugin-prettier` 5.5.7 | [README](https://github.com/prettier/eslint-plugin-prettier#readme)（Flat configでは`recommended`を他の設定の後に置く） | [v5.5.7](https://github.com/prettier/eslint-plugin-prettier/releases/tag/v5.5.7)（報告位置の修正と、`prettier`がない場合に止まらずErrorにする修正） | [MIT](https://github.com/prettier/eslint-plugin-prettier/blob/main/LICENSE.md) |
| `eslint-config-prettier` 10.2.0 | [README](https://github.com/prettier/eslint-config-prettier#readme) | [v10.2.0](https://github.com/prettier/eslint-config-prettier/releases/tag/v10.2.0)（使っていないPluginのRuleを無効にする追加が中心） | [MIT](https://github.com/prettier/eslint-config-prettier/blob/main/LICENSE) |

Security Advisoryは、GitHub Advisory Databaseと各RepositoryのSecurity Advisoriesで確認した。

- [GHSA-f29h-pxvx-f335](https://github.com/advisories/GHSA-f29h-pxvx-f335)（High、悪意あるCodeの混入）: `eslint-config-prettier` 10.1.6〜10.1.7等が対象。解決済みの版と、推移的依存の`synckit`・`@pkgr/core`・`napi-postinstall`の版は該当しない。範囲指定は対象版を含みうるので、更新時はLockfileの版を確認する。
- [GHSA-4cm8-f57v-mqm6](https://github.com/prettier/prettier/security/advisories/GHSA-4cm8-f57v-mqm6)（Medium、Markdownの表の整形でCPUを過剰に使う）: `prettier` 3.9.0〜3.9.9が対象で、3.9.10で修正された。解決済みの版は該当せず、範囲の下限も3.10.3なので対象版へ戻らない。

## 完了条件

- RequirementとDone Criteriaの各項目がTestまたは明示的な検証へTraceできる。
- 新しいDomain RuleにUnit Testがある。
- 正常、境界、権限、失敗、競合、再試行を必要範囲で検証している。
- GraphQL、Event、Migrationの契約差分がレビューされている。
- LogやErrorに禁止Dataが含まれない。
- 関連するIssue、Repository文書、図、ADR、Runbookが更新されている。

## 参照元

- [テスト設計](../product/current-model.md)
- [ドメイン設計](../product/current-model.md)
- [セキュリティ設計](../product/design-gates.md)
- [未確定事項・Documentation Conflict](../product/design-gates.md)

## 独立Review Gate

契約と停止条件は[独立Review](implementation-review.md)に従う。`pnpm check`のpassでRoleの起動や実効read-onlyを証明したとは扱わない。
