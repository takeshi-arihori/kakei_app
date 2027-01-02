# 手入力支出の登録と一覧の公開契約

- Status: Accepted（公開契約。実装は#381〜#391。通常main・Production有効化は別Gate）
- Owner: Project Owner（takeshi-arihori）
- 承認日: 2026-12-25
- Decision Check: 方針変更あり（新しい業務操作の公開契約を決め、既存のAccepted Decisionを一部変更・追補する）
- 承認記録: [Issue #380](https://github.com/takeshi-arihori/kakei_app/issues/380#issuecomment-8050010123)（Owner会話承認「すべて推奨案で承認」と、補足9件の「受け入れて保存」）、[同、内容の文字の条件](https://github.com/takeshi-arihori/kakei_app/issues/380#issuecomment-8057699927)（Owner会話承認「推奨案で進める」）、[同、Active参加者の一覧の項目名・並び・Archivedの内容](https://github.com/takeshi-arihori/kakei_app/issues/380#issuecomment-8120930810)（2026-12-27、#387。Owner会話承認「推奨案で進める」）、[同、再参加した人の過去の支出の表示と続きの見せ方](https://github.com/takeshi-arihori/kakei_app/issues/380#issuecomment-8134765735)（2026-12-28、#390。Owner会話承認、推奨案を選択）、[同、登録画面の初期値・離脱の警告・ログイン切れの扱い](https://github.com/takeshi-arihori/kakei_app/issues/380#issuecomment-8138069398)（2026-12-28、#391。Owner会話承認、推奨案を選択）。親Agentによる会話証跡の転記であり、Owner本人のGitHub操作は主張しない。D3 Planning Reviewは上限に達した後、Ownerが残Findingを残Riskとして受け入れて保存した（[記録](https://github.com/takeshi-arihori/kakei_app/issues/380#issuecomment-8050010594)）
- Amends:
  - [Group概要の読取とOwnerによる招待の確認・取消の公開契約](group-overview-and-owner-invitation-cancel-contract.md)（#331 §1、§11のGO-INV-3）
  - [業務GraphQLの認証・CSRF・公開Errorの境界](business-graphql-authentication-boundary.md)（#304 §5の`CONFLICT`の条件）
  - [Webの画面実装パターンと共通化の時機](web-screen-implementation-patterns.md)（#342の規約4のうち、結果不明の間のCancelと、未認証のときの移動）
- Amended By: [精算前の手入力支出の訂正と取消](manual-expense-correction-and-cancellation.md)（#424、2026-12-29。§1: 訂正・取消と1件の詳細を足す。§2: 履歴の操作者の番号から、登録者と、再参加した人の以前の番号を推定できることがあるのを受け入れる。§4: 一覧の項目へ状態と訂正の有無を足す）、[精算の申請と承認](settlement-request-and-approval.md)（#451、2027-01-02。§4: 一覧の項目へ、版と精算の状態を足す）
- Supplements: [GraphQL入口の制限](graphql-entry-hardening.md)（#293。Review TriggerのCost分析の判定）
- Related: [支出登録の整合性と保護保存](expense-registration-consistency-and-protection.md)（保存、在籍確認、再送の照合の方式）、[支出・精算の集約と予約の原子的確定境界](expense-settlement-consistency-boundary.md)（#152）、[Snapshot Revisionの保護と保持境界](snapshot-revision-security-and-retention.md)（ADR #55）、[Group作成と自分のGroup一覧の公開契約](group-create-and-my-group-list-contract.md)（#305）
- 実装: [#381](https://github.com/takeshi-arihori/kakei_app/issues/381)（このADRを同梱。内容の値）、後続は[Implementation](#implementation)。Epic [#380](https://github.com/takeshi-arihori/kakei_app/issues/380)

## Context

- Groupを作れても、参加者は支出を記録できない。Expense RecordingはDomainだけがあり、公開する操作がない。
- 実支払者と割合を入力するには、参加者を見分ける情報が要る。Group概要は人数だけを返し、参加者の識別子を返さない（#331 GO-INV-3）。製品に表示名はない。
- 支出に「何の支出か」を表す項目がない。
- 支出の閲覧範囲と並びが決まっていない。ADR #55 §4のSnapshot参照Policyは、支出一覧の認可に流用できない。
- #342は、金額を記録するMutationで「結果不明の間のCancel」による重複のRiskを受け入れるかを、改めて判断するとしていた。

保存、Context間の在籍確認、再送の照合の方式は、[支出登録の整合性と保護保存](expense-registration-consistency-and-protection.md)が定める。このADRは、利用者とClientから見える契約だけを定める。

## Decision

### 1. 範囲

- 公開するのは、手入力支出の登録と一覧だけとする。1件の内訳（割合・負担額）は一覧の行に含め、詳細の操作は作らない。
- 訂正・取消は対象外とし、精算を公開する前に決める。それまで、誤って登録した支出は直せず消せない。

### 2. 参加者の表示

- 参加した順の「参加者N」に「あなた」「Owner」を添えて表示する。表示名やGoogleの氏名は使わない。
- `GroupOverview`へ、Active参加者の一覧（`participantId`、`joinOrder`、`isMe`、`isOwner`）を足す。Actorの識別子は返さない。

```graphql
type GroupOverview { activeParticipants: [GroupActiveParticipant!]! } # 追加するFieldだけを示す
type GroupActiveParticipant { participantId: ID! joinOrder: Int! isMe: Boolean! isOwner: Boolean! }
```

- 並びは`joinOrder`の昇順とする。
- Archivedでは、終了した時点のActive参加者を返し、`isOwner`は`ownerAtArchive`の1件をtrueにする。見られるのは、ほかの項目と同じく`ownerAtArchive`だけとする。
- 支出の一覧では、登録時の参加者番号のまま表示し、いま参加していない番号に「退出済み」を添える。`participantId`が一致するActive参加者にだけ「あなた」「Owner」を添える。
- 退出して再参加した人の以前の番号は、本人と結び付けない。該当する支出があるページでは、再参加で新しい番号になることを1文で説明する。

### 3. 支出の内容

- 任意の「内容」を1つ持てる。暗号化して保存する。
- 長さはUnicodeのcode pointで1〜50とする。結合絵文字は、構成するcode pointの数だけ数える。
- 前後に空白がある値と空白だけの値を拒否する。Serverは空白を削らない。Webが送信前に前後の空白を除き、空なら内容なしとして送る。
- 制御文字（U+0000〜001F、U+007F〜009F）、行・段落区切り（U+2028、U+2029）、対になっていないサロゲートを拒否する。絵文字の結合に使うゼロ幅文字などは許す。
- 正規化しない。入力された文字列のまま保存し、再送の同一判定にもそのまま使う。

### 4. 操作契約

```graphql
type Mutation { registerExpense(input: RegisterExpenseInput!): RegisterExpenseResult! }
type Query { groupExpenses(groupId: ID!, after: ID): GroupExpenseList! }

input RegisterExpenseInput {
  groupId: ID!
  operationId: ID!
  occurredOn: String! # YYYY-MM-DD
  amount: Int! # 円
  description: String
  payerParticipantId: ID!
  allocations: [ExpenseAllocationInput!]!
}
input ExpenseAllocationInput { participantId: ID! percentage: Int! }
type RegisterExpenseResult { expenseId: ID! }

type GroupExpenseList { items: [GroupExpenseItem!]! hasMore: Boolean! }
type GroupExpenseItem {
  expenseId: ID!
  occurredOn: String!
  registeredAt: String!
  amount: Int!
  description: String
  payer: ExpenseParticipant!
  allocations: [ExpenseAllocation!]!
}
type ExpenseParticipant { participantId: ID! joinOrder: Int! }
type ExpenseAllocation { participant: ExpenseParticipant! percentage: Int! burden: Int! }
```

登録:

- 金額は1〜2,147,483,647円、発生日は実在する日付でAsia/Tokyoの今日までとする。Domainは0円を許す（Receipt由来の支出で使う）ので、手入力の下限はApplicationで検査する。
- 実支払者はActive参加者なら誰でもよい。登録者本人に限らない。
- 割合の対象は、確認時点のActive参加者全員と一致させる。0%も明示する。
- `operationId`はUUIDv4で、意図ごとに作る。同じ内容の再送は同じ`expenseId`を返す。

一覧:

- Group概要と同じ人が見られる。Active参加者は、自分の参加前の分も含む全支出を見る。ArchivedのGroupは`ownerAtArchive`だけが見られる。退出した人は見られない。
- 登録の新しい順（同時刻は`expenseId`の昇順）に20件ずつ返す。続きは、`after`に最後の`expenseId`を渡して読む。
- 閲覧の可否を、`after`の照合より先に確かめる。閲覧できない人に`after`の有無を区別させないためである。
- `payer`と`allocations`の参加者は、支出に保存した登録時の値から作る。

### 5. 公開Error

| code | 登録 | 一覧 |
| --- | --- | --- |
| `INVALID_REQUEST` | GraphQL `Int`の範囲外 | 共通の条件だけ |
| `INVALID_INPUT` | §3・§4の入力条件の違反 | `groupId`・`after`の形式違反、`after`がそのGroupの支出でない |
| `NOT_FOUND` | 不在、非在籍、退出済み、Active以外のGroup（区別しない） | 閲覧できないGroup（理由を区別しない） |
| `CONFLICT` | 割合の対象が、確認時点の参加者の集合と違う | 使わない |
| `OPERATION_MISMATCH` | 同じ`operationId`で内容が違う | 使わない |

- 未認証、CSRF、障害は#304 §5の共通の条件に従う。
- Rate limitは足さない（#304 §6のとおりProduction Gateで決める）。

### 6. 結果不明の間の画面

- 支出の登録では、結果不明の間にCancelを出さず、同じ`operationId`の再試行だけを出す。重複しても、利用者が消せないためである。
- 画面を離れようとしたら警告し、登録済みの可能性があるので一覧で確認するよう案内する。警告はBrowserの確認（`beforeunload`）で、画面内のLink、再読込、Tabを閉じる操作、「戻る」に出す。「戻る」でも出すため、登録画面との行き来は画面全体の読込みにする。
- 結果不明の間に未認証と分かったら、ログイン画面へ移さず画面に留まる。別のTabで同じアカウントにログインしてからの再試行を案内する。移ると操作IDを失い、登録できたか確かめられなくなるためである。結果不明でなければ、#342の規約4のとおりログイン画面へ移す。
- 送るたびに、CSRF Tokenを得た後、画面を開いた本人（`isMe`の`participantId`）のままかを確かめ、違うか確かめられなければ送らない。再送の照合は本人ごとなので、別の利用者の再試行は新しい支出になるためである。
- #342の規約4のうち、ほかの規定（操作IDの寿命、入力の固定など）はそのまま適用する。ほかのMutationのCancelも変えない。

### 7. 画面の配置

- `/groups/[groupId]/expenses`を一覧、`/groups/[groupId]/expenses/new`を登録画面とする。Group概要から一覧へLinkする。
- 一覧の続きは、ページを切り替えて見せる。位置（`after`）はURLに持ち、戻る・再読込で同じ位置を開けるようにする。続きを取得できないときは、再試行と先頭へ戻るLinkを出す。
- 登録画面へのLinkは、ActiveのGroupの一覧にだけ出す。Active以外で登録画面を直接開いたら、登録できないことを示す。
- 登録画面の初期値は、発生日を今日、実支払者を本人とする。割合は1人なら100%、2人なら50%ずつとし、3人・4人は未選択とする。
- 登録に成功したら、同じ画面に完了を示し、一覧へのLinkと「続けて登録する」を出す。
- `CONFLICT`では最新の参加者を取り直し、割合だけを初期値へ戻す。実支払者は、最新の参加者にいれば残す。

### 8. AuditとCost分析

- 支出の登録と一覧に、Security auditを足さない。一覧は他の参加者の支払額と負担額を返すが、公開が開発Compositionに限られるためである。Production Security Gateで、登録と一覧の両方を必ず再評価する。
- #293のReview TriggerによるCost分析は不要とする。件数は20件に固定し、`allocations`は最大4件で追加のI/Oがなく、選択の深さは最大5に収まる。

### 9. 変更・追補するAccepted Decision

| 対象 | 変更 |
| --- | --- |
| #331 §1 | 「参加者一覧は含めない」を、Active参加者の一覧を返すように変える（Amends）。履歴・Close進捗は引き続き含めない |
| #331 §11のGO-INV-3 | 返さない識別子から、Active参加者の`participantId`を除く（Amends）。招待の宛先・発行者とActorの識別子は引き続き返さない |
| #304 §5 | `CONFLICT`の条件へ、確認時点の参加者の集合との不一致を足す（Amends） |
| #342の規約4 | 支出の登録では、結果不明の間にCancelを出さず、未認証でもログイン画面へ移さない（Amends） |
| #293 | 引数付きPaginationとネストListを足すが、§8の理由でCost分析は不要とする（Supplements） |

## Alternatives

| 論点 | 不採用案 | 理由 |
| --- | --- | --- |
| 範囲 | 訂正・取消も含める | 精算前の訂正の権限と対象が未決で、規模も増える |
| 参加者 | 表示名を先に入れる | 入力・保護・開示の設計が要り、別Epicになる |
| 参加者 | Googleの氏名を使う | 安定識別子だけを使う契約に反し、本名が他の参加者へ出る |
| 内容 | 項目を足さない | 一覧が日付・金額・実支払者だけになり、訂正もないので後から埋められない |
| 内容の長さ | 見た目の1文字ごとに数える | Unicodeの版で結果が変わりうる |
| 内容の空白 | Serverが削って保存する | Serverが入力を黙って変える |
| 結果不明 | Group作成と同じくCancelを許す | 重複した支出を消せない |
| 閲覧 | 自分が関与する支出だけを見せる | 割り勘の全体を確かめられない |
| 並び | 発生日の新しい順 | 発生日を平文にするか、毎回すべての支出を復号する必要がある |
| 画面 | 一覧の上のdialogで登録する | 入力項目が多く、Mobileで扱いにくい |
| 再参加 | 番号だけを表示する | 再参加した本人に、以前の支出が「あなた」にならない理由が分からない |
| 再参加 | 以前の番号も本人と結び付ける | 公開契約の変更と、以前の参加を開示してよいかの設計が要る |
| 続き | 同じ画面の下に継ぎ足す | 再読込で位置が戻り、Browser側の状態管理が増える |

## Consequences

- 参加者は、Groupの支出を登録し、同じGroupの参加者と一覧で確かめられる。
- `description`はcode pointで数えるので、HTMLの`maxlength`（UTF-16の単位）だけでは同じ検査にならない。Webは同じ数え方で検査する。

残Risk:

- 訂正・取消がないまま、誤った登録が残る。
- 結果不明のまま画面を離れると、同じ支出が重複して登録されうる。警告では完全に防げない。MobileのBrowserなど、警告が出ない離れ方もある。
- 結果不明の間に本人がGroupを見られなくなると、再試行では登録できたか確かめられない。本人を確かめられないまま送ることによる重複を避ける側に倒した。
- 「参加者N」だけでは、誰のことか分かりにくい。
- 途中から参加した人も、参加前の支出を見られる。
- 再参加した人の過去の支出は前の参加者番号で表示され、「あなた」と結び付かない（§2）。
- 並行した登録ではcommitの順と登録時刻の順が入れ替わりうる。続きの取得中に登録された支出が、続きに出ないことがある。先頭から取り直せば出る。
- 内容には、見えない文字や書字方向を変える文字を入れられる。同じ見た目でも、文字の並びが違えば別の内容として扱う。

## Implementation

Taskと依存関係の一覧は、Epic [#380](https://github.com/takeshi-arihori/kakei_app/issues/380)を正本とする。このADRの内容と主なTaskの対応は次のとおり。

- §2: #387（公開）、#390・#391（表示）
- §3: #381（値と検査）、#398・#399（保護）、#391（送信前の処理）
- §4・§5: #384・#385（登録）、#386（一覧）、#388（GraphQL）
- §6・§7: #390（一覧の画面）、#391（登録の画面と`frontend.md`の同期）
- 開発Compositionへの接続は、[使い捨て開発Compositionへの支出の登録と一覧の接続](development-composition-expense-recording.md)（#389）で定める。

## Review Trigger

- 支出の訂正・取消、または精算の公開を設計するとき
- 表示名を導入するとき
- 一覧の件数を引数にするとき、または1件ごとのI/Oが増えるとき（Cost分析を再判定する）
- 通常mainまたはProductionで有効にするとき（Security audit、Rate limit）
