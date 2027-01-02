# 精算前の手入力支出の訂正と取消

- Status: Accepted（業務Rule、公開契約、保存の方式。実装は#425〜#436。通常main・Production有効化は別Gate）
- Owner: Project Owner（takeshi-arihori）
- 承認日: 2026-12-29
- Decision Check: 方針変更あり（新しい業務操作の契約を決め、既存のAccepted Decisionを一部変更・追補する）
- 承認記録: [Issue #424](https://github.com/takeshi-arihori/kakei_app/issues/424#issuecomment-8174886558)（Owner会話承認「すべて推奨案で承認」と、履歴の操作者の表示についての「番号を出す」）。親Agentによる会話証跡の転記であり、Owner本人のGitHub操作は主張しない。承認の範囲内の具体化は[同Issue](https://github.com/takeshi-arihori/kakei_app/issues/424#issuecomment-8174902351)、D3 Planning Reviewは3回目で`pass`（[記録](https://github.com/takeshi-arihori/kakei_app/issues/424#issuecomment-8174902936)）
- Amends:
  - [手入力支出の登録と一覧の公開契約](manual-expense-public-contract.md)（§1・§2・§4）
  - [支出登録の整合性と保護保存](expense-registration-consistency-and-protection.md)（§1・§3・§5）
  - [使い捨て開発Compositionへの支出の登録と一覧の接続](development-composition-expense-recording.md)（Decision 2）
  - [業務GraphQLの認証・CSRF・公開Errorの境界](business-graphql-authentication-boundary.md)（#304 §5）
- Amended By: [精算の申請と承認](settlement-request-and-approval.md)（#451、2027-01-02。§1: 取り下げで未精算に戻った支出も対象にする。§4・§6: 履歴に精算の出来事を足して最大52版を152版へ変え、`CONFLICT`の条件と一覧の項目を足す。§7: schema版3を足す。§9: 精算中かを確かめる条件と解放後の扱いを決めた。却下後の同じ精算での訂正は後のEpicへ残す）
- Supplements: [支出・精算の集約と予約の原子的確定境界](expense-settlement-consistency-boundary.md)（#152）、[GraphQL入口の制限](graphql-entry-hardening.md)（#293）
- Related: [Snapshot Revisionの保護と保持境界](snapshot-revision-security-and-retention.md)（#55）、[Group終了の整合性と保持期限境界](group-close-consistency-and-retention-boundary.md)（#73）、[Webの画面実装パターン](web-screen-implementation-patterns.md)（#342）。いずれも変えない
- 実装: [#425](https://github.com/takeshi-arihori/kakei_app/issues/425)（このADRを同梱。Domain）、後続は[Implementation](#implementation)。Epic [#424](https://github.com/takeshi-arihori/kakei_app/issues/424)

## Context

- 手入力支出は登録と一覧だけができ、誤りや二重登録を利用者が直せず、消せない。公開契約のADRは、精算を公開する前に訂正・取消を決めるとしていた。
- 決まっている訂正は、却下後または解放後の金額の訂正だけで、精算に一度も選んでいない支出の扱いは未決だった。

## Decision

### 1. 操作できる人と時期

- 登録者本人と、現在のGroup Ownerが、訂正と取消をできる。どちらもActiveなGroupのActive参加者であること。登録者が退出したらOwnerだけになる。
- 登録者かどうかは、参加者番号ではなくアカウントで判定する。再参加した登録者は再びできる。支出のSource Ownerを安定したActorとする#152に基づく。#55 §4のSnapshotの参照権限は変えない。
- 対象は、精算前の手入力支出だけとする。精算ができるまでは、保存済みの支出をすべて精算前とみなす。予約の列や仮のPortは作らない。

### 2. 訂正

- 金額、発生日、内容、実支払者、割合のすべてを直せる。入力の条件は登録と同じにする。変えない項目も含めて全項目を送り、何も変わらない訂正は拒否する。
- 割合の対象と実支払者の候補は、登録時の参加者のままとする。後から参加した人は足せず、退出した人は外せない（0%にはできる）。対象者を変えたいときは、取り消して登録し直す。
- 退出した人の負担額が変わる訂正も許し、画面で知らせる。
- 訂正は1件につき50回までとする。

### 3. 取消

- 取り消した支出は、一覧の元の位置に「取消済み」として残し、内訳も見られる。以後は訂正できず、将来の精算の対象にもしない。取消の取消は作らない。
- 訂正の上限に達した後も取り消せる。
- 退出した人を含む支出の取消では、同じ対象者で登録し直せないことを、確認画面で警告する。

### 4. 理由と履歴

- 理由は任意とし、条件は「内容」と同じ1〜50文字とする。却下後の訂正で理由を必須とする既存Ruleは変えない。
- 履歴は、操作した人の参加者番号、日時、理由、各版の内容を持ち、支出を見られる人全員に見せる。
- 登録者を示す項目は作らない。ただし、Owner以外の操作者は登録者だと分かり、再参加した人では以前の番号まで推定できることがある。Ownerはこの帰結を受け入れた。

### 5. 競合と再送

- 画面が見ている版を送り、先に確定した操作だけを成立させる。負けた側は`CONFLICT`で、最新の内容から入力し直す。
- 再送は登録と同じ`operationId`で照合する。版の照合で二重に適用されないので、結果不明の間は#342の共通規約どおり「やめて最新を確認する」を選べる。登録画面の規約は変えない。

判定順:

1. 入力を検査する（I/Oの前）。
2. ERがTransactionを開き、再送を照合する。成功記録があれば、同じ内容は`expenseId`、違う内容は`OPERATION_MISMATCH`を返す。
3. GMの変更用の在籍確認を1回呼ぶ。`Confirmed`は、操作者の`participantId`・`joinOrder`と、Ownerかどうかだけを返す。
4. `Confirmed`なら、支出の行を`FOR UPDATE`で固定する。
5. 結果が`NotAvailable`でも、再送をもう一度照合する。
6. 復号し、支出の有無 → 権限 → 版 → 状態・上限 → 内容の順に確かめる。
7. Clockを読み、Domainで新しい版を作り、行の更新（版のCAS）と再送の記録を同じcommitで確定する。

- Lock順は常に「Group行 → 支出の行」とする。精算の予約もこの順に従う。
- 同じ`operationId`の同時使用は、locatorの主キーで1件だけを確定させる。負けた側はrollbackし、新しいTransactionで再送を照合する。
- 登録と同じlocatorと用途鍵を使う。fingerprintには操作の種別と支出IDを入れて登録と区別し、登録の入力形式は変えない。

### 6. 公開契約

```graphql
type Mutation {
  correctExpense(input: CorrectExpenseInput!): CorrectExpenseResult!
  cancelExpense(input: CancelExpenseInput!): CancelExpenseResult!
}
type Query { groupExpense(groupId: ID!, expenseId: ID!): GroupExpenseDetail! }

input CorrectExpenseInput {
  groupId: ID! expenseId: ID! operationId: ID! expectedVersion: Int!
  occurredOn: String! amount: Int! description: String
  payerParticipantId: ID! allocations: [ExpenseAllocationInput!]!
  reason: String
}
input CancelExpenseInput {
  groupId: ID! expenseId: ID! operationId: ID! expectedVersion: Int! reason: String
}
type CorrectExpenseResult { expenseId: ID! }
type CancelExpenseResult { expenseId: ID! }

enum ExpenseStatus { REGISTERED CANCELLED }
type GroupExpenseItem { status: ExpenseStatus! isCorrected: Boolean! } # 追加するFieldだけ

type GroupExpenseDetail {
  expense: GroupExpenseItem!
  version: Int!
  viewerCanCorrect: Boolean!
  viewerCanCancel: Boolean!
  revisions: [ExpenseRevision!]! # 版の昇順。先頭は登録
}
enum ExpenseRevisionKind { REGISTERED CORRECTED CANCELLED }
type ExpenseRevision {
  version: Int! kind: ExpenseRevisionKind! at: String!
  actor: ExpenseParticipant # 登録はnull（登録者は公開しない）
  reason: String
  occurredOn: String! amount: Int! description: String
  payer: ExpenseParticipant! allocations: [ExpenseAllocation!]!
}
```

| code | 訂正・取消での条件 |
| --- | --- |
| `INVALID_INPUT` | 入力条件の違反、何も変わらない訂正、割合の対象が登録時の参加者と違う（権限と版を確かめた後に判定する） |
| `NOT_FOUND` | 閲覧できないGroup、Active以外のGroup、そのGroupにない支出、権限がない。区別しない |
| `CONFLICT` | 版の不一致、取消済み、訂正の上限。最新を読み直せば理由が分かる |
| `OPERATION_MISMATCH` | 同じ`operationId`で、内容・操作・支出が違う |

- `groupExpense`を見られる人は一覧と同じとする。GMは詳細用の在籍確認で、閲覧の可否、現在のOwnerか、GroupがActiveかを返す。登録者かどうかはERが保存値で判定する。
- `viewerCanCorrect`と`viewerCanCancel`は、GroupがActiveで、閲覧者が登録者か現在のOwnerで、支出が取消済みでないときだけtrueとする。訂正は、上限未満であることも条件とする。
- 1 Requestで復号する支出は1件、履歴は最大52版、選択の深さは最大5なので、#293のCost分析は不要とする。

### 7. 保存

- 変更のたびに、同じ行を暗号化し直して版を1つ進める。現在の内容、登録時の内容、全履歴、状態を1つの暗号文に入れる。操作者の安定識別子と参加者番号、日時、理由も暗号化し、平文の項目は増やさない。
- 登録だけの支出はschema版1のまま読み書きし、一度でも変更した支出だけをschema版2で保存する。変更していない行は書き換えない。
- 復号できるのは「schema版1かつ集約の版1」と「schema版2かつ集約の版2以上」だけとし、ほかはfail-closedとする。
- `created_at`は変えず、一覧の並びは登録順のままとする。保持期限は支出と同じにする。
- Migration 0016で、1つの支出に複数の操作を記録できるようにする（`expense_operation_locator.expense_id`のUNIQUEを外し、検索用の索引を足す）。Downは、複数の操作を持つ支出があれば拒否する。

### 8. 画面

- 一覧 → 1件の詳細（内訳、履歴、操作）→ 訂正の画面とする。取消は詳細の確認dialogで行い、取消の画面を先に作る。操作のボタンは、できる人にだけ出す。
- 履歴は、種別、操作した人、日時、理由、変わった項目名を常に出し、各版の全内容は開くと出す。詳細からは、来た一覧のページへ戻す（[Owner承認 2026-12-31](https://github.com/takeshi-arihori/kakei_app/issues/424#issuecomment-8242297908)）。
- 取消のボタンは、いまの内容の直後に置く。理由の欄は「理由を書く」を開くと出す。結果が出た後は詳細に留まり、案内を出して最新に読み直す（[Owner承認 2027-01-01](https://github.com/takeshi-arihori/kakei_app/issues/424#issuecomment-8269793364)）。
- 訂正で先に変更されていたとき、または結果が分からないままやめたときは、訂正の画面に留まり、入力欄を最新の内容に入れ替える。送った内容は、最新と違う項目だけを控えとして示す。退出した人の負担額が変わりうるときは、対象の人といまの負担額を訂正のボタンの直前に示す。成功した後は完了を示し、詳細へは利用者が移る（[Owner承認 2027-01-01](https://github.com/takeshi-arihori/kakei_app/issues/424#issuecomment-8275291138)）。

### 9. 後のGateへ残すこと

- 精算を公開する前に、同じTransactionで精算中かを確かめる条件を、訂正と取消へ足す。必須条件とする。却下後・解放後の扱いも、そのとき決める。
- 取り消した支出をGroup終了の判定・月次集計・CSVでどう扱うかは、それぞれを公開する前に決める。
- Security auditとRate limitは足さない。Production Gateで必ず再評価する。

### 10. 変更・追補するAccepted Decision

| 対象 | 変更 |
| --- | --- |
| 公開契約 §1 | 対象外としていた訂正・取消と、詳細の操作を足す（Amends） |
| 公開契約 §2 | 再参加した人の以前の番号を、APIと画面が本人と結び付けないことは変えない。履歴の操作者からの推定は受け入れる（Amends） |
| 公開契約 §4 | 一覧の項目へ`status`と`isCorrected`を足す（Amends）。§6の登録画面の規約は変えない |
| 整合性と保護保存 §1 | 変更用と詳細用の在籍確認を足す（Amends） |
| 整合性と保護保存 §3・§5 | schema版2と、1つの支出に複数の操作の記録を足す（Amends） |
| 開発Compositionへの接続 Decision 2 | Migrationへ0016を足す。鍵の用途とPoolは増やさない（Amends） |
| #304 §5 | `CONFLICT`の条件へ、取消済みと訂正の上限を足す（Amends） |
| #152 | 精算に選んでいない手入力支出の訂正・取消を決める。精算の予約は未決のまま（Supplements） |
| #293 | 詳細のネストListを足すが、§6の理由でCost分析は不要とする（Supplements） |

- #55 §3はSchema版の追加を許す形式なので変えない。#73も変えない。操作できるのはActiveのGroupだけで、Group行のLockで終了の開始との順序が決まる。

## Alternatives

| 論点 | 不採用案 | 理由 |
| --- | --- | --- |
| 履歴の操作者 | 登録者かOwnerかの役割だけを出す | Ownerが、推定できる帰結の説明を受けたうえで番号を出すことを選んだ |
| 割合の対象者 | 訂正で追加・除外できる | 登録時の参加者を固定する確定Ruleに反する |
| 取消 | 取り消した支出を一覧から消す、または元に戻せる | 誰が何を消したかを確かめられない。状態の遷移と競合が増える |
| 訂正の入力 | 変えた項目だけを送る | 省略と「内容なし」を区別する規約が要り、見ていた内容との対応も曖昧になる |
| 保存 | 履歴を別の表の行にする、全支出を新しい形式へ書き換える | 平文の結び付きやMigrationの範囲が増える |
| 精算との境界 | 予約の列や仮のPortを先に作る | 精算の予約は未決で、使わない契約を固定してしまう |

## Consequences

- 登録者とOwnerは、精算の前に誤りと二重登録を片付けられ、参加者は変更の経緯を確かめられる。

残Risk:

- 誤って書いた「内容」は、訂正・取消の後も履歴に残り、参加者全員が見られる。
- 精算を足すTaskが§9の確認を忘れると、精算中の支出を変えられる。
- 退出した人の負担額が、本人の知らないまま変わりうる。
- 誤って取り消した支出は、その後に退出した人を含めて登録し直せない。
- 履歴の操作者の番号から、登録者と、再参加した人の以前の番号を推定できることがある（§4）。
- 一覧でも履歴を含む暗号文を復号するので、訂正の多い支出が並ぶと処理量が増える（20件、1件52版が上限）。
- 平文の版と再送の記録の数から、変更の回数が分かる。

## Implementation

Taskと依存関係の一覧は、Epic [#424](https://github.com/takeshi-arihori/kakei_app/issues/424)を正本とする。

- §1〜§4の業務Rule: #425（[契約](../domain/manual-expense-pre-settlement-revision-contract.md)）
- §5・§6の在籍確認: #426。判定順とPort: #427。競合と再送: #429・#430
- §7: #428（保存形式）、#429（Migration）、#430（保存）、#431（読取）
- §6の公開: #432。開発Composition: #433。§8: #434〜#436

## Review Trigger

- 精算、Group終了、月次集計、CSVを公開するとき（§9）
- 却下後・解放後の訂正や、Receipt由来の支出の変更を公開するとき
- 訂正の上限、または履歴で見せる範囲を変えるとき
- 通常mainまたはProductionで有効にするとき（Security audit、Rate limit）
