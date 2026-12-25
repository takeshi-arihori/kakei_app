# 家計アプリ 開発ルール

## 正本と入口

- 利用者の最新の明示指示を最優先する。
- Notionは読み書きしない。GitHub IssueをRequirement／Done Criteria、Private Projectを進捗、Repositoryを仕様・設計・ADRの正本とする。
- GitHubの取得先や固定Commitは[正本入口](docs/governance/README.md)で確認する。
- 設計・実装を始める前に最新`develop`を確認する。Epic Branchで作業する場合は、そのEpic Branchも確認する。
- 実装前のPlan、調査メモ、検討中の設計はprimary checkoutの`.claude/plan/`（Git管理外）に置く。ここは正本ではないので、Reviewや後続作業が必要とする内容はIssue、ADR、docs、PRに書く。
- 設計からDraft PRまでの標準状態遷移は[Engineering Loop](docs/engineering/engineering-loop.md)を正本とする。
- 詳細Ruleの入口は[開発ガイド](docs/engineering/README.md)とする。必要な文書だけを読む。
- GitHub正本とCodeが矛盾する場合は実装で吸収せず、Conflictとして扱う。

## docsとSkillの責務

[Skillガバナンス](docs/engineering/skill-governance.md)を守る。

```text
AGENTS.md     : 入口・Gate・Routing
Engineering Loop: 状態遷移
.agents/skills: 作業Workflow
Repository docs: Project固有・技術固有Rule
```

Skillは特定のProgramming Language、DB、Framework、ORM、API Protocol、Runtime、Cloud製品を固定ルールとして持たない。変更時点のRepository docsから採用技術と具体Ruleを取得する。採用技術が変わってもWorkflowが同じならSkillは変更しない。

## 再設計時の原則

既存技術、既存設計、既存Directory、既存Codeを確定事項として扱わず、現在のRequirementとAccepted Decisionに基づいて再評価する。

初回調査では変更せず、`pre-investigation`で最低限次を整理する。

1. 現在の設計・実装・Test
2. 変更に関係するEntity／Value Object／Aggregate／Domain Service／Domain Event等
3. Requirementとの不足・矛盾
4. SOLID／DRY／依存方向／責務分離
5. 影響範囲と再設計が必要な箇所

調査結果から変更が必要と判断した後、Engineering Loopに従って設計・実装へ進む。

## Project構成

Directoryの責務と採用技術はRepository docsを正本とする。Rootでは入口だけを示す。

- `apps/web`: Web Application
- `apps/api`: Backend API
- `apps/worker`: Background／Async処理用。作成条件はAccepted Designに従う
- `packages`: 複数Applicationで共有する必要性がAcceptedされた場合だけ追加する
- `infra`: Local／Cloud環境
- `docs`: 静的な仕様・設計・Rule
- `.worktree`: Project rootに置く、Git管理外の追加Worktree
- `.claude/plan`: Project rootに置く、Git管理外の実装前Plan
- `.agents/skills`: 再利用可能な作業Workflow
- `.claude/agents`: 独立Reviewer／Evaluatorの定義

具体的なArchitecture、Layer、Directory配置、Protocol、Data Store、Coding Ruleは[開発ガイド](docs/engineering/README.md)から対象文書を読む。

## 作業の入口

```text
要求・設計・Epicの分解
    └─ prepare-github-work

Taskの着手からDelivery
    └─ implement-github-task
          ├─ feature-development
          └─ stacked-pr-delivery（PlanningでStacked PR確定時のみ）
```

`feature-development`は変更内容から必要なSkillだけを選ぶ。`stacked-pr-delivery`はStack要否を決めず、Planning済みDependency Graphを実際のBranch／PRへ反映する。

| 作業 | Skill |
| --- | --- |
| 現状・Gap・影響範囲の事前調査 | `pre-investigation` |
| Domain設計 | `domain-design` |
| 公開API契約設計 | `api-design` |
| Persistence変更設計 | `database-change` |
| Production変更 | `implementation` |
| TDD／検証／回帰 | `testing` |
| 最終Diffのセルフレビュー | `code-review` |
| Planning済みStacked PRの作成・同期・追従 | `stacked-pr-delivery` |

専門Skillは必要時だけ利用する。

- `domain-modeling`: 業務Concept／Rule／Invariant／境界の発見・検証
- `specification-contract`: PRE／POST／INV／FAILとTest Trace
- `solid-ddd-pr-review`: Repository docsが定めるDDD／SOLID／DRY等の専門Review
- `prepare-pr-evidence`: 必要なPR Evidence

個別Skillから`feature-development`を呼び戻さず、統括Skillだけが全体順序を決める。

## Design Gate

