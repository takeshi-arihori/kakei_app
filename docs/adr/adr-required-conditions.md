# ADRを必須とする条件と定める文書

- Status: Accepted
- Owner: Project Owner（takeshi-arihori）
- 承認日: 2026-11-30
- Decision Check: 方針変更あり（開発ProcessとDelivery Gateの変更）
- 承認記録: [Issue #348](https://github.com/takeshi-arihori/kakei_app/issues/348#issuecomment-7279551485)（Owner会話承認「論点1〜4を推奨案で採用」）
- 関係: #129より前に`AGENTS.md`と[Delivery Workflow](../engineering/delivery-workflow.md)にあった一覧を戻して範囲を広げる。Delivery WorkflowにあったDecision Checkの手順のうち、「方針変更」の意味と不明な場合の扱いを定め直す。既存のADRは変えない。実装は[#345](https://github.com/takeshi-arihori/kakei_app/issues/345)

## Context

[Delivery Workflow](../engineering/delivery-workflow.md)のADR節は「Accepted Decisionを変更する場合、またはRepository GovernanceがADR必須とする場合」にADRを求め、「ADR必須条件の詳細は正本入口を参照する」としていた。参照先の[正本入口](../governance/README.md)には、作成（#21、2026-09-06）から一度も該当する節がなかった。そのため、どの変更でADRが要るか、Decision Checkを「方針変更あり／なし」のどちらにするかを、Taskごとに推測していた。

- Notionを使っていた時期は、ADRと未確定事項の入口をNotionの「08. 設計変更・意思決定」に置いていた。#21はそのLinkを正本入口へ置き換えたが、正本入口にADR必須条件は書かれなかった。
- #129（2026-09-27）より前は、`AGENTS.md`の変更ルールとDelivery WorkflowのADR節に、ADRを必須とする変更の一覧と、ADRにしない変更があった。#129は両方からこれを消し、正本入口への参照に置き換えた。
- 同じく#129より前のDelivery Workflowには、Decision Checkの手順があった。Epic／Taskの起票・変更などで「方針変更: なし／あり」を必ず判定し、「あり」または不明の場合は既存ADRで判断済みかを確認して、未決ならADRを起票する、というものである。#129はこれを、Epic／Task起票・Requirement変更・設計変更時にDecision Checkを行う、という1文に縮め、「方針変更」の意味と不明な場合の扱いが消えた。このADRは、そのうち「方針変更」の意味と不明な場合の扱いを定め直す。判定の時点とADR起票の手順は、現行のDelivery WorkflowのADR節のまま変えない。旧手順で既存ADRによって判断済みとされる変更は、Decision 2でADRにしない側の、Accepted Decisionと現行Ruleの範囲内での局所的な実装・具体化に当たる。
- 一覧が消えた後も、一覧にない種類の判断をADRにしてきた。開発Process（[実装前Planの置き場所とEpic統合Branch](plan-location-and-epic-integration-branch.md)）、新しい公開契約（[Group作成と自分のGroup一覧の公開契約](group-create-and-my-group-list-contract.md)）、複数のFeatureが従う画面実装のパターン（#342）である。Data Owner・Aggregateの境界（[Group Managementの整合性境界](group-management-consistency-boundary.md)）は、[Definition of Ready](../engineering/scrum-working-agreement.md#definition-of-ready)が推測しないとする項目である。
- Definition of Readyは「方針変更あり・不明ならOwnerがAcceptedにしたADRへ追跡できること」とするが、「方針変更」の定義がなかった。

## Decision

### 1. 定める場所

ADR必須条件は、Delivery WorkflowのADR節に置く。ADRの手順、Ready判定と同じ文書にする。[正本入口](../governance/README.md)は正本の所在を示す文書なので、条件を持たず、表に「ADRの要否と手順」の行を足して、ADR必須条件の小節へ案内する。`AGENTS.md`とSkillは、Delivery WorkflowのADR節へ辿れるので変えない。

### 2. ADRを必須とする範囲

次を決める、または変える判断はADRを必須とする。#129より前の一覧を基に、その後ADRにしてきた種類（Data Owner・Aggregateの境界、新しい公開契約、開発Process・Delivery Gate・正本の所在、複数のFeatureまたはContextが従うArchitecture・実装パターン）を加え、各項目を具体的に書いたものである。

- Accepted ADR（一部を変えるAmendsを含む）
- Bounded Context、Data Owner、Aggregateの境界、Context間の連携
- DB、Cloud Service、Runtime、配置構成
- Event Sourcingの対象
- 認証、認可、Session、暗号・鍵、Security／Privacyの方式
- 公開契約（API Protocol、Schemaの正本、新しい業務操作の契約、互換性のない変更）
- 不可逆または高コストな運用判断
- 開発Process、Delivery Gate、正本の所在
- 複数のFeatureまたはContextが従うArchitecture・実装パターン

次はADRにしない。

- Accepted Decisionと現行Ruleの範囲内での局所的な実装・具体化
- 容易に戻せる低影響の変更（誤記・参照切れの修正、振る舞いを変えない明確化等）

### 3. Decision Checkとの関係

Decision Checkは、ADR必須条件に該当する判断を含む場合を「方針変更あり」、含まない場合を「方針変更なし」とする。該当するか判断できない場合は「方針変更あり」として扱い、論点をOwnerへ示してOwnerの判断で確定する。Definition of Readyの「方針変更あり・不明なら」は、この定義を指す。「未確認」は現行Ruleのまま、判定する前の値とする。起票時は「未確認」でよく、Ready判定までに「あり」か「なし」に確定させる。

### 4. このDecisionの扱い

2で開発Process・Delivery Gateの変更をADR必須とするので、このDecisionもADRにする。[実装前Planの置き場所とEpic統合Branch](plan-location-and-epic-integration-branch.md)と同じ扱いである。

## Alternativesと理由

| 論点 | 不採用案 | 理由 |
| --- | --- | --- |
| 1 | 正本入口に節を作る | 参照先には合うが、ADRの条件と手順が2つの文書に分かれる。正本入口は正本の所在を示す文書である |
| 1 | ADR一覧（`docs/adr/README.md`）に置く | 同じく、条件と手順が2つの文書に分かれる |
| 2 | #129より前の一覧をそのまま戻す | 開発Process、新しい公開契約、画面実装のパターンのような判断が一覧の外になり、それらをADRにした根拠が曖昧になる |
| 2 | 一覧を作らず、現行Ruleを変える判断をすべてADRにする | docs変更の大半がADRの対象になる |
| 3 | Decision CheckとADR必須条件を別の概念のまま定義しない | 方針変更ありでもADRが要らない場合が残り、Definition of Readyと食い違う |
| 4 | 参照切れの修正としてADRなしで直す | #129より前の一覧をそのまま戻す場合にしか成り立たない |

## Consequences・Implementation

- [Delivery Workflow](../engineering/delivery-workflow.md#adr必須条件)のADR節にADR必須条件を置き、正本入口への参照文を消す。[Definition of Ready](../engineering/scrum-working-agreement.md#definition-of-ready)からADR必須条件へLinkする。[正本入口](../governance/README.md)の表に「ADRの要否と手順」の行を足し、ADR必須条件の小節へ案内する。[開発ガイド](../engineering/README.md)とRootの`README.md`に残る「08. 設計変更・意思決定」の表記を、Linkの実体に合わせる。
- `AGENTS.md`、Skill、Issue Templateは変えない。Issue Template（Task・Epic）のDecision Checkは、起票時に「未確認」でよい。起票と分解を担うSkillも、Task着手を担うSkillも、最初にDelivery Workflowを読む。
- Decision Checkを済ませたTaskとAccepted ADRは、判定をやり直さない。

## Review Trigger

- 一覧のどれにも当たらないのに、ADRが要ると判断したとき。
- ADRにした判断が、後から局所的だと分かったとき。
- 同じ種類の変更で、Decision Checkの判断が分かれたとき。
