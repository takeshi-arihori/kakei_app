# Group概要の読取とOwnerによる招待の確認・取消の公開契約

- Status: Accepted（公開契約。実装は#358〜#362。通常main・Production有効化は別Gate）
- Owner: Project Owner（takeshi-arihori）
- 承認日: 2026-12-13
- Decision Check: 方針変更あり（新しい公開契約を決め、既存のAccepted Decisionを一部変更・追補する）
- 承認記録: [Issue #331](https://github.com/takeshi-arihori/kakei_app/issues/331#issuecomment-7664327388)（Owner会話承認「推奨どおりで」。論点1A〜7A、7A-1。親Agentによる会話証跡の転記であり、Owner本人のGitHub操作は主張しない）。D3 Planning Reviewは上限に達した後、Ownerが残Findingを残Riskとして受け入れて保存した（[記録](https://github.com/takeshi-arihori/kakei_app/issues/331#issuecomment-7664327659)）。残Findingの引継ぎ先は[Owner指定](https://github.com/takeshi-arihori/kakei_app/issues/331#issuecomment-7664378196)のとおり、このADRを同梱した#358で扱った
- Amends:
  - [Group作成と自分のGroup一覧の公開契約](group-create-and-my-group-list-contract.md)（#305 §5）
  - [招待コードと本人宛てInvitationの公開契約](recipient-invitation-public-contract.md)（#246 §2の「コード入力の結果」の項の文「Ownerの画面は成功後に`myGroups`を取り直す」、§4の第2項、§9、§11の第2項、Implementationの#340の依存）。#331本文のDecision節は対象を「§2の最後の文」としていたが、参照位置の誤りなので、Owner指定によりこの文に直した
- Amended By: [手入力支出の登録と一覧の公開契約](manual-expense-public-contract.md)（#380、2026-12-25。§1・GO-INV-3: Group概要でActive参加者の一覧を返す）
- Supplements: #305 §4（1件のGroup読取への適用）、#246 §6・§11の第1項・残Risk・Open Question、[Group Commandの本人性・認可・競合と再試行](group-management-command-authorization.md)（#36の版照合）、[招待コードのLifecycle・保護保存・原子的消費](invitation-code-lifecycle-and-protected-storage.md)（#233 R5の適用範囲）
- Related: [招待・再参加](group-invitation-and-rejoin.md)（#52。取消の業務Ruleは変えない）、[Snapshot Revisionの保護と保持境界](snapshot-revision-security-and-retention.md)（ADR #55 §4・§5）、[GraphQL入口の制限](graphql-entry-hardening.md)（#293）、[業務GraphQLの認証・CSRF・公開Errorの境界](business-graphql-authentication-boundary.md)（#304）、[Actor単位のGroup索引と存在非開示](group-actor-membership-index.md)（#306）、[Webの画面実装パターンと共通化の時機](web-screen-implementation-patterns.md)（#342。Review Triggerを§14で見直す。規約は変えない）、[使い捨て開発Compositionへの招待コードと招待保存の接続](development-composition-recipient-invitation.md)（#338）
- 実装: [#358](https://github.com/takeshi-arihori/kakei_app/issues/358)（このADRを同梱。Group概要のQuery Use Caseと読取Adapter）、後続は[Implementation](#implementation)の#359〜#362。Epic [#202](https://github.com/takeshi-arihori/kakei_app/issues/202)

## Context

- Ownerは、自分のGroupにどのPending招待があるかを確かめられない。コード入力（`createInvitationFromRecipientCode`）の結果が不明のまま再読込すると`operationId`を失い、次の入力はコードが消費済みなので`NOT_FOUND`に見える。招待ができたのかを確かめられない（#246のOpen Question）。
- 誤入力や意図しない相手への招待を、Owner側で取り消す公開経路がない（#246の残Risk）。内部Commandの`GroupCommandService.cancelInvitation`は、Actorを照合せずにGroupを復号し、版の不一致を`CONFLICT`で返すので、存在非開示（#304 §5、#36）とdecrypt 0（ADR #55 §4）に反し、公開経路に使えない。受諾にも同じ問題があり、#246 §5と#353が公開経路専用のUse Caseで解消した。
- Group単位の読取（Group概要、`/groups/[groupId]`）は#305 §5で予約しただけで、範囲・認可・Errorが決まっていない。
- この3点が揃わないと、招待機能をProductionで有効にできない（#246 §11、design-gates）。

## Decision

### 1. Group概要の範囲（1A）

- `myGroups`の1行と同じ7項目（`groupId`、`lifecycle`、`myRole`、`activeParticipantCount`、`createdAt`、`joinedAt`、`deleteEligibleAt`）＋`version`＋Owner向けPending招待一覧（§2）を返す。参加者一覧・履歴・Close進捗は含めない。
- 7項目の意味・導出は#305 §2と同じとする。`version`はGroupの`aggregate_version`（取消・コード入力の`expectedVersion`に使う値）である。

### 2. Owner向けPending招待一覧（2A）

- 概要のnullable field `pendingInvitations`に置く。GroupがActive、かつ閲覧者が現在Ownerのときだけ値を返し、それ以外は`null`とする（Errorにしない）。
- 項目は`invitationId`・`invitedAt`・`expiresAt`だけとする。
- `now < expiryAt`のPendingだけを、`invitedAt`の新しい順（同時刻は`invitationId`昇順）に最大20件と`hasMore`で返す。対象がなければ`items: []`・`hasMore: false`とする。
- 時刻はRFC 3339 UTC（ミリ秒）とする。ClockはUse Caseで候補を読んだ後に1回だけ読む。
- 照合番号は、Webが`invitationId`から作る（#246 §6の形式）。
- ネストListは1つのAggregateから作る最大20件で追加のI/Oがないので、#293のCost分析は不要とする。

### 3. 概要の認可・存在非開示・固定版（3A）

対象者は`myGroups`と同じ集合とする（#305 §3。Archived以外は自分がActive Participant、ArchivedはownerAtArchiveだけ）。1 Transaction（認証leaseの内側）で次の順に処理する。

1. `groupId`が小文字canonicalのUUIDv4でなければ`INVALID_INPUT`（I/Oなし）。
2. `group_actor_access_index`を、コード入力の`loadForInvitation`と同じGroup単位用途鍵のdigestで照会する。missなら復号せず`NOT_FOUND`。
3. hitなら`group_aggregate_record ... FOR SHARE`で版を固定し、同じTransactionで索引を再照合する。消えていれば復号せず`NOT_FOUND`（Alertしない）。
4. 復号し、固定版と一致することを確かめる（不一致は`SERVICE_UNAVAILABLE`）。
5. 対象者の述語で再認可する。索引行が残るのに否なら、Alert（`groupId`だけ）して`NOT_FOUND`。
6. Clockを1回読み、要約と一覧を作ってcommitする。

- 不在、非在籍、Left、自分宛てのPendingがあるだけの非在籍者、他GroupのIDは、同じcode・固定messageの`NOT_FOUND`とする（#304 §5）。処理時間の均一化は約束しない。
- 障害は全体を`SERVICE_UNAVAILABLE`にし、一部だけは返さない。

### 4. 招待取消（4A）

公開経路専用の新しいUse Caseを置く。内部の`GroupCommandService.cancelInvitation`は公開経路へ接続しない。

入力検査は本人性とCSRFの後、Use Caseの前に行う。`groupId`・`invitationId`・`operationId`は小文字canonicalのUUIDv4、`expectedVersion`は1以上で+1してもsafe integerとする。違反は`INVALID_INPUT`で、検索も書込もしない。fingerprintは内部Commandと共通の形とし、Actor内・全Command共通のnamespaceで再送とMismatchを判定する。

1 Transactionで次の順に処理する。

1. 成功再送を照合する。hitならその結果を返す。別内容・別actionは`OPERATION_MISMATCH`。現在の権限は問わない（#36）。
2. `group_actor_access_index`を照会する。missなら復号せず`NOT_FOUND`。
3. `FOR UPDATE`で版を固定し、同じTransactionで索引を再照合する。missなら成功再送を再照合し、無ければ復号せず`NOT_FOUND`。
4. 復号し、固定版を確かめる。
5. 期待版を照合する。不一致は`CONFLICT`（在籍者だけが受ける）。
6. Domainの`cancelInvitation`。`NOT_CURRENT_OWNER`・`GROUP_NOT_ACTIVE`・`INVITATION_NOT_FOUND`・`INVITATION_NOT_PENDING`（取消済み・受諾済み）・`INVITATION_EXPIRED`は`NOT_FOUND`。列挙しない拒否（`INVITATION_ACTION_BEFORE_CREATED`、`OWNER_MISSING`）とClock・保存の失敗は`SERVICE_UNAVAILABLE`。
7. State Writerで保存し、operation結果を同じcommitで記録する。宛先索引は同じWriterが置き換える（#334）。

- 結果は`groupId`と`invitationId`だけで、`version`は返さない（成功再送で古い版が返るため）。
- 結果不明（Portの`Unavailable`・例外、COMMIT結果不明を含む）では、同じoperationの保存成功を1回だけ照合する（#36、#353）。無ければ`SERVICE_UNAVAILABLE`。
- 効果: Invitationは`Cancelled`になり、Group版と`accessPolicyVersion`が進む。宛先の一覧から消え、宛先の受諾は`NOT_FOUND`になる。取消理由は入力しない。宛先側には「取消された」ことを表示しない（本人Pending一覧はPendingだけを返す射影。宛先からは、一覧から消えるか、受諾が`NOT_FOUND`になるだけ）。
- 宛先のActor・Profile・登録の有無・発行者の識別子を返さない（#246 §12）。取消は消費済みの招待コードを戻さない。#52、Domain、索引の形と書込を変えない。

### 5. Rate（5A）

概要と取消にRateを掛けない。#304 §6のとおりProduction Gateで決め、そのとき概要と取消を必ず対象に含める（Review Trigger）。公開Errorの`RATE_LIMITED`は使わない。

### 6. Security audit（6A）

概要の読取と取消に、ADR #55 §5のSecurity auditとGMの招待Auditを書かない。Requestごとの認証Auditは残る。Production Security Gateで再評価する。

### 7. Webの配置（7A、7A-1）

- `/groups/[groupId]`をGroup概要の画面にする。Ownerのときだけ、Pending招待一覧（照合番号・招待日時・期限・取消ボタン）と「招待コードを入力」dialogを置く。
- `/groups`の各行は概要へのLinkにする。
- `myGroups.version`（#337）は残す（7A-1）。

### 8. 操作契約

```graphql
type Query { group(groupId: ID!): GroupOverview! }
type Mutation { cancelInvitation(input: CancelInvitationInput!): CancelInvitationResult! }
type GroupOverview {
  groupId: ID!
  version: Int!
  lifecycle: GroupLifecycle!
  myRole: GroupRole!
  activeParticipantCount: Int!
  createdAt: String!
  joinedAt: String!
  deleteEligibleAt: String
  pendingInvitations: GroupPendingInvitationList
}
type GroupPendingInvitationList { items: [GroupPendingInvitation!]! hasMore: Boolean! }
type GroupPendingInvitation { invitationId: ID! invitedAt: String! expiresAt: String! }
input CancelInvitationInput { groupId: ID! invitationId: ID! expectedVersion: Int! operationId: ID! }
type CancelInvitationResult { groupId: ID! invitationId: ID! }
```

- どちらも`AuthenticatedOperation`とする（概要は`activity`でCSRF不要。取消はlease内でCSRFを照合する）。新しいfieldはすべて認証付きで、未認証root fieldの許可Listへ足さない。#293の上限をそのまま適用する。
- 通常mainでは能力を注入せず`SERVICE_UNAVAILABLE`で封鎖する（#304 §2）。
- 名前と形は、実装でこの案から変えない。

### 9. Clientの再送の規則（取消。7Aではコード入力も同じ）

1. 結果不明の再試行は、最初の入力（`expectedVersion`を含む）のまま同じ`operationId`で送る。取り直した`version`を使わない。
2. 取り直した概要の`version`は、新しい`operationId`の操作にだけ使う。成功・`CONFLICT`・`NOT_FOUND`の後は`operationId`を破棄する。結果不明の間に利用者がCancelを選んだときも`operationId`を破棄し、「取り消されている可能性がある」（コード入力では「すでに作成されている可能性がある」）と表示して、概要のPending一覧で確かめるよう促す（#342 §4、`frontend.md`の冪等Mutation）。
3. 結果不明の後に取り直したPending一覧は、確認のためだけに使い、再試行の入力には使わない。
4. 成功・`CONFLICT`・`NOT_FOUND`・結果不明の後に、概要を取り直す。再取得はBrowserから同一Originの`/graphql`経由とする（#304 §4）。Pollingはしない。

### 10. 公開Error

- 共通: `INVALID_REQUEST`、`REQUEST_REJECTED`（実行前403）、`AUTHENTICATION_REQUIRED`、`SERVICE_UNAVAILABLE`。5Aなので`RATE_LIMITED`は使わない。
- `group`: `INVALID_INPUT`（形式不正）、`NOT_FOUND`（索引miss、Lock後の索引の消滅、再認可が否）、`SERVICE_UNAVAILABLE`（復号失敗、版の不一致、Lock・接続の障害、写像できない値、Clock・Alertの失敗）。
- `cancelInvitation`: `INVALID_INPUT`、`NOT_FOUND`（索引miss、Lock後の索引の消滅〔成功再送なし〕、期待版が一致したうえでのDomain拒否）、`CONFLICT`（在籍者で期待版の不一致）、`OPERATION_MISMATCH`、`SERVICE_UNAVAILABLE`（列挙しないDomain拒否、障害、結果不明で照合もmiss）。
- 写像はGMのContext Presentationの1 Module（`group-public-error.ts`）で行う。

### 11. 契約（PRE／POST／INV／FAIL）

GO（Group概要）:

- GO-PRE-1 認証済み／GO-PRE-2 `groupId`の形式
- GO-POST-1 対象者に固定版の要約と`version`を返す／GO-POST-2 Active・現在OwnerのときだけPending一覧を返す（それ以外は`null`）
- GO-INV-1 索引missでは復号しない（実PG）／GO-INV-2 `version`と一覧は同じ固定版から作る／GO-INV-3 宛先・発行者・参加者の識別子を返さない／GO-INV-4 業務状態を変えない
- GO-FAIL-1 不在と権限外を区別しない`NOT_FOUND`／GO-FAIL-2 Lock後の索引の消滅は黙って`NOT_FOUND`、索引行が残るのに否ならAlert／GO-FAIL-3 障害は全体を`SERVICE_UNAVAILABLE`

OC（招待取消）:

- OC-PRE-1 認証済み・CSRF照合済み／OC-PRE-2 入力形式／OC-PRE-3 索引hitでなければ復号しない（別Groupの在籍者でも`CONFLICT`を返さない。実PG）／OC-PRE-4 期待版の一致／OC-PRE-5 現在Owner・Active・Pending・期限前
- OC-POST-1 `Cancelled`・版と`accessPolicyVersion`の前進・operation結果・宛先索引の置き換えが同じcommit／OC-POST-2 成功再送は同じ結果（現在の権限を問わない）
- OC-INV-1 部分保存をしない／OC-INV-2 消費済みのコードを戻さない／OC-INV-3 受諾と取消の並行では片方だけ成立
- OC-FAIL-1 結果不明は1回照合／OC-FAIL-2 列挙しないDomain拒否は`SERVICE_UNAVAILABLE`

### 12. 変更・追補するAccepted Decision

| 対象 | 変更 |
| --- | --- |
| #305 §5 | `/groups`の各行を`/groups/[groupId]`（Group概要）へのLinkにする（Amends） |
| #305 §4 | 1件のGroup読取にも、一覧と同じ順序（索引→固定版→復号→再認可）とAuditの扱いを適用する（Supplements） |
| #246 §9 | Ownerのコード入力dialogは、Group概要の画面から開く（Amends） |
| #246 §4の第2項 | dialogを開くたびに`group(groupId)`を取り直し、成功・`CONFLICT`・`NOT_FOUND`・結果不明の後にも取り直す。新しい`operationId`の`expectedVersion`は`GroupOverview.version`から取る。結果不明の再試行は最初の入力のまま同じ`operationId`で送る（Amends） |
| #246 §4の第1項 | 変えない（`MyGroupSummary.version`は残す。7A-1） |
| #246 §2の「コード入力の結果」の項の文（「Ownerの画面は成功後に`myGroups`を取り直す」） | コード入力の成功後は`group(groupId)`を取り直す（Amends） |
| #246 §11の第2項 | APIのコード入力（#333・#335・#337・#338）は本Decisionの後続Taskを待たない。Webのコード入力dialog（#340）は、Group概要画面（#362）を待つ。Production有効化の前提は変えない（Amends） |
| #246 Implementation | #340 ← #338、#362。#339と#340は互いに依存しないが、#340の着手は#362のMerge後（Amends） |
| #233 R5 | R5の共有Rateは、招待コードの経路と宛先側の経路（#246 §7の6操作）に適用する。Owner側の概要・取消は、Production Gateで業務GraphQLのRateを決めるときに扱う（Supplements） |
| #246 §6 | 照合番号を、Ownerの概要のPending一覧にも表示する（Supplements） |
| #246 §11の第1項、残Risk、Open Question | Ownerの確認・取消は本Decisionで解消する（Supplements） |
| #36 | 取消の公開経路で、版照合の前に`group_actor_access_index`による事前認可を足す。順序は変えない（Supplements） |

### 13. 変えないもの

#304 §5の`NOT_FOUND`と非開示、ADR #55 §4の索引と固定版、#306の索引の用途、#293の上限、`backend.md`の配置Rule、#246 §7（招待6操作のRate）、#342 §2・§4と`frontend.md`の冪等Mutationの規約。

### 14. Review Triggerを見直した結論

- #246（#331でGroup概要を決めたとき）: 本人Pending一覧の表示項目（§6の6項目）は変えない。照合番号は同じ形式でOwner側にも出す。取消された招待は本人の一覧から消えるだけで、「取消された」ことは表示しない。
- #342（2つ目のMutationを実装するとき）: 7Aでは#362の取消が、Webで操作IDを持つ2つ目のMutationになる（#339の発行・取消は`operationId`を持たないので数えない）。規約4（操作IDの寿命と、結果不明の間のCancel）は取消にもそのまま当てはまり、変えない。#342が受け入れた重複作成のRiskは、取消では生じない（最初の取消が成立していれば、新しい`operationId`の取消は`NOT_FOUND`になり、一覧からも消えている）。#342 §2（既存のGroup作成Controllerの状態遷移は書き直さない）も変えない。#342のADRと`frontend.md`の規約は変えない。規約5（Form Model）は取消に入力項目がないので#362では確かめられず、#340の着手時（I0）に適合を確かめる。

## Alternatives

| 論点 | 案 | 採らない理由 |
| --- | --- | --- |
| 1 | 1B: 1Aに参加者の最小一覧（`joinOrder`、`joinedAt`、Ownerか、自分か）を足す | 表示名がないので識別の価値が低い。ParticipantIdの公開（#305は返さないと決めた）、Left・再参加の見せ方を先に決める必要があり、招待の確認・取消という目的を超える |
| 1 | 1C: 1Bに履歴（Left参加者、受諾済み・取消済み・期限切れの招待、Close進捗）を足す | ADR #55 §4のLeft参加者の読取範囲、Close状態の公開API、履歴の最小化を決める必要があり、規模が大きい |
| 1 | 1D: 概要を作らず、招待一覧だけのroot Queryと`myGroups.version`にする | #293の「認証付きtop-level field 1つ」で版と一覧を1 Requestで得られず、固定点がずれて`CONFLICT`が増える。後で概要を作ると一覧の置き場が二重になる |
| 2 | 2B: 別のroot Queryにする | #293で2 Requestになり、版と一覧の固定版が別になる |
| 2 | 2C: Active Participant全員に見せる | 招待はOwnerだけの操作で、非Ownerに見せる業務上の必要がない。開示範囲が広がる |
| 2 | 2D: Closing・Canceling・Archivedでも返す | 受諾も取消もできない招待を見せる（DomainはActive以外を拒否する） |
| 2 | 2E: 宛先・発行者・状態も返す | 宛先のActorは返さない（#246 §12）。Owner譲渡後は現在Ownerが全Pendingを取消できるので（#52）、発行者の区別は取消の判断に要らない。状態はPendingだけなので不要 |
| 3 | 3B: nullableの`GroupOverview`で、権限外に`null`を返す | #304 §5が`NOT_FOUND`を「存在しない、非在籍、退出済み、他GroupのID」として定めており、同じ意味の表現が2つになる |
| 3 | 3C: Actor単位索引（#306）で事前認可する | #306は一覧の候補列挙専用で、認可の根拠にしないと定めた。Group単位の照会はADR #55 §4の`group_actor_access_index`が正 |
| 3 | 3D: `GroupAccessPolicyPort.withSnapshotRead`を流用する | Snapshotの関与判定とSecurity audit（ADR #55 §5）を前提にした入口で、概要の対象者述語と合わない |
| 3 | 3E: Lockせずに読む | 版と招待一覧の固定点がずれる。既存の読取（#310・#352）と経路が分かれる |
| 4 | 4B: 内部Commandをそのまま公開する | 非在籍者にも復号し、`CONFLICT`で存在を開示する（#36、#304 §5、ADR #55 §4に反する） |
| 4 | 4C: 取消済み・受諾済み・期限切れを成功にする | Domainは非Pendingの変更を拒否する。版が進まない成功を記録する新しい結果の形が要り、受諾済みを「取消できた」と誤解させる |
| 4 | 4D: 期待版を入力から外す | #36（認可した版と保存の期待版を一致させる）の変更になる |
| 4 | 4E: 結果に`version`を返す | 成功再送で古い版が返る（#246の2Dと同じ理由） |
| 4 | 4F: 宛先索引で事前認可する | 取消の主体はOwnerで、宛先索引はOwnerを含まない |
| 5 | 5B: 取消（必要なら概要も）を招待Rateの7つ目の操作にする | Rate表の`operation`のCHECKを変える追加Migration、数値の決定、予約呼出しの対象追加が要り、GraphQL公開が#335に依存する。概要まで含めると、招待以外の読取に招待のRateが掛かる |
| 6 | 6B: 取消にGMの招待Auditを書く | Audit鍵とWriterの接続が要り、Auditの失敗で取消が使えなくなる。Durable Audit Storeが未整備 |
| 7 | 7B: コード入力は`/groups`の行のdialogのままにし、概要には一覧と取消だけ置く | 入力の後に別画面へ移って確かめる導線が要る。版の取得元が2つ（コード入力は`myGroups.version`、取消は概要）になる。`/groups`の行のLinkとdialogを開く操作を、同じ行で両立させる必要がある |
| 7 | 7A-2: `myGroups.version`を外す | #337のTask名・本文・Epic一覧と#246 §4の第1項の変更が要る。互換的な追加なので、残しても既存Clientを壊さない |

## Consequences

- Group ManagementにGroup単位の読取（Query Use Caseと、`group_actor_access_index`で事前認可する読取Port）と、公開経路専用の取消Use Caseが増える。内部Commandの`cancelInvitation`は公開経路へ接続しないまま残る。
- コード入力と取消の期待版、招待一覧を、同じ固定版・同じ画面で扱える。コード入力の成功・結果不明・`NOT_FOUND`の後に、同じ画面の一覧で招待ができたかを確かめられ、#246のOpen Question（結果不明のまま再読込したときの次の入力が`NOT_FOUND`に見える）を画面の導線で解消する。
- Webのコード入力dialog（#340）と本人宛て一覧・受諾（#341）の着手は、Group概要画面（#362）の後になる。

残Risk:

- 非在籍者に対する処理時間差（均一化は約束しない）。
- 取消後に元へ戻せない（宛先が新しいコードを発行して再招待する）。
- 複数端末で同時に操作すると`CONFLICT`になる。
- Production GateまでOwner側の概要・取消にRateがない（宛先側の一覧・受諾にはある）。
- 取消にGMの招待Auditがない（コード経由の作成にはある）。
- 21件目以降のPendingは、取り消すまで見えない。
- 7Aにより#340・#341が#362の後になる。#361・#362は#338の追補ADR（[招待の開発Composition ADR](development-composition-recipient-invitation.md)、2026-12-15に承認済み）にも依存する。
- このADRを同梱したPRのMergeまで、#331本文のDecision節とこのADRの2つが正本になる（同梱PRのReviewで照合し、Merge後にDecision節をこのADRへのLinkに置き換える）。

Open Question（このADRでは決めない）: 宛先の辞退、参加者一覧・Membership履歴の公開、Group名等の表示属性、Close状態の公開API、取消・概要のRate数値とAudit（Production Gate）、画面の文言・書式（Web Task）。

## Implementation

### Task分割と依存

すべて`develop`向けの通常Branchとする（Epic #202は従来Rule。Epic統合BranchとStackはない）。blocked_byに保存するのは`←`のTask Dependencyだけとする。

| Task | 内容 | 依存 |
| --- | --- | --- |
| [#358](https://github.com/takeshi-arihori/kakei_app/issues/358) | Group概要とOwner向けPending招待一覧のQuery Use Caseと読取Adapter（契約GOのApplication・Infrastructure側）。このADRを同梱する | なし |
| [#359](https://github.com/takeshi-arihori/kakei_app/issues/359) | Ownerによる招待取消の公開経路Use Caseと事前認可Adapter（契約OCのApplication・Infrastructure側） | なし（#358と並行） |
| [#360](https://github.com/takeshi-arihori/kakei_app/issues/360) | Group概要と招待取消のGraphQL公開（SDL、入力検査、写像、公開Error、契約Test） | ← #358、#359 |
| [#361](https://github.com/takeshi-arihori/kakei_app/issues/361) | 開発CompositionへGroup概要と招待取消を接続し、HTTP経由の実PGで検証する | ← #360、#338 |
| [#362](https://github.com/takeshi-arihori/kakei_app/issues/362) | Group概要画面にOwnerの招待一覧と取消を実装する | ← #361 |
| [#340](https://github.com/takeshi-arihori/kakei_app/issues/340) | Ownerのコード入力dialogと照合番号（Group概要画面から開く） | ← #338、#362 |
| [#341](https://github.com/takeshi-arihori/kakei_app/issues/341) | 本人宛ての招待一覧と受諾、招待Journey全体の検証 | ← #339、#340（変えない） |

前提Merge後に再実行する検証:

- #358と#359: 同じGM README・`backend.md`の行を変えるので、後でMergeする側が最新`develop`へ追従し、GMのApplication Test、実PGのInfrastructure Test、Architecture Testを再実行する。
- #360: #358・#359のMerge後に、GMのUnit・実PG、Presentationの契約Test、Architecture Test、`codegen:check`、`api-docs:check`を再実行する。
- #361: 開発CompositionのHTTP経由の実PG Suite（既存の作成・一覧・招待の経路を含む）を再実行する。
- #362: WebのComponent TestとPlaywright E2E（`/groups`とGroup作成を含む）を再実行する。
- #340: #362のMerge後に、WebのComponent TestとPlaywright E2E（概要画面、コード入力、#362が抽出した冪等Mutationの共通部品）を再実行する。

### 検証の担当

| 検証 | 担当 |
| --- | --- |
| GO-POST・INV・FAILのApplication側（Fakeの読取Port）と、GO-INV-1・INV-2・INV-4・FAIL-2・FAIL-3の実PG | #358 |
| OC-PRE-3〜5・POST・INV・FAILのApplication側と実PG（非在籍者・別Groupの在籍者の復号0、受諾との並行） | #359 |
| GO-PRE-1・PRE-2、OC-PRE-1・PRE-2、公開Errorの写像の全件、能力未注入での封鎖（Fakeの能力） | #360 |
| `/graphql`経由の実PG（概要・取消、取消後に宛先の一覧から消え受諾が`NOT_FOUND`） | #361 |
| 画面、Clientの再送の規則、Playwright E2E | #362（取消）、#340（コード入力） |
| 独立Security Review | 実装PRごとに`security-reviewer`。このADRは#358のPRで対象にする |

### 文書同期の分担

| Task | 文書 |
| --- | --- |
| #358 | このADR、ADR一覧、Amends・Supplements先の「Amended By」「Supplemented by」行（#305、#246、#36、#233）、`docs/security/invitation-code-lifecycle.md`のR5段落、#246のADRのOpen Question・残Risk・Review Triggerへの解消先、`docs/product/design-gates.md`、#342のADRからこのADRへの参照、Operation catalogの`createInvitationFromRecipientCode`の`myGroups`を取り直す2文、GM Application／Infrastructure README、`backend.md`のGroup ManagementのApplication行・Infrastructure行 |
| #359 | GM Application／Infrastructure README、`backend.md`のGroup ManagementのApplication行・Infrastructure行（取消の公開経路、内部Commandの`cancelInvitation`を公開経路へ接続しないこと） |
| #360 | SDL、Operation catalog（`Query.group`、`Mutation.cancelInvitation`）、GM GraphQL Presentation README、`docs/api/README.md`、`backend.md`の公開Operation一覧・実装状況の表 |
| #361 | 開発Runbook、`backend.md`の`dev/`の行、`apps/api/README.md`のRuntimeの段落 |
| #362 | `docs/product/mvp-web-group-management-inventory.md`、`frontend.md`の「共通化の時機」の表 |

Production有効化の前提: #358〜#362のMerge（#246 §11、design-gates）。

## Review Trigger

- Production Gateで業務GraphQLのRateを決めるとき: 概要と取消を対象に含める。
- Production Security Gate: 概要・取消のAuditを再評価する。