- 未確定のProduct／Architecture Decisionに依存するTaskをReadyまたは実装へ進めない。
- ADR必須条件、Ready条件、文書影響、公開Gateは[Delivery Workflow](docs/engineering/delivery-workflow.md)と[正本入口](docs/governance/README.md)に従う。
- 依存Task／PRとStacked PRは[PR依存関係Gate](docs/engineering/pr-dependency-gate.md)に従う。
- 採用済みDecisionを変更する場合、AIが暗黙にAccepted扱いしない。
- 設計判断は実装前にOwnerの会話承認を得て、日付と内容をIssue Commentへ記録する。承認された判断は、依存する最初の実装PRにAccepted ADRとして同梱する。

## 独立Evaluator

定義は`.claude/agents/`に置く。

- `work-planning-evaluator`（条件付き）: 設計判断を含むPlanningをread-onlyで独立評価。起動条件と再評価の上限は[Engineering Loop](docs/engineering/engineering-loop.md)のD3に従う。
- `code-reviewer`／`test-reviewer`（常に）、`security-reviewer`（条件付き）: 実装後の対象をそれぞれ独立にread-onlyで評価。起動条件、共通契約、上限・停止条件は[独立Review](docs/engineering/implementation-review.md)に従う。
- 依存更新のBot PRは、Task、Branch、独立Reviewの例外を[Delivery Workflow](docs/engineering/delivery-workflow.md#依存更新のbot-pr)に定める。

親AgentだけがCode、文書、GitHub状態を変更する。Planning Evaluatorの`fail`は親Agentが修正し、新しいEvaluatorで再評価する。実装Reviewの`fail`は親AgentがScope内で修正・再検証し、`fail`したRoleが修正差分を再評価する。`blocked`は阻害要因を解消するまで依存作業を止める。Planningは起動条件に該当する場合はEvaluatorの`pass`（D3の上限に達した後は、Ownerが保存を選んだ場合を含む）、実装は最新対象を確認した対象Roleすべての`pass`かつFinding／不足Evidenceなしの場合だけ次のDelivery段階へ進む。

## Git・Pull Request

Branch、Commit、PR、PRサイズ、Issue・PR本文、Squash merge、公開前確認、PR Template、文書同期の具体Ruleは[Delivery Workflow](docs/engineering/delivery-workflow.md)を正本とする。

追加Worktreeの保存先と作成方法は[Worktree運用](docs/engineering/worktree-management.md)に従う。

- 追加WorktreeはProject rootの`.worktree/<用途>/`へ置き、Worktree内に入れ子で作らない。
- 作成前にProjectのprimary checkoutを特定し、既存Worktree／Branch、dirty state、base Commitを確認する。
- Project rootの`.gitignore`に`/.worktree/`を設定し、作成予定Pathが`git check-ignore`で除外されることを確認するまで作成しない。
- 保存先を指定できないWorktree機能は使わず、runbookに従って保存先を明示した`git worktree add`を使う。後片付けもrunbookに従う。

Root Gateとして次だけを守る。

- `develop`を統合Branchとし、直接Pushしない。Task Issueを2つ以上持つEpicでは、`epic/<番号>-<名前>`をEpic統合Branchとし、Task PRをそこへMergeする。Epic Branchにも、作成時を除いて直接Pushしない。適用範囲（2026-11-17以降に実装を始めるEpicだけ。進行中のEpicは従来のRule）は[Delivery Workflow](docs/engineering/delivery-workflow.md#epic統合branch)に従う。
- 1 Task／1 Branch／1 PRを基本とし、Taskごとに新しいSessionで開始する。
- Commitはレビュー可能な論理単位にする。
- PR作成前にSelf Reviewと独立Reviewを完了する。例外は[依存更新のBot PR](docs/engineering/delivery-workflow.md#依存更新のbot-pr)だけとする。
- PR Ready化・Mergeは利用者の明示依頼がある場合だけ行う。

## 完了条件

- Requirement／Done Criteria → Design → Test／Verification → Diff → ReviewをTraceできる。
- 使用したSkillと省略したSkill、その理由を説明できる。
- 関連docs、Issue、Schema、ADR、Runbook等の更新要否を説明できる。
- 実行しなかった検証と残Riskを明示する。
- Self Reviewで重大Findingが残っていない。
- 最新評価対象を確認した対象Reviewerすべてが`pass`し、実効read-onlyのEvidenceがある。

## 詳細ルール

- Engineering Loop: [engineering-loop.md](docs/engineering/engineering-loop.md)
- Skill責務: [skill-governance.md](docs/engineering/skill-governance.md)
- Backend: [backend.md](docs/engineering/backend.md)
- Domain Design: [domain-design.md](docs/engineering/domain-design.md)
- Coding: [coding-standards.md](docs/engineering/coding-standards.md)
- Frontend: [frontend.md](docs/engineering/frontend.md)
- Testing: [testing.md](docs/engineering/testing.md)
- Delivery: [delivery-workflow.md](docs/engineering/delivery-workflow.md)
- PR Dependencies: [pr-dependency-gate.md](docs/engineering/pr-dependency-gate.md)
- Diagram: [diagram-governance.md](docs/engineering/diagram-governance.md)
- Governance／ADR: [docs/governance/README.md](docs/governance/README.md)
