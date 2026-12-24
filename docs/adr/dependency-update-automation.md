# 依存PackageとGitHub Actionsの更新の自動化

- Status: Accepted
- Owner: Project Owner（takeshi-arihori）
- 承認日: 2026-12-25
- Decision Check: 方針変更あり（開発ProcessとDelivery Gateの変更）
- 承認記録: [Issue #300](https://github.com/takeshi-arihori/kakei_app/issues/300#issuecomment-8049071896)（Owner会話承認「論点1〜6を推奨案で採用」）
- 関係: [Delivery Workflow](../engineering/delivery-workflow.md)の「1 PR＝1 Task」と、[独立Review](../engineering/implementation-review.md)のRole・入力・記録先に、Bot PRの例外を加える。既存のADRは変えない。実装は[#300](https://github.com/takeshi-arihori/kakei_app/issues/300)

## Context

依存を更新する仕組みがなく、古い版に留まっていた。CIのActionsはCommit SHAで固定しているので、自動では上がらない。2026-12-24の時点で、Actionsは3つともmajorが1〜2つ遅れ、`pnpm audit`は既知の脆弱性を106件（Production依存は64件）報告した。

更新Botを入れると、BotのPRは次の現行Ruleを満たせない。Task Issueの必須Link、PR Template、Branch名、PR作成前の独立Review。必須Check 2つは、Secretを使わず読取り権限だけで動くので、そのまま使える。

## Decision

### 1. 採用手段

GitHubのDependabotを使う。GitHubの機能なので、外部Serviceの追加に当たらず、第三者への書込権限も長期Secretも要らない。

### 2. 対象

GitHub Actions（majorを含む）と、npmのminor・patchとする。手動で更新するものは[依存更新のBot PR](../engineering/delivery-workflow.md#依存更新のbot-pr)に列挙する。

### 3. 頻度とまとめ方

Actionsは毎週、全部で1 PR。SHAで固定したActionsには[Dependabot alertsが作られない](https://docs.github.com/en/actions/reference/security/secure-use)ので、脆弱性の修正も定期更新でしか届かないためである。npmは毎月、`next`・`react`系と残りの2 PR。

### 4. 待機期間

version updatesは、公開から7日たった版だけを対象にする。security updatesは待たない。

### 5. Security更新

Dependabot alertsとsecurity updatesを有効にする。Repository設定の変更はOwnerが行う。npmのminor・patchは1 PRにまとめる。

### 6. Bot PRの扱い

版の参照だけを変えるBot PRに限り、Task Issue、PR Template、Branch名、PR作成前の独立Reviewを免除する。代わりに、利用者がMergeを依頼した時点で、親Agentの確認と`security-reviewer`のReviewを行う。`code-reviewer`と`test-reviewer`は起動しない。Repositoryで書いたCodeの変更がなく、回帰は必須Checkで見るためである。

条件を外れるPRは更新の通知として扱い、通常のTaskで更新する。条件と手順の正本はDelivery Workflowの同じ小節とする。

Mergeは利用者の明示依頼だけとし、自動Mergeは使わない。

## Alternativesと理由

| 論点 | 不採用案 | 理由 |
| --- | --- | --- |
| 1 | Renovate（Mend社のGitHub App） | Nodeなども更新できるが、第三者にCodeとWorkflowの書込権限を渡す |
| 1 | Renovate（Actionsで自己運用） | 書込権限のある長期Secretと、Renovate自体の更新が要る |
| 2 | npmのmajorも対象にする | Codeの変更や組での更新が要ることが多く、Bot PRのままMergeできない。最新版がmajorの依存は、minorもまとめPRに入らなくなる |
| 2 | Docker Composeも対象にする | PostgreSQLが`compose.yml`だけ上がり、CIの`services`とずれる |
| 3 | npmも毎週 | 1件ごとにMerge依頼と確認が要り、負担が増える |
| 4 | 既定の3日のまま | 公開直後の問題が見つかる時間を長めに取る |
| 5 | alertsだけ有効にする、または有効にしない | 修正PRが届かない、または脆弱性に気づけない |
| 6 | 3つのReviewerをすべて起動する | 評価するCodeがないPRに、毎回3つのReviewが要る |
| 6 | 毎回TaskとPRを作り直す | Ruleの変更は小さいが、自動化の効果がほぼなくなる |

## Consequences・Implementation

- `.github/dependabot.yml`を置く。Delivery Workflowに小節「依存更新のBot PR」を足し、[独立Review](../engineering/implementation-review.md)に例外を足す。`AGENTS.md`と[Engineering Loop](../engineering/engineering-loop.md)からは小節へLinkする。
- Dependabotは既定Branchの設定で動くので、実動作はMerge後に確認し、#300のCommentへ記録する。期待どおり動かなければ、修正のTaskを起票する。
- まとめたPRの中の1つが壊れると、PR全体が止まる。Security更新でも同じなので、急ぐ依存だけを通常のTaskで先に上げる。
- 直接依存と一緒にLockfileへ入る推移的依存に、7日の待機が効くかは確認できていない。Lockfile差分の確認で補う。
- 手動更新の対象のうち、npmのmajorと、版を文書で固定した3依存には、Security更新だけが届く。別名で入れている依存、Docker Image、Node、pnpm本体には、Security更新も届かないものとして手動で確認する。
- やめるときは`.github/dependabot.yml`を消し、Ownerがsecurity updatesを無効にする。

## Review Trigger

- 例外の条件でMergeした更新が、`develop`で不具合を起こしたとき。
- まとめたPRが続けて止まる、または未処理のBot PRがたまるとき。
- 手動更新の対象で、更新漏れが問題になったとき。
- pnpmを10.16以降へ上げ、推移的依存にも効く`minimumReleaseAge`を使えるようになったとき。
