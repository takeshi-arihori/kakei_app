# 精算の申請と承認

- Status: Accepted（業務Rule、公開契約、確定と保存の方式。実装は#452〜#469。通常main・Production有効化は別Gate）
- Owner: Project Owner（takeshi-arihori）
- 承認日: 2027-01-02
- Decision Check: 方針変更あり（新しい業務操作の契約を決め、既存のAccepted Decisionを一部変更・追補する）
- 承認記録: [Issue #451](https://github.com/takeshi-arihori/kakei_app/issues/451#issuecomment-8297462906)（Owner会話承認。判断2だけは推奨案と違う案、ほかは推奨案）。親Agentによる会話証跡の転記であり、Owner本人のGitHub操作は主張しない。承認の範囲内の具体化は[同Issue](https://github.com/takeshi-arihori/kakei_app/issues/451#issuecomment-8297481608)、D3 Planning Reviewは3回目で`pass`（[記録](https://github.com/takeshi-arihori/kakei_app/issues/451#issuecomment-8297482082)）
- Amends:
  - [Snapshot Revisionの保護と保持境界](snapshot-revision-security-and-retention.md)（#55 §2〜§6）
  - [精算前の手入力支出の訂正と取消](manual-expense-correction-and-cancellation.md)（§1・§4・§6・§7・§9）
  - [支出登録の整合性と保護保存](expense-registration-consistency-and-protection.md)（§1・§3）
  - [手入力支出の登録と一覧の公開契約](manual-expense-public-contract.md)（§4）
  - [使い捨て開発Compositionへの支出の登録と一覧の接続](development-composition-expense-recording.md)（Decision 1・2）
  - [使い捨て開発CompositionへのGroup Managementと開発用Group鍵の追加](development-composition-group-management.md)（#307 Decision 1・2）
  - [使い捨て開発Compositionへの招待コードと招待保存の接続](development-composition-recipient-invitation.md)（#338 Decision 3・6）
  - [業務GraphQLの認証・CSRF・公開Errorの境界](business-graphql-authentication-boundary.md)（#304 §5）
- Supplements: [支出・精算の集約と予約の原子的確定境界](expense-settlement-consistency-boundary.md)（#152）、[GraphQL入口の制限](graphql-entry-hardening.md)（#293）、[Group終了の整合性と保持期限境界](group-close-consistency-and-retention-boundary.md)（#73）
- Related: [Webの画面実装パターン](web-screen-implementation-patterns.md)（#342）。変えない
- 実装: [Implementation](#implementation)。Epic [#451](https://github.com/takeshi-arihori/kakei_app/issues/451)

略称: ER = Expense Recording、GM = Group Management、SE = Settlement。Case = 精算1件。

## Context

- 参加者は支出を登録・訂正・取消できるが、だれがだれにいくら払えばよいかを計算し、全員で合意する手段がない。SEにはDomainの内部Ruleだけがある。
- #152は、具体Port、Lock順、冪等契約、保護Recordを未決としていた。精算前の訂正と取消のADRは、精算を公開する前に「精算中か」を確かめることと、解放後の扱いを決めることを必須としていた。

## Decision

### 1. 精算中の支出

- 精算中と精算済みの支出は、訂正も取消もできない。支出の一覧と詳細に「精算中」「精算済み」を出し、訂正・取消のボタンを出さない。
- 支出の履歴に「精算の対象になった」「精算から外れた」「精算が終わった」を日時だけで残す。申請した人は出さない。申請と同時に完了する場合は「精算が終わった」だけを残す。
- 申請と訂正・取消が同時に起きたら、先に確定した方だけが成立する。負けた側は最新を読み直す。

### 2. 承認

- 同時に承認したら、先に確定した1人だけを成立させる。後の人は、画面を読み直してもう一度押す。

### 3. 却下と取り下げ

- 却下されても、支出は「精算中」のまま残る。自動では戻さない。
- 申請した人か現在のOwnerが取り下げると、対象の支出が全部「未精算」に戻る。直してから、新しい精算として申請する。
- 取り下げの記録には、操作した人と、そのときOwnerだったかを残す。操作できるかは「いまのOwnerか」という事実だけで判定し、Ownerの主体参照をContextの間で渡さない。

### 4. 未精算に戻った支出

- ふつうの未精算と同じに扱う。全項目の訂正と取消ができ、理由は任意、訂正は通算50回まで。できる人は登録者本人と現在のOwner。
- 取り下げた精算には、当時の発生日・内容・金額・負担と、固定した支出の版が残る。

### 5. 理由

- 却下と取り下げの理由は必須で、200文字（code point）まで。文字の条件は支出の「内容」と同じにする。その精算を見られる人全員に見せる。

### 6. 見える範囲

- 精算の中身を見られるのは、関係者（申請者、必要承認者、送金する人・受け取る人、対象の支出の実支払者か負担がある人）と現在のOwnerだけとする（#55のRuleを変えない）。
- ほかの参加者には、支出の「精算中」だけを見せる。精算の一覧に出さず、件数も知らせない。URLを開いても見つからない扱いにする。

### 7. 件数と選び方

- 1回の精算は支出100件、合計2,147,483,647円まで。
- 未精算の支出だけを、登録の古い順に100件まで1画面に並べ、未選択から始める。「表示中をすべて選ぶ」を置く。選択はページをまたがない。
- 選んだ後に、残高・送金案・承認が必要な人を確かめてから申請する。

### 8. 確定の手順

- SEが1つのTransactionを持つ。その中で、GMには読取だけを、ERには支出の表の読み書きだけを任せる。ERはcommitとrollbackをできない。型は共有せず、それぞれが宣言し、Compositionがつなぐ。
- Lock順は常に「Group → 精算 → 支出」とする。複数の支出はIDの昇順に固定する。
- 同じ操作の再送は1回だけ成立する。Group単位のlocatorの主キーで、1件だけを確定させる。

申請の判定順:

1. 入力を検査する（ID形式、1〜100件、重複なし、版の範囲）。
2. SEがTransactionを開き、再送を照合する。成功記録があれば、同じ内容は`settlementId`、違う内容は`OPERATION_MISMATCH`を返す。
3. GMの操作用の在籍確認を1回呼ぶ。返るのは、操作者の`participantId`・`joinOrder`、現在のOwnerか、GroupがActiveかだけ。
4. 確認できたら、ERへ選んだ支出の固定と読取を頼む。
5. 再送をもう一度照合する。
6. 在籍と支出の有無（`NOT_FOUND`）→ 版と選べる状態（`CONFLICT`）→ 合計の上限（`INVALID_INPUT`）の順に確かめ、Domainで残高・送金案・必要承認者を作る。
7. 精算、最初のRevision、支出の状態、成功記録を同じcommitで確定する。全員0円で承認が足りていれば、支出を「精算済み」にする。

承認・却下・取り下げの判定順: 再送の照合 → 在籍確認 → 精算の行の固定 → 再照合 → 見える範囲と資格（`NOT_FOUND`）→ 版と状態（`CONFLICT`）→ Domain → 支出の固定（取り下げと、0円での完了だけ）→ 保存。支出が期待した状態でなければ障害とし、競合にしない。

- 確認画面と申請は、同じ支出と同じ版を送る。版が一致すれば内容は同じなので、計算結果は照合しない。
- 結果不明の間は、#342の共通規約どおり「やめて最新を確認する」を選べる。支出が精算中になるので、同じ支出で二重に申請されない。

### 9. 保存と平文

- 支出ごとの「精算に選べるか（はい／いいえ）」だけを平文に足す。精算中か取消済みか等は区別しない。復号した状態と照合し、違えばfail-closedとする。
- 金額、送金先、承認、理由、支出と精算の対応は暗号化する。SEの平文は、Group・精算・RevisionのID、ordinal、集約の版、暗号の技術項目、作成時刻、Digestと鍵の版だけとする。
- SEは、可変の精算（record kindを新設し、集約の版を使う。状態・判断・取り下げ）、不変のRevision（既存の`snapshot-revision`）、再送のlocator（Group単位の用途鍵2つ）を保存する。精算の状態は、Revisionと判断の履歴をDomainで再生した結果と照合し、違えばfail-closedとする。
- 支払と取消の状態を持つ精算は、この形式では保存も復元もしない。
- ERは、精算の出来事を1件でも持つ支出だけをschema版3で保存する。出来事は版・種別・時刻・精算のIDだけを持ち、支出の内容を重ねて保存しない。
- Migration 0017（ER）は、列と、未精算を古い順に読む索引を足す。平文から取消済みを見分けられないので、変更済みの支出が1件でもあればUpを拒否する。Migration 0018（SE）は3表を作り、他Contextの表へFKを張らない。番号の先後が入れ替わる場合は、着手時に付け直す。
- 保持期限はGroupと同じ。

### 10. Security audit

- 今回は、読取にも操作にも付けない。Productionで有効にする前に必ず決め直す。

### 11. 全員が承認した後

- 「承認済み・支払待ち」と送金の一覧を出し、支払の報告と受取の確認はまだ記録できないことを添える。
- 承認の前に、全員が承認すると取り下げも支出の訂正もできなくなることを知らせる。
- 全員0円なら「精算済み（送金なし）」とし、その場で完了する。

### 12. 進め方

- 1つのEpicで進める。Taskは18件とする（このADRの記録を2027-01-02に別Taskへ分け、19件になった）。

### 13. 回数の上限

- 1つの支出が精算の対象になれるのは50回まで。50回目の精算を取り下げた支出は選べなくなり、取り消してから登録し直す。訂正と取消は、この上限では止めない。
- 支出の履歴は最大152版（登録1、訂正50、取消1、精算の出来事100）になる。

### 14. 一覧の読み方

- 精算の新しい順に、最大20件を返す。1回に調べる精算は100件までとする。見られる精算が20件に足りなければ、見つかった分だけを出し、「さらに読み込む」で続きを調べる。
- 20件未満で続きがあるときに、見られない精算があると推測できることを受け入れる。件数は知らせない。
- 続きの位置は、見られない精算のIDになることがある。IDは乱数で、開いても見つからない扱いになる。

### 15. 参照のLock

- 見てよいかの判定が終わるまで、Groupの情報を固定する。応答のSerializeまでは持たない。判定と応答の間にOwnerが代わっても、判定の時点で正しかった内容を返す。

### 16. 後のGateへ残すこと

- 退出した人・再参加した人の精算の参照と承認は、退出を公開する前に決める。関係者が4人を超える場合の送金案の計算時間も、そのとき確かめる。退出を公開するまで関係者は最大4人なので、計算に上限を足さない。
- 却下後に同じ精算を直して再申請すること、支払の記録、支払開始前の取消は、それぞれのEpicで決める。
- Security auditとRate limitは、Production Gateで決める。

### 17. 公開契約

```graphql
type Mutation {
  requestSettlement(input: RequestSettlementInput!): RequestSettlementResult!
  approveSettlement(input: ApproveSettlementInput!): ApproveSettlementResult!
  rejectSettlement(input: RejectSettlementInput!): RejectSettlementResult!
  withdrawSettlement(input: WithdrawSettlementInput!): WithdrawSettlementResult!
}
type Query {
  settleableExpenses(groupId: ID!, after: ID): GroupExpenseList! # 登録の古い順、100件
  settlementPreview(groupId: ID!, expenses: [SettlementExpenseInput!]!): SettlementPreview!
  settlements(groupId: ID!, after: ID): SettlementList! # 申請の新しい順、最大20件
  settlement(groupId: ID!, settlementId: ID!): SettlementDetail!
}
input SettlementExpenseInput { expenseId: ID! expectedVersion: Int! }
input RequestSettlementInput { groupId: ID! operationId: ID! expenses: [SettlementExpenseInput!]! }
input ApproveSettlementInput { groupId: ID! settlementId: ID! operationId: ID! expectedVersion: Int! }
input RejectSettlementInput { groupId: ID! settlementId: ID! operationId: ID! expectedVersion: Int! reason: String! }
input WithdrawSettlementInput { groupId: ID! settlementId: ID! operationId: ID! expectedVersion: Int! reason: String! }
# 4つのResultは { settlementId: ID! }

enum SettlementStatus { AWAITING_APPROVAL REJECTED WITHDRAWN PAYMENT_PENDING COMPLETED }
type SettlementParticipant { participantId: ID! joinOrder: Int! }
type SettlementBalance { participant: SettlementParticipant! amount: Int! } # 正は受取、負は支払
type SettlementTransfer { payer: SettlementParticipant! payee: SettlementParticipant! amount: Int! }
type SettlementPreview {
  totalAmount: Int! balances: [SettlementBalance!]! transfers: [SettlementTransfer!]!
  requiredApprovers: [SettlementParticipant!]!
}
type SettlementList { items: [SettlementSummary!]! nextCursor: ID } # 続きがなければnull
type SettlementSummary {
  settlementId: ID! status: SettlementStatus! requestedAt: String! requester: SettlementParticipant!
  expenseCount: Int! totalAmount: Int! viewerCanDecide: Boolean!
}
type SettlementDetail {
  settlementId: ID! version: Int! status: SettlementStatus!
  requestedAt: String! requester: SettlementParticipant! totalAmount: Int!
  expenses: [SettlementExpense!]! balances: [SettlementBalance!]! transfers: [SettlementTransfer!]!
  approvals: [SettlementApproval!]! # 必要承認者ごとに1件、参加順
  withdrawal: SettlementWithdrawal completedAt: String
  viewerCanDecide: Boolean! viewerCanWithdraw: Boolean!
}
type SettlementExpense {
  expenseId: ID! occurredOn: String! amount: Int! description: String
  payer: SettlementParticipant! allocations: [SettlementAllocation!]!
}
type SettlementAllocation { participant: SettlementParticipant! percentage: Int! burden: Int! }
enum SettlementDecision { PENDING APPROVED REJECTED }
type SettlementApproval { participant: SettlementParticipant! decision: SettlementDecision! decidedAt: String reason: String }
type SettlementWithdrawal { actor: SettlementParticipant! withdrawnAt: String! reason: String! }

enum ExpenseSettlementStatus { UNSETTLED IN_SETTLEMENT SETTLED }
# GroupExpenseItemへ version: Int! と settlementStatus: ExpenseSettlementStatus! を足す
# ExpenseRevisionKindへ SETTLEMENT_STARTED SETTLEMENT_RELEASED SETTLEMENT_COMPLETED を足す（actorはnull）
```

| code | 条件 |
| --- | --- |
| `INVALID_INPUT` | 入力条件の違反、合計の上限超過、`after`がそのGroupの精算・支出でない |
| `NOT_FOUND` | 見られないGroup・精算、Active以外での操作、そのGroupにない支出、操作する資格がない。区別しない |
| `CONFLICT` | 精算の版の不一致、いまの状態でできない操作、選んだ支出の版の不一致・取消済み・精算中・精算済み・50回の上限。支出の訂正・取消では、精算中・精算済み |
| `OPERATION_MISMATCH` | 同じ`operationId`で、操作・対象・内容が違う |

- `settleableExpenses`と`settlementPreview`は、ActiveなGroupのActive参加者だけが使える。支出の一覧と同じく、全員の支出を選べる。
- 精算の参照は、支出と同じく、Closingでは参照だけを許し、Archivedでは終了時のOwnerだけに許す。
- 選択の深さは最大5。1 Requestの処理量は、支出の選択・確認・申請が支出100件、精算の一覧が精算100件、精算の詳細が精算1件（支出100件まで）、支出の詳細が1件（152版まで）に収まるので、#293のCost分析は不要とする。

画面は、一覧 `/groups/[groupId]/settlements`、選択から申請まで `/settlements/new`、詳細 `/settlements/[settlementId]`とする。承認・却下・取り下げは詳細の確認dialogで行い、ボタンはできる人にだけ出す。自分が必要承認者なら、申請が自分の承認になることを申請の前に知らせる。

### 18. 変更・追補するAccepted Decision

| 対象 | 変更 |
| --- | --- |
| #55 §2・§3 | SEの可変の精算のrecord kindと集約の版、ERの平文1項目（§9）を足す（Amends） |
| #55 §4 | 借用した読取で在籍を確かめ、Lockは判定が終わるまで持つ（§8・§15）。参照できる人の範囲は変えない（Amends） |
| #55 §5 | 精算の参照と操作にSecurity auditを付けない例外を置く。Production Gateで決め直す（§10。Amends） |
| #55 §6 | SEの再送のlocatorを足す（Amends） |
| 訂正と取消 §1 | 対象に、取り下げで未精算に戻った支出を含める（Amends） |
| 訂正と取消 §4・§6 | 履歴に精算の出来事を足し、最大52版を152版へ変える。`CONFLICT`の条件と一覧の項目を足す（Amends） |
| 訂正と取消 §7 | schema版3を足す（Amends） |
| 訂正と取消 §9 | 精算中かを確かめる条件と、解放後の扱いを決めた。却下後の同じ精算での訂正は、再申請のEpicへ残す（Amends） |
| 整合性と保護保存 §1・§3 | 自分の表の書込みを含む能力の貸出しと、平文1項目を足す（Amends） |
| 公開契約 §4 | 支出の一覧の項目へ`version`と`settlementStatus`を足す（Amends） |
| 開発Compositionへの支出の接続 Decision 1・2 | SEの鍵の用途2つとDEK、Migration 0017・0018とその非空検査を足す（Amends） |
| #307 Decision 1・2 | 許可Listへ精算の鍵を、Migrationの一覧へ0017・0018を足す（Amends） |
| #338 Decision 3・6 | Migrationと非空検査、後続の注入に精算を足す（Amends） |
| #304 §5 | `CONFLICT`の条件へ§17の条件を足す（Amends） |
| #152 | 申請・承認・却下・取り下げの具体Port、Lock順、冪等契約、保護Recordを決める（Supplements） |
| #293 | §17の理由でCost分析は不要とする（Supplements） |
| #73 | 業務操作の中で、読取と自分の表の書込みを貸し借りする。Close fenceは変えない（Supplements） |

## Alternatives

| 論点 | 不採用案 | 理由 |
| --- | --- | --- |
| 同時の承認（§2） | 両方とも成立させる（推奨案） | Ownerが、先に確定した1人だけを成立させる案を選んだ |
| 却下の後（§3） | 却下と同時に支出を未精算へ戻す | Ownerが、申請した人か現在のOwnerが取り下げて戻す案を選んだ |
| 確定の手順（§8） | Contextごとに別々に確定する | 精算と支出の一方だけが確定した状態が生じ、#152に反する |
| 平文（§9） | 精算中・取消済み等の状態をそのまま平文にする | Ownerが、選べるかだけを平文に足す案を選んだ。選べる支出を探すには、それで足りる |
| 参照のLock（§15） | 応答のSerializeまで持つ（#55 §4のまま） | Ownerが、判定が終わるまで持つ案を選んだ。判定の時点で正しかった内容を返せば足りる |
| 精算の出来事の保存（§9） | 出来事ごとに支出の内容を保存する | 直前の版から補えるので要らない |

## Consequences

- 参加者は、だれがだれにいくら払えばよいかを計算し、必要な人全員で合意できる。

残Risk:

- 精算の版、件数、作成時刻、支出の「選べるか」から、精算の時期と、同時に選ばれた支出の組を推測できる。
- 支出の履歴から、関係のない参加者も精算があったことと時期を知る。中身・申請者・精算のIDは分からない。
- 見られない精算が直近100件のうち80件を超える人には、一覧の件数と続きの有無から、見られない精算があると分かる。
- 精算の対象になった回数が50回に達した支出は、取り消して登録し直すまで精算できない。
- 全員が承認した精算は、支払・取消のEpicまで終わらせられず、対象の支出も固定されたままになる。
- 必要な承認者が応答しないと、取り下げるまで支出が止まる。
- ほぼ同時に承認すると、後の人はもう一度押す必要がある。
- 100件の申請は、暗号処理の間、接続とLockを持つ。#461で申請、#457で選べる支出、#462で一覧の時間を測り、Lock待ちの上限（2秒）に収まらなければ、件数の上限をOwnerと決め直す。
- 誤って書いた却下・取り下げの理由は消せない。
- 読取と操作のSecurity auditがないので、Productionで有効にするまでに決め直さないと、だれが精算を見たかを後から確かめられない。

## Implementation

Taskと依存関係の一覧は、Epic [#451](https://github.com/takeshi-arihori/kakei_app/issues/451)を正本とする。

- このADRと、承認済みRuleの文書: #470（2027-01-02に利用者が#452から分けると決定）
- 精算のDomain: #452。支出のDomain: #453。在籍確認: #454
- 支出の保存・固定・読取: #455〜#457
- 精算のUse Case・保存・読取: #458〜#462
- 公開と開発Composition: #463〜#465。画面: #466〜#469

## Review Trigger

- 支払、再申請、支払開始前の取消を公開するとき
- 退出、Owner譲渡、Group終了を公開するとき（§16）
- Receipt由来の支出を精算の対象にするとき
- 件数・合計・回数の上限、または見える範囲を変えるとき
- 通常mainまたはProductionで有効にするとき（Security audit、Rate limit）
