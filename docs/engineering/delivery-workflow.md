# 開発・リリース運用

この文書はGitHub Epic／Task、Ready、Branch、Commit、Pull Request、ADR追跡の静的Ruleを定める。要求検証からDeliveryまでの状態遷移は[Engineering Loop](engineering-loop.md)、Skillとの責務分離は[Skillガバナンス](skill-governance.md)を正本とする。

## 正本と階層

```text
Private GitHub Project
        │
        ▼
    Epic Issue
        │
        ▼
    Task Issue
        │
        ▼
      Branch
        │
        ▼
  Pull Request
```

- Notionは読み書きしない。
- IssueをRequirement／Done Criteria、Private Projectを進捗、Repositoryを仕様・設計・ADRの正本とする。
- GitHubの取得先と固定Commitは[正本入口](../governance/README.md)で確認する。
- Pull Requestは1つのTaskを検証可能な差分として届ける。例外は、[Epic統合Branch](#epic統合branch)と`develop`の間の追従PRと統合PR、[依存更新のBot PR](#依存更新のbot-pr)だけとする。
- 未承認Decisionに依存するTaskをReadyへ進めない。

## Epic

Epicは1つの成果または能力を表し、複数の独立Taskを束ねる。単一の小さなDeliverableのためだけにEpicを作らない。

本文は次の4節だけとし、[Epic Template](../../.github/ISSUE_TEMPLATE/epic.yml)の順に書く。Owner／Project／Phase／Area／Priority／StatusはAssigneeとProjectのFieldへ置く。

1. 目的・完了したらできること
2. Scope／Out of scope
3. Taskと依存関係
4. Decision Check／Related ADR

### Taskと依存関係の書き方

Epicには、Epicを完了させるのに必要なTaskを**すべて**列挙する。

```text
- [ ] #301 adr: 精算の確定方式を決める
- [ ] #302 task: 精算の集約と値オブジェクトを実装する ← #301
- [ ] #303 task: 精算を確定するUse Caseを実装する ← #302
```

- 1行に1 Task。Issue番号、Task名、`←`の後に依存Taskを書く。依存がなければ`←`を省略する。
- 列挙したTaskはすべてEpicのsub-issueにする。必須の依存はGitHubのblocked_byにも保存する。
- Issue未作成の「後続候補」を本文に置かない。必要になった時点でTask Issueを作り、一覧へ追加する。
- 設計結果でTask構成が決まらない場合は、設計TaskまたはADRだけを列挙し、その完了時に後続Taskを作って一覧へ追加する。
- Taskを取り下げる場合はIssueを`not planned`でCloseし、一覧から行を消す。
- チェックボックスはTaskのClose状態と一致させる。GitHubは自動で更新しないため、TaskをCloseした作業の中でEpicのチェックボックスも更新する。経過、Review結果、日付付きの追記は書かない（[Issue・PR本文](#issuepr本文)）。

### Epicの完了

一覧のTaskとsub-issueが**すべてClose**するまでEpicをCloseしない。[Epic統合Branch](#epic統合branch)を使ったEpicでは、さらにEpic→`develop`のPRがMergeされるまでCloseしない。Epicの目的がまだ満たされない場合は、不足するTaskを起票して一覧へ追加する。目的の一部を別のEpicへ移す場合は、Scope／Out of scopeを書き換え、移したTaskを新しいEpicのsub-issueへ付け替える。

### Epicの作成前

新規Epicを作る前に既存Epicとの重複・包含関係を確認する。Task名は設計結果で変わってよい。設計結果でTask構成が変わる場合は、後続Taskを先に確定しない。

## Epic・Taskの分け方

Taskは1つのPRで届けられ、単独で検証できる成果の大きさにする。層をまたぐ大きな機能は、次の順を目安に分ける。必要な層だけを使い、層の名前と責務は[Backend](backend.md)と[Frontend](frontend.md)を正とする。

| 順 | 単位 | 成果と検証 |
| --- | --- | --- |
| 1 | ADR／設計 | 未決DecisionのADR、または設計文書。Ownerの採否 |
| 2 | Domain | Entity、Value Object、Aggregate、Domain Service。Unit Test |
| 3 | Application | Use CaseとPort。FakeのPortを使うTest |
| 4 | Infrastructure | Repository等のAdapter。実PostgreSQLの結合Test、競合Test |
| 5 | Presentation | GraphQL／HTTPの公開契約と接続。契約Test |
| 6 | Web | 画面。Component Test、Playwright E2E |

- 決まっていないDecisionがあれば、1のTaskを先に置き、後続Taskをそれに依存させる。ただし、[ADR](#adr)の手順で実装前にOwnerの会話承認を得た判断は、別のADR Taskにせず、依存する最初の実装TaskのPRにAccepted ADRとして同梱してよい。
- 後続Taskは依存Taskが完了してから着手する（Code依存はMerge済み、Decision依存はOwner承認がIssue Commentに記録済み）。未Mergeの前提へのCode依存は[PR依存関係Gate](pr-dependency-gate.md)のStacked PRに従う。
- 1つの層でもPRサイズの目安を超える場合は、縦に切る（例: 1件の正常系→境界・競合→清掃）。

例:

```text
epic: 精算を確定できるようにする
- [ ] #301 adr: 精算の確定方式を決める
- [ ] #302 task: 精算の集約と値オブジェクトを実装する ← #301
- [ ] #303 task: 精算を確定するUse Caseを実装する ← #302
- [ ] #304 task: 精算RepositoryをPostgreSQLで実装する ← #303
- [ ] #305 task: 精算確定のGraphQL Mutationを公開する ← #304
- [ ] #306 task: 精算確定画面を実装する ← #305
```

## Task

Taskは原則として1人が短期間で完了できる、独立して検証可能な1 Deliverableとする。複数の独立成果や長期作業は分割する。1つのTaskをさらに分ける場合は、元のTaskを親にせず、新しいTaskを同じEpicのsub-issueとして一覧へ追加し、元のTaskは`not planned`でCloseする（Epic→Taskの2階層を保つ）。

Epicの分解時と単一Taskの起票時は、Task名、親Epic（ある場合）、Dependencies、依存するDecisionだけを記録し、`Backlog`で保存する。残りは[Engineering Loop](engineering-loop.md)のI0で一度だけ書く。

着手時に記録する。

- Owner
- Requirement
- Done Criteria
- Scope／Out of scope
- Epic／Project／Priority／Area／Milestone／Estimate
- Dependencies
- Decision Check／Related ADR
- Test／Verification方針
- PR URL

Requirementは実装手段ではなく、利用者またはSystemに必要な結果を示す。Done Criteriaは観測可能な条件とする。

## Ready判定

Task着手時（I0）に一度だけ判定する。次が揃うまでReadyへ移さず、実装しない。

- RequirementとDone Criteriaが具体的で矛盾しない。
- 必要なProject Field、Epic、Priority、Area、Milestone、Estimateがある。
- Dependenciesが着手を妨げない状態である。
- 関連するRequirement、Domain、Architecture、Security、Data、Operations、Accepted ADRへTraceできる。
- 対象Context、Use Case、Ownership、権限、Test方針等、実装開始に必要な境界が判断できる。
- 未決事項が解消済みか、Clarification／ADR等へ分離されている。
- Decision Checkが確定し、必要なRelated ADRがAcceptedである。
- 1 Deliverableとしてレビュー可能な粒度である。

Statusは`Backlog → Ready → In Progress → Review → Done`を基本とする。I0のReady判定をその場で満たした場合は`In Progress`へ直接移してよい。それ以外で飛ばす場合はIssueへ理由を記録する。

## Task DependencyとPR順序

DependenciesをEpic本文とTask本文へ記録し、実装開始前にDelivery順序を決める。

- 独立Task: 並行実装可能
- 前提TaskがMerge済み: 最新の統合Branch（`develop`、またはEpic Branch）から後続Taskを開始
- 前提PRが未Mergeで、そのCode差分が後続実装に必要: Stacked PR候補

Stacked PRのBranch Base、PR Base、`Depends-On`、Merge順序、前提Merge後の再base／再検証は[PR依存関係Gate](pr-dependency-gate.md)に従う。

## Branch・Commit

通常のTask Branchは、最新の統合Branchを基点とする。統合Branchは、Epic統合Branchを使うEpicのTaskではそのEpic Branch、それ以外では`develop`である。Stacked PRだけ[PR依存関係Gate](pr-dependency-gate.md)に従って直接依存Branchを基点にできる。

Branch名:

- 機能追加: `feat/issue-number-short-description`
- 不具合修正: `fix/issue-number-short-description`
- 保守作業: `chore/issue-number-short-description`
- Epic統合Branch: `epic/epic-number-short-description`
- [依存更新のBot PR](#依存更新のbot-pr): Botが付ける名前のまま（`dependabot/...`）

Rule:

- `develop`を統合Branchとし、直接Pushしない。Epic Branchにも、作成時を除いて直接Pushしない。
- `main` Branchを作成・Pushしない。
- 1 Task／1 Branch／1 PRを基本とする。
- Conventional Commitsを使用する。
- 作業BranchのCommitはレビュー可能な論理単位にする。
- Refactorと無関係な整形を混ぜない。
- Secret、個人情報、公開不可情報、大容量生成物をCommitしない。
- Task PRは、`develop`向けでもEpic Branch向けでもSquash mergeを使用し、統合後は1 PRを1 Commitとして扱う。作業Branch内のCommitを事前に1つへ潰す必要はない。
- Epic Branchと`develop`の間のPR（追従と完了時の統合）だけはmerge commitを使う。

追加Worktreeを使う場合の保存先とIgnoreは[Worktree運用](worktree-management.md)に従う。

## Epic統合Branch

Decisionは[実装前Planの置き場所とEpic統合Branch](../adr/plan-location-and-epic-integration-branch.md)とする。2026-11-17以降に実装を始めるEpicに適用する。それより前から進行中のEpicは、Taskごとに`develop`へMergeする従来のRuleで完了させる。

```text
develop ──────────────────────────────●── (merge commit)
   │                                  ▲
   └─ epic/301-settlement ──●──●──●───┘
          │                 ▲  ▲  ▲
          ├─ feat/302 ──────┘  │  │   Task PR（Squash）
          ├─ feat/303 ─────────┘  │
          └─ feat/304 ────────────┘
```

| 場面 | 手順 |
| --- | --- |
| 作成 | Task Issueを2つ以上持つEpicで、最初のTaskに着手する前に、最新`develop`から`epic/<Epic番号>-<短い名前>`を作ってPushする。Task Issueが1つだけの場合はEpic Branchを作らない |
| Task PR | BaseをEpic Branch（Stackの場合は直接の前提Branch）にしてSquash mergeする。PRサイズの目安、Review、CIはTask PRごとに適用する |
| `develop`への追従 | Base=Epic Branch、Head=`develop`のPRを作り、merge commitでMergeする。Epic Branchをrebaseしたり、force pushしたりしない。衝突はこのPRの中で解消する。衝突を手で解消した場合は、その解消差分をTask PRと同じ独立Reviewに通す |
| Epic完了前に`develop`で必要な修正 | Epic外の通常Taskとして`develop`へ入れ、その後Epic Branchを追従させる |
| 完了 | 一覧のTaskがすべてCloseした後、Epic Branch→`develop`のPRを作る。本文にEpic Issueと、含まれるTask PRの一覧を書く。作成前に、Epic Branch上のCommitがTask PRのSquash Commitと追従PRのmerge commitだけであることを確認する。merge commitでMergeし、Task単位の履歴を`develop`に残す。MergeはOwnerの明示依頼がある場合だけ行う |
| 後片付け | Epic→`develop`のMerge後、RemoteのEpic Branchを削除する |

Epic Branchは、未完成の機能を`develop`へ入れずに、Taskを独立して検証・Reviewするための統合先である。Epic内のTaskの順序は、[PR依存関係Gate](pr-dependency-gate.md)に従い、Code上の依存がある場合だけStackで表す。

## 実装前Plan

実装前のPlan、調査メモ、検討中の設計は、primary checkoutの`.claude/plan/<Issue番号>-<短い名前>/`に置く。`.gitignore`で除外しているため、Commitされない。

- `.claude/plan/`は正本ではない。Requirement、Done CriteriaはIssue、採用した判断はADR、現行RuleはRepository docs、検証とReviewの要約はPRに書く。
- 独立Reviewerや他のSessionは`.claude/plan/`を読めない前提で、必要な内容をIssue、ADR、docs、またはReviewerへの入力に含める。
- 追加Worktreeから読むときは、primary checkoutの`.claude/plan/`をPathで参照する。Worktree側に複製しない。
- 作業が完了したら、残す必要のある結論を正本へ移したうえで、Planを削除してよい。

## PR前の文書同期

文書はPR後の後片付けではなく実装の一部とする。

1. 変更されたRequirement／DecisionをGitHubとRepository正本へ反映する。
2. Accepted Decision変更の有無を確認し、必要ならADR Gateを先に解消する。
3. 変更範囲に対応する仕様、設計、図、Schema、Migration Note、Runbook等を同期する。
4. TaskのDone Criteriaと文書差分を再確認する。
5. PR TemplateのDocument Impactへ更新／不要理由を記録する。
6. [Engineering Loop](engineering-loop.md)のSelf Reviewと独立Evaluatorを完了する。

更新不要と判断した文書も、PRで理由を説明する。

## Pull Request

- Draftで開始してよい。
- GitHub Taskを必ずLinkする。例外は[依存更新のBot PR](#依存更新のbot-pr)だけとする。
- 変更内容より先にRequirement／Done Criteriaを示す。
- 実行した検証Commandと結果を記載する。
- 文書、公開契約、Persistence、Security、Privacy、Operations、Rollback等の影響を、変更範囲に応じて記載する。
- Dependenciesがある場合は[PR依存関係Gate](pr-dependency-gate.md)に従ってBaseと`Depends-On`を設定する。
- 差分が1 Taskの境界を越えた場合はTask／PRを分割する。
- PR Ready化・Mergeは利用者の明示依頼がある場合だけ行う。

DoneはDone Criteria、必要なCI／Verification、文書同期、Issue／PR追跡が完了した後とする。

### 依存更新のBot PR

Decisionは[依存PackageとGitHub Actionsの更新の自動化](../adr/dependency-update-automation.md)とする。設定は[`.github/dependabot.yml`](../../.github/dependabot.yml)に置く。

次をすべて満たすBot PRは、Task Issue、PR Template、Branch名、PR作成前の独立Reviewを免除する。

- 作成者がDependabotで、人やAgentのCommitがない。
- 変更が、`package.json`の版、`pnpm-lock.yaml`、Workflowの`uses:`行（同じ行の版Commentを含む）だけである。
- npmの直接依存はminor・patchだけである。GitHub Actionsはmajorも含めてよい。
- 下の「手動で更新するもの」を含まない。
- 必須Checkがすべて成功している。

利用者がMergeを依頼したら、親Agentが最新のHeadで次を行う。

1. 上の条件と、[依存Package](coding-standards.md#依存package)の確認項目を確認する。Lockfile差分は推移的依存も見る。更新する各版の公開日も調べる。GitHub Actionsは、SHAと版Commentの対応を公式Repositoryで確かめる。
2. [独立Review](implementation-review.md#依存更新のbot-prの例外)の例外に従い、`security-reviewer`を起動する。
3. 条件の判定、確認結果、Reviewの要約をPR Commentへ1件書く。
4. `pass`の後にHeadが変わっていないことを確かめてからMergeする。変わった場合は、1から差分を確認し直す。

条件を外れるPR、確認で問題が見つかったPR、`security-reviewer`が`fail`としたPRは、Bot PRを修正せず、Mergeもしない。更新の通知として扱い、Task Issueを作って通常のBranch・PR・独立Reviewで更新する。Bot PRは、そのTask PRのMerge後に残っていれば閉じる。`blocked`は、原因が解消するまでMergeしない。

手動で更新するもの（Botの定期更新が届かない、または届いても通常のTaskで更新する）:

- npmのmajor
- 版と確認記録を文書に書いて固定している依存（`google-auth-library`、`@playwright/test`、`axe-core`）。この一覧を変えるときは`.github/dependabot.yml`も変える
- 別名で入れている依存（`typescript`、`@typescript/native`）
- Docker Image（`compose.yml`とCIの`services`）、Node（`mise.toml`）、pnpm本体（`packageManager`）

npmのBot PRを処理するときは、親Agentが`pnpm outdated -r`で残っている更新を確認し、Ownerへ報告する。

自動Mergeは使わない。Epic Branchへは、`develop`からの追従PRで取り込む。

## PRサイズ

変更行数（追加＋削除）の目安を**約500行**とする。上限ではなく、分割を検討する合図とする。

- 目安はTask PRに適用する。Epic Branch→`develop`のPRと、`develop`への追従PRには適用しない。これらはReview済みのTask PRの集まりなので、本文に含まれるTask PRを列挙する。
- I0で超えそうと分かった場合は、分割できないか検討する。実装中に超えた場合も、Reviewへ渡す前に検討する。
- 分割すると単独で検証できない場合や、半端な状態が`develop`へ入る場合は分割しない。
- 分割しない場合は、PR本文の変更規模へ理由を1行で書く。

Testは含めて数える。Reviewの対象であり、除くと実際の負担が見えなくなるためである。

| 差分 | 扱い | 理由 |
| --- | --- | --- |
| Codegen出力 | 数えない | 入力から再生成される。入力の差分が同じPRにあり、`codegen:check`が通っている場合に限る |
| Lockfile | 数えない | 依存変更に伴って増える。依存変更と同じPRの場合に限る |
| Snapshot | 数えない | 再生成で増える。期待値の変更に当たる |
| 内容を変えないFile移動 | 数えない | `-M`で変更行として数えられない |
| 手書きのSchema、Migration、API文書 | 数える | 公開契約やDataの判断を含む |
| Test、文書 | 数える | Reviewの対象である |

行数に数えない差分も、Reviewの対象から外さない。Reviewerには全差分を渡す。Lockfileは解決先や推移的依存の変更を、Snapshotは期待値の変更を確認する。

Commit前は、未追跡FileをStageしてから数える。

```bash
git diff --cached --shortstat -M origin/develop -- . ':(exclude)pnpm-lock.yaml' ':(exclude)apps/web/src/shared/graphql/generated.ts' ':(exclude)apps/api/src/presentation/graphql/generated/resolvers.ts' ':(exclude)**/__snapshots__/**'
```

Commit後は次で数える。

```bash
git diff --shortstat -M origin/develop...HEAD -- . ':(exclude)pnpm-lock.yaml' ':(exclude)apps/web/src/shared/graphql/generated.ts' ':(exclude)apps/api/src/presentation/graphql/generated/resolvers.ts' ':(exclude)**/__snapshots__/**'
```

Epic Branch向けのTask PRでは`origin/develop`を`origin/epic/...`へ、Stacked PRでは直接のBase Branchへ置き換える。Codegenの出力先を変えた場合は、このCommandも更新する。

## Issue・PR本文

本文には現在の結論だけを書く。経過を追記せず、最新の状態へ上書きする。

| 対象 | 書くこと | 書かないこと |
| --- | --- | --- |
| Epic | 目的、Scope／Out of scope、全Taskの一覧とDependencies、Decision Check | 進捗の説明、Status、完了報告、未起票の後続候補（進捗はチェックボックスとProjectに置く） |
| Task | Owner、Requirement、Done Criteria、Scope、Dependencies、Decision、検証方針、PR URL | Reviewの結果、作業の経過 |
| PR | PR Templateの項目、Reviewの要約（内容は[独立Review](implementation-review.md)のEvidence） | 下記のログ |

Issue、PRのどちらにも次を載せない。Commentへ移すこともしない。

- Reviewの生JSON、Cycleごとの全結果
- 再開手順の全文
- Commandの全出力

残す必要があるものは要約して書く。

- 検証: 実行したCommandと結果を1行ずつ
- Ownerの承認・例外: 日付と内容を1行で。必要なら根拠へのLinkを付ける
- 中断・停止: 現在の状態、未解決Finding、解消条件、次の1手を数行で

Close済みのIssue・PRの本文は、このRuleのために遡って書き換えない。Open中のEpicは、上の4節の形式へ書き換える。書き換えで消える経過は、Close済みTask、PR、Commit履歴に残っているものだけとする。

## ADR

ADR本文とStatusの正本は`docs/adr`とGitHubの承認証跡とする。異なる内容の二重正本を作らない。

- Epic／Task起票・Requirement変更・設計変更時にDecision Checkを行う。
- Accepted Decisionを変更する場合、または[ADR必須条件](#adr必須条件)に該当する場合は、ADR Issueに論点を書き、Proposalを`.claude/plan/`に作る。Proposed ADRはCommitしない。
- 実装前に、論点と推奨案をOwnerへ示し、会話で採否を得る。親Agentは日付と内容を1行で、ADR IssueまたはEpic IssueのCommentへ記録する。
- 承認Commentがない判断に依存するTaskをReadyへ進めない。
- 承認された判断は、その判断に依存する最初の実装PRに、Accepted ADRとして同梱する。ADRには承認日と承認CommentへのLinkを書く。依存する実装がない場合だけ、ADRだけのPRにする。Proposal PRと承認同期PRは作らない。
- Accepted／Rejectedの確定にはProject Ownerの明示Decisionを必要とする。
- AI／実装者が明示承認なしにStatusを確定しない。
- Rejectedなら変更案を取り下げ、Requirement／Done Criteria／Decision Checkを現行Decisionへ戻して再評価する。
- Accepted ADRを履歴を消す形で上書きせず、変更時は新しいADRで履歴を残す。
- Decision確定後、関連仕様、Epic／Task、Repository docsを同期する。

### ADR必須条件

Decisionは[ADRを必須とする条件と定める文書](../adr/adr-required-conditions.md)とする。

次を決める、または変える判断はADRを必須とする。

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

Decision Checkは、ADR必須条件に該当する判断を含む場合を「方針変更あり」、含まない場合を「方針変更なし」とする。該当するか判断できない場合は「方針変更あり」として扱い、論点をOwnerへ示してOwnerの判断で確定する。「未確認」は判定する前の値とする。起票時は「未確認」でよく、Ready判定までに「あり」か「なし」に確定させる。

## GitHubでの保存と公開Gate

Public RepositoryへIssue、PR、Comment、添付等を書き込む前に、公開対象を確認する。

- Secret、Credential、Token、内部Security情報を公開しない。
- PII、実在金融情報等、公開不要な情報を公開しない。
- 未分類または公開可否が不明な情報を推測で公開しない。
- 公開する本文・添付は必要最小限にする。
- Private保管が必要な情報の保存先が未決なら、公開せずOwner判断を待つ。

Project FieldがないRequirement、Done Criteria、Dependencies、Related ADR、PR URL等はIssue本文へ保存する。

GitHubへ保存した後は再取得して、保存しようとした内容と比較する。比較にEvaluatorは使わない。

```bash
pnpm github-item:verify <issue|pr> <番号> <expected.json>
```

`expected.json`には確認するFieldだけを書く。`bodyFile`のPathは実行時の作業Directoryを基準にする。使えるFieldは`title`、`body`または`bodyFile`、`state`、`labels`、`milestone`、`projectItems`、PRではさらに`isDraft`、`baseRefName`、`headRefName`とする。一致しない場合は修正して再度比較する。

```json
{ "bodyFile": "body.md", "labels": ["work: task"], "projectItems": [{ "title": "<Project名>", "status": "Backlog" }] }
```

Status以外のProject Fieldはこのコマンドで取得できないので、値を設定した場合は`gh project item-list`等で確認する。

## AI運用

- 次に実装するTaskが未指定なら、Dependenciesが解消済みのTaskを確認し、候補が複数なら勝手に選ばない。
- Ready判定を満たせないTaskは実装せず、不足条件を示す。
- 利用者が対象を指定した文書・Skill整理は、その範囲で進める。
- 1 Taskごとに新しいSessionで開始する。同じSessionで別Taskの実装を始めず、依頼された場合は新しいSessionを提案する。Task間の引継ぎはIssueとPRを正とする。
- 採用済み方針を暗黙変更せず、Confirmed／Proposal／Open Questionを区別する。
- Planningは起動条件に該当する場合だけ`work-planning-evaluator`、実装後は[独立Review](implementation-review.md)のread-only独立評価を[Engineering Loop](engineering-loop.md)に従って行う。

## 参照

- [Engineering Loop](engineering-loop.md)
- [Skillガバナンス](skill-governance.md)
- [PR依存関係Gate](pr-dependency-gate.md)
- [開発ガイド](README.md)
- [正本入口／ADR Governance](../governance/README.md)
- [設計Gate](../product/design-gates.md)
