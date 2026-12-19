# 招待コードと本人宛てInvitationの公開契約

- Status: Accepted（公開契約。実装は#330〜#341の各Task。通常main・Production有効化は別Gate）
- Owner: Project Owner（takeshi-arihori）
- 承認日: 2026-11-28
- Decision Check: 方針変更あり（新しい公開契約を決め、既存のAccepted Decisionを一部変更・追補する）
- 承認記録: [Issue #246](https://github.com/takeshi-arihori/kakei_app/issues/246#issuecomment-7236898242)（Owner会話承認「推奨案をすべて採用する」。論点1〜11、5-audit、Rateの保存先S1。親Agentによる会話証跡の転記であり、Owner本人のGitHub操作は主張しない）
- Amends: [招待コードのLifecycle・保護保存・原子的消費](invitation-code-lifecycle-and-protected-storage.md)（#233 R2の公開結果の項目）、[業務GraphQLの認証・CSRF・公開Errorの境界](business-graphql-authentication-boundary.md)（#304 §1・§2・§5・§6）、[Group作成と自分のGroup一覧の公開契約](group-create-and-my-group-list-contract.md)（#305 §2）、[Group Commandの本人性・認可・競合と再試行](group-management-command-authorization.md)（#36の非開示の境界）、[Googleログインと登録済み宛先への招待](google-login-and-registered-recipient-invitation.md)（#203の非開示の境界）、[Snapshot Revisionの保護と保持境界](snapshot-revision-security-and-retention.md)（ADR #55 §2・§4・§7）
- Supplements: #233 R5（後続の公開経路の具体化）、[Actor単位のGroup索引と存在非開示](group-actor-membership-index.md)（#306。同じWriterで2つ目の索引を保守する）、#36の版照合（受諾の事前認可を前に足すだけ）、ADR #55 §5と#305 §4（本人Pending一覧にSecurity auditを書かない）
- Amended By: [Group概要の読取とOwnerによる招待の確認・取消の公開契約](group-overview-and-owner-invitation-cancel-contract.md)（#331、2026-12-13。§2の「コード入力の結果」の項の文と§4の第2項: Ownerの画面は`myGroups`ではなく`group(groupId)`を取り直し、新しい`operationId`の`expectedVersion`は`GroupOverview.version`から取る。結果不明の再試行は最初の入力のまま同じ`operationId`で送る。§9: Ownerのコード入力dialogはGroup概要の画面から開く。§11の第2項とImplementation: Webのコード入力dialog〔#340〕はGroup概要画面〔#362〕を待つ。APIのコード入力とProduction有効化の前提は変えない）
- Supplemented by: [使い捨て開発Compositionへの招待コードと招待保存の接続](development-composition-recipient-invitation.md)（#338、2026-12-15。§10の開発Compositionへの接続を、開発用鍵Providerの用途、Migration、通常認証Storeのoption、招待Rate専用Poolと清掃として定める。通常mainの封鎖とProduction Gateは変えない）、[Group概要の読取とOwnerによる招待の確認・取消の公開契約](group-overview-and-owner-invitation-cancel-contract.md)（#331、2026-12-13。§6の照合番号をOwnerの概要のPending一覧にも表示する。§11の第1項・残Risk・Open QuestionにあるOwnerの確認・取消を解消する。本人Pending一覧の表示項目は変えない）
- Related: [認証HTTP・共有Rate limit・使い捨て開発Composition](authentication-http-and-development-boundary.md)（#218。S1なのでR-PRE-1・R-DATA-1は変えない）、[認証Dataの保護保存・原子的確定・復旧](authentication-protected-storage.md)（#212。Gateは維持する）、[GraphQL入口の制限](graphql-entry-hardening.md)（#293）、[Browserから見えるOriginを1つにする配置方針](single-browser-origin-deployment.md)（#302）、[招待・再参加](group-invitation-and-rejoin.md)（#52。7日・枠予約なし・本人受諾は変えない）、[使い捨て開発CompositionへのGroup Management](development-composition-group-management.md)（#307。開発Compositionの追補は#338の別ADR）
- 実装: [#330](https://github.com/takeshi-arihori/kakei_app/issues/330)（このADRを同梱。credential handleと専用lease内のCSRF照合）、後続は[Implementation](#implementation)の#331〜#341。Epic [#202](https://github.com/takeshi-arihori/kakei_app/issues/202)
- 詳細設計: [招待コード詳細設計](../security/invitation-code-lifecycle.md)（R1〜R5、IC-PRE／POST／INV／FAIL、V01〜V20）

## Context

#233は招待コードのLifecycle・保護保存・原子的消費を決め、公開API・Schema・Rate・Pending一覧のread policyを後続Task（R5、B5）へ残した。内部実装（#236〜#243、清掃・Restoreの#257〜#260・#282〜#285）はMerge済みで、#304・#305・#306により業務GraphQLの認証境界、Group作成・一覧、Actor単位索引も公開済みである。#246はその上で、招待コードと本人宛てInvitationの7操作（発行、状態、明示再発行、取消、Ownerのコード入力、本人Pending一覧、受諾）の公開契約を決めた。

設計時点（`develop` `1fbc9b1`）の状態と不足は次のとおりである。

- `schema.graphql`は`apiStatus`・`myGroups`・`createGroup`だけを持つ。内部Runtime（`recipient-invitation-runtime.ts`）の`issue`・`revoke`・`inspect`・`create`は、通常main・dev・HTTPのどれにも接続していない。
- 招待コードの専用lease（`RecipientCodeSessionPort`）はSessionを`FOR UPDATE`でLockするが、CSRFを照合する引数がない。共通`AuthenticatedOperation`も同じSessionを`FOR UPDATE`でLockするので、入れ子にすると別接続で自分を待つ。専用leaseの中でCSRFを照合する必要がある。
- コード入力の業務拒否とreplay Callbackの照合不一致は`unavailable`へまとめられ、公開Errorで区別できない。
- Ownerが期待版を得る公開経路、宛先本人がPendingを読む経路がない。受諾は非宛先に対しても復号し、版の不一致を`CONFLICT`で返すので、存在非開示（#304 §5、#36）とdecrypt 0（ADR #55 §4、#306）に反する。
- 公開Error 8 codeにRate超過がなく、業務GraphQLにはRateを掛けていない（#304 §6）。発行は毎回Record MAC鍵を新しく作るので、鍵Providerの資源を消費する。
- 開発Compositionに招待コードと招待保存の能力・Migration・鍵がない。Ownerが自分のGroupのPending招待を確認・取消する公開契約もない。

Domain（Group Aggregate、Invitation、Participant、Group版）と`RecipientCodeRecord`は変えない。足すのは公開契約、読取Policy、技術索引（射影）、Rate（技術的なResource Policy）だけである。

## Decision

### 1. 公開方式と配置（1A）

- 7操作すべてを既存の`POST /graphql`で公開する。OpenAPIの`/graphql`のPathとHTTPの形は変えない。
- コードの操作（発行・状態・取消）は、Contextに属さない共有認証の技術操作なので、共通`src/presentation/graphql`に置く。参照するのは`shared/application/authentication`の`RecipientCodeSessionPort`型と、credential handleを作る`SessionCredential`だけとする。
- コード入力・本人Pending一覧・受諾はGroup ManagementのContext Presentationに置く。一覧・受諾は`AuthenticatedOperation`（`activity`）を使い、コード入力は専用lease（Runtimeの`create`）を使う。
- 専用leaseの操作（発行・状態・取消・コード入力）は`AuthenticatedOperation`の入れ子にしない。共通GraphQLに、Session CookieとCSRF Tokenを不透明なcredential handleのまま専用leaseへ渡す入口（暫定名`SessionBoundOperation`）を置く。Context PresentationとApplicationはhandleの中身を読めず、開けるのは共有認証の専用leaseだけとする。GM Applicationのコード入力Commandも`sessionSecret: string`の代わりにこのhandleを受ける。
- 専用leaseは、有効Sessionを確認した後、Callbackより前に、Session束縛のCSRFとhandleのCSRF Tokenを定数時間で照合する。対象は変更系（発行・取消の`withActor`、コード入力の`use`）で、`use`はpreflight・create・回復の3つのleaseすべてで照合する。状態確認（`inspect`）はQueryなので照合しない。
- usageは#239〜#243の現行を維持する。発行・取消は`activity`、状態確認は`inspect`（idleを延長しない、R1・#240）、コード入力は新規作成の成功だけ`activity`で、成功再送・拒否は`inspect`とする。
- 新しいfieldはすべて認証付きとし、未認証root fieldの許可Listへ足さない。#293の「認証付きtop-level field 1」「Mutation 1」をそのまま適用する。通常mainでは能力を注入せず`SERVICE_UNAVAILABLE`で封鎖する（#304 §2）。

### 2. Schema

次のSDL案を採る。名前と形は実装Task（#335、#337）が`schema.graphql`へ足すときにこの案から変えない。

```graphql
type Query {
  myRecipientCode: RecipientCodeStatus
  myPendingInvitations: MyPendingInvitationList!
}

type Mutation {
  issueRecipientCode: IssueRecipientCodeResult!
  revokeRecipientCode(input: RevokeRecipientCodeInput!): RevokeRecipientCodeResult!
  createInvitationFromRecipientCode(
    input: CreateInvitationFromRecipientCodeInput!
  ): CreateInvitationFromRecipientCodeResult!
  acceptInvitation(input: AcceptInvitationInput!): AcceptInvitationResult!
}

type IssueRecipientCodeResult {
  code: String!
  codeId: ID!
  expiresAt: String!
}

type RecipientCodeStatus {
  codeId: ID!
  state: RecipientCodeState!
  expiresAt: String!
}

enum RecipientCodeState { ISSUED CONSUMED REPLACED REVOKED EXPIRED }

input RevokeRecipientCodeInput { codeId: ID! }
type RevokeRecipientCodeResult { status: RecipientCodeRevokeStatus! }
enum RecipientCodeRevokeStatus { REVOKED ALREADY_INACTIVE }

input CreateInvitationFromRecipientCodeInput {
  code: String!
  groupId: ID!
  expectedVersion: Int!
  operationId: ID!
}
type CreateInvitationFromRecipientCodeResult {
  groupId: ID!
  invitationId: ID!
}

type MyPendingInvitationList {
  items: [MyPendingInvitation!]!
  hasMore: Boolean!
}
type MyPendingInvitation {
  invitationId: ID!
  groupId: ID!
  groupVersion: Int!
  invitedAt: String!
  expiresAt: String!
  activeParticipantCount: Int!
}

input AcceptInvitationInput {
  groupId: ID!
  invitationId: ID!
  expectedVersion: Int!
  operationId: ID!
}
type AcceptInvitationResult { groupId: ID! }
```

- 明示再発行は`issueRecipientCode`と同じfieldで、UI上の呼び名だけを変える。旧Issuedは同じcommitでReplacedになる（R1）。
- 入力検査はUse Case・Storeより前に行う。`code`は`[A-Za-z0-9_-]`の43文字で、decodeして32 byte、再Encodeと完全一致とする（R1。trim、大小変換、padding、空白、Unicodeを拒否する）。`codeId`・`groupId`・`invitationId`・`operationId`は小文字canonicalのUUIDv4、`expectedVersion`は1以上で+1してもsafe integerとする。違反は`INVALID_INPUT`とし、検索や業務書込をしない（IC-PRE-2）。
- 専用leaseの操作は形式検査をleaseの前に行う（未認証でも形式不正なら`INVALID_INPUT`。形式は公開情報なので漏えいにならない）。`AuthenticatedOperation`の操作は本人性とCSRFの確認後に検査する。Clientはどちらの`INVALID_INPUT`も入力の誤りとして同じに扱う。
- `invitationId`をUUIDv4として検査する前提として、Compositionが`crypto.randomUUID()`で生成することを契約にする。
- 時刻はRFC 3339 UTC（ミリ秒）とする（#305と同じ）。
- コード入力の結果は`groupId`と`invitationId`だけとし、`version`を返さない（#233 R2のAmends）。成功再送では作成直後の版が返り、現在の版と誤認させるためである。Ownerの画面は成功後に`myGroups`を取り直す。内部の保存結果（`groupId`・`invitationId`・`version`）は変えない。
- `myRecipientCode`は本人のRecordがなければ`null`を返す。`CONSUMED`は本人の画面で「Ownerが入力済み」と案内するために返し、相手のGroupやOwnerは返さない。
- `myPendingInvitations`は`invitedAt`の新しい順（同時刻は`invitationId`昇順）に最大20件を返す。

### 3. 公開Errorの写像（3A）

全操作に共通: `INVALID_REQUEST`（入口）、`REQUEST_REJECTED`（Origin、`X-Kakei-Request`、`Sec-Fetch-Site`、CSRFの形式は実行前403。専用lease内のCSRF不一致は200）、`AUTHENTICATION_REQUIRED`（Cookieなし、失効、期限切れ、Actor無効、削除Prepared）、`SERVICE_UNAVAILABLE`（障害、commit結果不明、能力未注入、想定外例外のmask）、`RATE_LIMITED`（論点7）。

| 操作 | 追加のcode | 条件 |
| --- | --- | --- |
| 発行 | なし | `SERVICE_UNAVAILABLE`でもClientは自動で再送しない（R1） |
| 状態 | なし | Recordがなければ`null` |
| 取消 | `INVALID_INPUT` | 形式不正。他人のcodeId、不在、終端、清掃済みは成功の`ALREADY_INACTIVE`で、区別しない |
| コード入力 | `NOT_FOUND` | コードの不在・終端・期限切れ・Restore後の旧epoch、宛先が非active、非在籍、Group不在、（期待版が一致したうえで）現在Ownerでない・Closing／Archived・自己招待・宛先のActive重複・Active 4人。すべて同じcode・固定message |
| コード入力 | `CONFLICT` | コードが有効で、callerがそのGroupの在籍者（在籍索引でhit。ArchivedではownerAtArchive）なのに、期待版が一致しない。コードは消費しない |
| コード入力 | `OPERATION_MISMATCH`、`INVALID_INPUT` | 同じ`operationId`を別の内容・別Commandで使用済み。形式不正 |
| 本人Pending一覧 | なし | 対象外は含めないだけ。復号失敗・版不一致等は一覧全体を`SERVICE_UNAVAILABLE`にする（#305 4Aと同じ） |
| 受諾 | `NOT_FOUND` | 宛先索引のmiss（非宛先、Group不在、自分宛てのPendingがない）、（期待版が一致したうえで）Invitationの不在・取消・受諾済み・期限切れ・他人宛て、Group非Active、Active 4人、Active重複 |
| 受諾 | `CONFLICT` | 宛先索引でhit（そのGroupに自分宛てのPendingがある）し、期待版が一致しない |
| 受諾 | `OPERATION_MISMATCH`、`INVALID_INPUT` | コード入力と同じ |

- Domainの拒否と権限外を`NOT_FOUND`へまとめ、版の不一致だけを`CONFLICT`にする。IC-PRE-3／4（コード・宛先の不正と権限外を外部へ区別しない）に従う。
- コード入力の判定順は現行のまま変えない（#36）: コードの検証（専用lease）→在籍索引のhit（missは復号せず`NOT_FOUND`）→期待版（不一致は`CONFLICT`）→Domain（現在Owner、Active、自己招待、重複、4人。否は`NOT_FOUND`）→保存・消費。`CONFLICT`を受けるのは有効なコードを持つそのGroupの在籍者だけで、在籍者はGroupの存在をすでに知っている。旧Ownerは、古い版なら`CONFLICT`、現在の版なら`NOT_FOUND`を受ける。
- 内部では、createのCallbackが業務拒否を例外ではなく型付きの結果で返し、業務書込をせずに拒否Auditだけをcommitする（IC-FAIL-1）。replay Callbackの照合不一致も型付きで返す。

### 4. Ownerの期待版（4A）

- `MyGroupSummary`に`version: Int!`を足す（#305 §2のAmends。互換的な追加）。
- Ownerの画面は、コード入力のdialogを開くたびに`myGroups`を取り直し、成功と`CONFLICT`の後にも取り直す。

### 5. 本人Pending一覧と受諾の事前認可（5A、5-audit）

- Group Managementが所有する新しい射影索引（暫定名`group_invitation_recipient_index`）を置く。列は、Context単位の用途鍵（暫定名`group-invitation-recipient-index/v1`）によるActorの仮名digest（GroupIdを入力に含めない）、`digest_key_version`、`group_id`（`group_aggregate_record`へのFK、`ON DELETE CASCADE`）、技術Timestampだけとする。invitationId、状態、期限、業務時刻は保存しない。
- 載せる集合は、GroupがActiveで、状態がPendingのInvitationの宛先のうち、そのGroupのActive Participantでない者とする。期限では絞らない（Writerに業務時刻の判断を持ち込まない、#305）。
- 書込は#306と同じ唯一のWriter（`PostgresGroupStateWriter.persist`）が、同じTransactionで対象Groupの行を全置換する。招待コード経由の作成も同じWriterを通る。
- 一覧の読取:
  1. 現行とRetiredの候補digestで索引を引く。全候補がmissなら、復号を1回もせずに空の一覧を返す。
  2. hitしたGroup（最大50件）をGroupId昇順の`FOR SHARE`で版を固定して復号し、宛先が自分・Pending・now < expiryAt・Group Active・自分がActive Participantでない、で再認可する。nowは読取Use CaseのClockとする。同じGroupの自分宛てPendingは、それぞれを1件として返す。
  3. Lock後に自分の索引行がまだあるかを再確認する。期限切れと、Lock後に索引行が消えていた場合（並行の受諾、取消、Close等）は黙って除外する。索引行が残っているのに自分宛てのPendingがない、GroupがActiveでない、自分がActive Participantである場合は、不整合としてAlertして除外する。
  4. `invitedAt`の新しい順に20件を返す。残りがあるか、候補が50件を超えたら`hasMore = true`とする。
  5. 障害は一覧全体を`SERVICE_UNAVAILABLE`にする。
- 受諾の事前認可: 成功再送の照合を先に行い、missなら同じTransactionで自分のdigestと`groupId`の索引行を確かめる。missなら復号せず`NOT_FOUND`とする。hitなら`FOR UPDATE`→同じTransactionで自分の索引行を再照合（消えていれば復号せず`NOT_FOUND`）→復号→期待版（`CONFLICT`）→Domainの受諾（宛先本人、Pending、期限、Active、4人、Active重複。否は`NOT_FOUND`）の順に進む。版をDomainより前に照合する現行の順序（#36）は変えず、その前に索引の照合を足すだけとする。
- 一覧は、非在籍の宛先へ自分宛てのPending Invitationに関する最小項目だけを返す。Groupの閲覧権限にはならず、`myGroups`・将来の`group(groupId)`・Snapshotの認可はActive Participant（#305 §3）のままとする。
- 非開示の例外（#36・#203・#304 §5・ADR #55 §4のAmends）: そのGroupに自分宛てのPendingがある非在籍の宛先に限り、受諾の`CONFLICT`と、一覧の最小項目（`groupId`・版・Active人数等）を返す。自分宛てのPendingがない非在籍者への非開示は変えない。Snapshotや他の項目は開示しない。
- ADR #55 §2・§4・§7をAmendsする: 宛先索引の平文digest、Context単位の用途鍵、cascadeで消える表（Group削除時の0件確認対象）を足す。新たに受け入れるLinkabilityは、DBやBackupを読める者が宛先の仮名とGroupの対応を見られることである（#306と同種）。Rotation、Retention、Restoreは#306 §2・§4と同じ扱いとする。
- 5-audit: 本人Pending一覧にADR #55 §5のSecurity auditを書かない（返すのは自分宛ての招待の最小項目で、Snapshot Payloadではない。Requestごとの認証Auditは残る）。#305 §4の根拠「本人が参加しているGroup」は非在籍の宛先には当てはまらないので、Production Security Gateで必ず再評価する。

### 6. 表示する最小項目と照合番号（6A）

- 一覧は`invitationId`、`groupId`、`groupVersion`、`invitedAt`、`expiresAt`、`activeParticipantCount`だけを返す。Group名やOwnerの表示名は出さない。
- Webは`invitationId`の先頭8文字（16進、大文字、4文字ずつ区切る）を照合番号として、Ownerの作成成功画面と宛先の一覧の両方に表示する。Ownerが伝えた番号と一致する場合だけ受諾するよう案内する。認証や認可の根拠ではなく、UI上の確認補助である。

### 7. Rate limit（7A、S1）

- 招待の6操作（発行・状態・取消・コード入力・一覧・受諾）に、Actor別と全体の1分固定Windowを掛ける。数値はProjectの初期提案である。

  | 操作 | Actor別／分 | 全体／分 |
  | --- | --- | --- |
  | `issueRecipientCode` | 3 | 60 |
  | `myRecipientCode` | 30 | 600 |
  | `revokeRecipientCode` | 10 | 120 |
  | `createInvitationFromRecipientCode` | 10 | 120 |
  | `myPendingInvitations` | 30 | 600 |
  | `acceptInvitation` | 10 | 120 |

- 方式は#218と同じ原子的な予約とする（global→actorの固定順、2接続でも最終枠は1回、後続の拒否やrollbackで戻さない、予約のcommitが不明なら業務を呼ばない、プロセス内Mapへfallbackしない）。予約は本人性を確立した後に、別接続の短いTransactionで独立にcommitする。接続の取得順は「認証→Rate→業務」に固定する。
- Keyは、Rate専用HMACの新しい用途（暫定名`invitation-rate-subject/v1`）で仮名化したActor subjectとする。#218 R-PRE-1（本人確立前の認証HTTPでActorを使わない）は変えず、招待操作にだけ別のPolicyを定める。Cookieなし、形式不正、Session無効ではRateを呼ばない。
- 予約の位置: CSRFを予約より先に照合する（他サイトからの偽造Requestで本人の予算を減らさせない）。
  - 発行・状態・取消: 専用lease内でCSRFを照合し（Mutationだけ）、その直後に予約する。
  - コード入力: `use`の1つ目のlease（caller-onlyの再送照合）の最初でCSRFを照合し、その直後に1回だけ予約してから再送を照合する。create・回復のleaseでもCSRFを再照合するが、予約はしない（1 Requestにつき予約は1回）。再送がhitしても予算を消費する。
  - 一覧・受諾: `AuthenticatedOperation`のlease内でCSRFを照合し（受諾だけ）、その直後に予約する。
- 超過は新しい公開code`RATE_LIMITED`（HTTP 200、`extensions`は`code`と`requestId`だけ）とする（#304 §5・§6のAmends）。`Retry-After`等の待ち時間は返さず、Clientは60秒待つよう案内する。`RATE_LIMITED`は自動で再試行しない。業務を実行していないので、コード入力と受諾は同じ`operationId`のまま後で送り直せる。
- 保存先はS1とする: `authentication_http` Schemaに、招待操作専用の別表（暫定名`invitation_rate_window`）と専用のpolicy行（暫定名`invitation_rate_policy`、専用HMAC鍵の照合値）を追加Migrationで作る。所有は共有認証の技術境界（`shared/infrastructure/authentication/postgres/`）とする。既存の`rate_policy`・`rate_window`、そのCHECK、#218 R-PRE-1・R-DATA-1、既存4認証APIのRate storeを変えない。清掃はR-DATA-2と同じ（期限行を小Batchで24時間以内に削除し、遅延・障害を固定Codeで通知する）。

### 8. 処理時間差（8A）

- 均一化は約束しない（#304 §5を維持する）。非在籍・非宛先の経路は索引のmissで復号0になり、Groupの有無で差が出ない設計にする。
- コード入力のコードmissとhit後の拒否の差は残る。コードを持つ者は消費もできるので、#233の残Riskの範囲とする。V19で分布を計測して記録するが、保証値にはしない。

### 9. Browser・Client（9A）

- 同一Origin、有効Session、MutationのOrigin必須一致とCSRF、`Sec-Fetch-Site: same-origin`、POST＋JSONだけ、GET禁止、全Responseのno-storeとnosniff、入力値をErrorへ返さない、Yogaのloggingを止める、CORSを返さない（#233 R5、#293、#304）を維持する。
- コード原値は発行成功の応答をClient Componentのmemoryだけに持つ。URL、履歴、Web Storage、IndexedDB、Cookie、Service Worker cache、Analytics、console、例外の報告に置かない。画面離脱、unmount、`expiresAt`の到達、状態確認で`codeId`が違うか`ISSUED`でないと分かったときに消す。Webの`/graphql`転送RouteはBodyをLogしない。
- コピーは「コピー」ボタンを押したときだけ行う。OSのClipboard履歴に残る点は案内文で注意する。
- Ownerの入力欄は自動補完・綴り検査・自動大文字化を止める。Clientは貼り付けの前後のASCII空白だけを除いてから形式を検査し、それ以外の正規化はしない（Serverは厳格なまま）。
- 発行の結果不明では自動で再送しない。状態確認を1回だけ自動で行い、この画面の`codeId`と違えば明示の再発行を案内する。表示中は`visibilitychange`とfocusで状態を確認し、古い表示を消す。Pollingはしない。
- 受諾は押したときに`operationId`を生成し、結果不明なら同じ`operationId`で再試行し、`CONFLICT`なら一覧を取り直して再確認を求める。
- Routeは`/invitations`の1画面に「招待コード」と「届いている招待」を置き、Ownerのコード入力は`/groups`の`myRole = OWNER`の行から開くdialogとする（`/groups/[groupId]`は予約のまま）。

### 10. 開発Composition（10A）

- 開発Composition（`dev/`）への接続は、公開実装の後の別Task（#338）で行う。#307の許可Listと#218の開発用鍵Providerの追補は、#338で論点を示して別のADRとしてOwnerの承認を得る。このADRは開発Compositionを変えない。
- 通常mainは能力を注入しないまま封鎖し、Production Gateを緩めない。#233 R5の「契約と実Security証拠が揃うまで内部PortをHTTPへwireしない」は、#335・#337がFakeの能力で契約を検証し（通常mainは封鎖のまま）、#338が初めて実能力をdevだけに接続して、同じPRで実PGのHTTP経由のV19・V20と`security-reviewer`のpassを得てからMergeする順で満たす。

### 11. Ownerによる招待の確認・取消（11A）

- Ownerが自分のGroupのPending招待を確認・取消する公開契約は、この7操作の範囲外とし、設計Task（#331）でGroup概要の読取契約と一緒に決める。
- コード入力の実装は#331を待たないが、Production有効化の前には#331の成果が必須である。
- 宛先の辞退はDomainにないので提供しない（Open Question）。

### 12. 変えない制約

- code→Actorの検索、preview、登録者検索、Profile照会を提供しない。コード入力の結果とErrorに、宛先のActor、登録の有無、Profile、在籍を出さない。
- コードはGroupやParticipantの権限を持たない。参加は受諾だけで成立する。Invitationの7日・枠予約なし・本人受諾・Owner譲渡後のPending継続（#52）を変えない。
- 既存4認証APIはGraphQLへ移さず、その境界とRate storeを変えない。

### 13. 変えるRule

`docs/engineering/backend.md`の次のRuleを変える。文書の変更は、そのRuleに当たるCodeとTestを変える実装Taskが同じ差分で行う（[文書同期の分担](#文書同期の分担)）。

- 共通GraphQLにはTransport全体の共通処理だけを置く → 共有認証が所有する招待コード3操作のResolverも置く（#335）。
- GraphQLへ認証Mutationを追加しない → 招待コード操作だけを例外として明記する（#335）。
- Context Presentationは`AuthenticatedOperation`の型と公開Errorだけを参照する → 専用leaseの入口（`SessionBoundOperation`）の型も参照できる（#337、#304 §2のAmends）。

## Alternatives

| 論点 | 案 | 採らない理由 |
| --- | --- | --- |
| 1 | 1B: コード3操作を認証HTTP（例: `/auth/recipient-code`）へ | #218の公開面を広げ、OpenAPIとRate policyの追加が要り、Webが2種類のError形を扱う。コード入力のための#304 §1・§2の変更は残る |
| 1 | 1C: 招待専用のREST | GraphQLを業務契約の正本とする方針と二重になる |
| 1 | 1D: コード3操作もGM Presentationに置く | 共有認証が所有するRecordの管理をGMのUse Caseとして公開し、Data Ownerと責務が混ざる |
| 2 | 2B: Union Result | #304の`extensions.code`方式とそろわない |
| 2 | 2C: コード原値をQueryで返す | 再表示禁止（R1）に反する |
| 2 | 2D: コード入力の結果に`version`も返す | 成功再送で作成直後の版が返り、現在の版と誤認させる |
| 3 | 3B: `CONFLICT`も`NOT_FOUND`へまとめる | 正当なOwnerが古い版で入力すると「コードが使えない」と見え、不要な再発行を頼むことになる |
| 3 | 3C: 4人・自己招待・重複を新しいcodeで返す | 宛先の在籍を開示し、公開codeの追補が要る |
| 3 | 3D: 判定順を「Owner・Active→期待版」へ変える | #36の版照合の順序と既存Commandから外れる。誰でもGroupを作ってOwnerになれるので、有効性のoracleは減らない |
| 4 | 4B: Group概要（`Query.group`）を先に設計する | 表示項目とAccess Policyを決める必要があり、範囲を超える（#331で扱う） |
| 4 | 4C: 期待版を入力から外す | #233 R3のfingerprintとIC-PRE-2の変更になる |
| 5 | 5B: #306の索引に種別の列を足す | 在籍と招待の述語を混ぜると、在籍の誤判定がそのまま漏えいになる |
| 5 | 5C: 索引を作らずIDを利用者間で受け渡す | 一覧がなく、受諾のdecrypt 0にはやはり索引が要る |
| 5 | 5D: 認証のコードRecordにInvitationへの参照を残す | 共有認証StoreがInvitationを保存しない（#233 R4）Data Owner違反 |
| 5 | 5E: 載せる集合を保存時の期限で絞る | Writerに業務時刻の判断を持ち込み、読取での除外も結局必要 |
| 5-audit | 一覧の読取ごとにGM Security auditを書く | Durable Audit Storeが未整備で、Audit失敗で一覧全体が使えなくなる |
| 6 | 6B: 人数も返さない／6C: Group名・Owner名を出す／6D: 照合番号を出さない | 満員を事前に知れない／表示属性はDomainになくProfileも保存しない／横取りされた招待と正当な招待を区別できない |
| 7 | 7B: lease前にPeer別と全体／7C: 7A＋7B | Peer抽出（#295）が未決で、Actor単位の鍵生成の乱用を抑えられない |
| 7 | 7D: Rateを掛けない | #233 R5の要求を満たさず、発行の乱用で鍵Providerの資源を消費する |
| 7-S | S2: 0007の表を拡張する／S3: 新しいSchema | 既存4認証APIのRate storeと#218 R-PRE-1・R-DATA-1を変える／Migration系列、DB権限、`pg`の許可Pathを別に決める必要がある |
| 8 | 8B: 最低応答時間を設ける | 遅延と複雑さが増え、DB負荷で崩れ、主なoracle（`CONFLICT`）は消えない |
| 9 | 9B: 前後の空白も除かない／9C: 専用Routeにする | 貼り付けミスが増える／遷移とRouteが増える |
| 10 | 10B: 各公開実装Taskで少しずつdevへ接続／10C: devへ接続しない | #307の追補とSecurity ReviewがTaskごとに分散する／V19・V20のBrowserと実PGの受入ができない |
| 11 | 11B: このDecisionで確認・取消も決める | Group概要やMembership表示の未決事項に依存する |

## Consequences

- Webの送信経路、Error処理、CSRFの取得、no-store、入口制限が1つで済む。コード入力に要る専用leaseの入口を、コード3操作でも使い回せる。
- 共通GraphQLに本人性の入口が2種類（`AuthenticatedOperation`と専用lease）並ぶ。専用leaseはCSRF照合を自分で持つので、照合の位置と結果の型を両方の入口でそろえて保つ必要がある。
- 公開Errorが9 codeになる。Rate表とpolicy行が既存の認証HTTPと2系統になる。
- GMに2つ目の射影索引と用途鍵が増え、Group削除時の0件確認対象が増える。

残Risk:

| 脅威 | 対策 | 残Risk |
| --- | --- | --- |
| 他サイトからの発行・取消・入力・受諾（CSRF） | Origin必須一致、`X-Kakei-Request`、`Sec-Fetch-Site`、lease内のCSRF照合 | なし（Proxy誤設定時もCSRFで二重化） |
| CSRFによる本人のRate予算の消費 | CSRFを予約より先に照合する | なし |
| コードがURL・履歴・referrer・Logへ漏れる | GET禁止、POST Body、no-store、Yogaのlogging停止、WebでURL・Storageへ置かない | OSのClipboard履歴、画面共有、肩越しの覗き見 |
| コードの横取り | 10分TTL、本人の取消・再発行、照合番号、宛先の受諾判断 | 照合番号を確かめずに受諾する宛先 |
| 誤入力、偽の宛先 | Ownerが相手を確認して入力する運用、7日の期限 | Owner側の取消経路がない（#331まで。#331の[Group概要の読取とOwnerによる招待の確認・取消の公開契約](group-overview-and-owner-invitation-cancel-contract.md)で解消し、実装は#358〜#362） |
| コード有効性のoracle | `NOT_FOUND`へまとめる | `CONFLICT`と処理時間で有効性が分かる（コードを持つ者だけ） |
| Groupの存在の列挙 | 非在籍・非宛先は索引miss→復号0→`NOT_FOUND` | 処理時間差がGroupの有無に依存しないことは検証で確かめる |
| 発行の乱用、鍵Providerの資源枯渇 | Actor別3回／分、全体60回／分 | 多数のActor、Window境界のburst（最大2倍）、全体予算の巻き添え、Rate DBへの可用性依存、Peer別予算なし（#295） |
| 二重の受諾・作成 | 原子的commitとoperationの照合 | なし |
| 複数端末の古い表示 | `codeId`の照合と状態確認 | 状態確認までは古いコードが表示される |

Open Question（このADRでは決めない）: 期限切れ索引行を次の書込より前に消す清掃、宛先の辞退、結果不明のまま再読込したときの次の入力が`NOT_FOUND`に見えること（#331で解消する。[Group概要の読取とOwnerによる招待の確認・取消の公開契約](group-overview-and-owner-invitation-cancel-contract.md)のConsequences）、Restore後のGM側Pendingと宛先索引の整合（#286、Production Gate）、退会の受付業務（Production Gate）、本人Pending一覧のSecurity audit（Production Security Gate）。

## Implementation

### Task分割と依存

すべて`develop`向けの通常Branchとする（Epic #202は従来Rule。Epic統合BranchとStackはない）。blocked_byに保存するのは`←`のTask Dependencyだけで、このDecisionへの依存はblocked_byにしない。各Taskは前提のMerge後に最新`develop`から始め、前提が変えた範囲の回帰（認証、GM、Architecture Test、`codegen:check`、`api-docs:check`）を再実行する。

| Task | 内容 | 依存 |
| --- | --- | --- |
| [#330](https://github.com/takeshi-arihori/kakei_app/issues/330) T1a | このADRとADR関係の文書、credential handleの型、発行・取消・使用の専用lease内CSRF照合（`use`はpreflight・create・回復の3つのlease） | なし |
| [#333](https://github.com/takeshi-arihori/kakei_app/issues/333) T1b | コード入力の型付き業務拒否と拒否Auditだけのcommit（usageは`inspect`）、3つのleaseにある4つの再送照合箇所（preflight、create leaseの冒頭、create lease内のコード拒否時、回復）の型付き照合不一致。鍵Providerの障害によるproof検証の失敗は不一致と型付けしない | ← #330 |
| [#332](https://github.com/takeshi-arihori/kakei_app/issues/332) T2 | 招待Rate表（S1）と専用policy行、予約Port・Adapter、専用lease内の予約呼出し（CSRFの後、`use`は1つ目のleaseで1回）、`RATE_LIMITED`、招待Rate表の清掃 | ← #330 |
| [#335](https://github.com/takeshi-arihori/kakei_app/issues/335) T3 | `SessionBoundOperation`、`AuthenticatedOperation`への予約呼出し、コード3 field、SDL、契約Test、Operation catalog | ← #330、#332 |
| [#334](https://github.com/takeshi-arihori/kakei_app/issues/334) T4 | 宛先索引のMigration、Writer、用途鍵Port、Group削除時の0件確認 | ← #330 |
| [#336](https://github.com/takeshi-arihori/kakei_app/issues/336) T5 | 本人Pending一覧のQuery Use Caseと読取Adapter、受諾の事前認可と判定順 | ← #334 |
| [#337](https://github.com/takeshi-arihori/kakei_app/issues/337) T6 | コード入力・本人Pending一覧・受諾のGraphQL公開、`myGroups.version`、Context Presentationの依存表とArchitecture Testの許可 | ← #333、#335、#336 |
| [#338](https://github.com/takeshi-arihori/kakei_app/issues/338) T7 | 開発Compositionへの接続（招待Rate表の清掃の定期実行を含む）、HTTP経由の実PG検証。#307・#218の開発鍵Providerを追補するADRは未承認で、#338で論点を示してOwner承認を得てからReadyにする | ← #335、#337 |
| [#339](https://github.com/takeshi-arihori/kakei_app/issues/339) T8 | 招待コードの発行・表示・コピー・取消の画面 | ← #338 |
| [#340](https://github.com/takeshi-arihori/kakei_app/issues/340) T9 | Ownerのコード入力dialogと照合番号 | ← #338 |
| [#341](https://github.com/takeshi-arihori/kakei_app/issues/341) T10 | 本人宛ての招待一覧と受諾、招待Journey全体の検証 | ← #339、#340 |
| [#331](https://github.com/takeshi-arihori/kakei_app/issues/331) T11 | Ownerが自分のGroupの招待を確認・取消する公開契約の設計（Group概要の読取契約と一緒に）。実装は範囲外 | なし |

- 並行: #330と#331が最初。#330の後に#333・#332・#334を並行できる。#333と#332は同じlease File（`postgres-recipient-code-leases.ts`）を変えるが意味の上では依存しないので、後でMergeする側が最新`develop`へ追従し、重なった箇所を再検証する。#332の後に#335、#334の後に#336。#339と#340は並行できる。
- 約500行を超えそうならI0で縦に切る（候補: #332、#336、#337）。分けたら、依存元のblocked_byとEpic一覧の`←`を新しいTaskへ付け替える。

### 共通部品の担当

- credential handleの型と専用lease内のCSRF照合: #330
- 型付きの業務拒否と照合不一致: #333（`csrf-rejected`と同じ型付き結果の形で足す）
- `RATE_LIMITED`、予約Port、Rate表、専用lease内の予約呼出し: #332（CSRF照合の直後に置く）
- `SessionBoundOperation`と`AuthenticatedOperation`への予約呼出し: #335（handleを作り、`csrf-rejected`を`REQUEST_REJECTED`へ写像する）
- Context Presentationの依存表とArchitecture Testの許可: #337

### #330で実装した内容

- credential handle: 共有認証Applicationの`SessionCredential`（`session-credential.ts`）。Session秘密値と任意のCSRF Tokenを、どちらも正規形（32 byteを表すbase64url 43文字）のときだけ受け付ける。値はModule内のWeakMapに置き、列挙・JSON・文字列化・Copyで外へ出さない。開けるのは`openSessionCredential`だけで、本番Codeで呼べるのは専用lease Adapter（`postgres-recipient-code-leases.ts`）だけとする（`architecture-dependencies.spec.ts`）。
- `RecipientCodeSessionPort`・`RecipientCodeSessionLeasePort`と、GM Applicationの`CreateInvitationFromRecipientCodeCommand`は`sessionSecret: string`の代わりにhandleを受ける。GM Applicationは`isSessionCredential`（中身を開かずに`parse`が作った本物のhandleかを確かめる）で偽のObjectを受け付けず、中身を読まずに専用leaseへ渡す。
- 専用leaseは、有効Sessionの確認の後、Callbackより前に、Session束縛のCSRFとhandleのCSRF Tokenを定数時間で照合する。不一致なら、Callback（コードの発行・取消・消費、Invitationの作成、GM保存）とidleの延長を行わず、`activity`のdeny Audit（理由`csrf-invalid`）だけをcommitして、型付きの拒否`csrf-rejected`を返す。lease障害のAlertは出さない。照合するかどうかはleaseの種類で決める。変更系（発行・取消・`use`の3つのlease）はCSRF Tokenを必須とし、handleにTokenがなければDBを開かずに`csrf-rejected`を返す。
- `use`はpreflight・create・回復の3つのleaseすべてで照合する。preflightの不一致では再送照合・コード検索・新規leaseを行わない。回復のleaseでの不一致は、元の結果不明（`unavailable`）を上書きしない。
- 発行・取消のStoreは`csrf-rejected`をそのまま返し、本人の拒否Auditを重ねない。状態確認（`inspect`・`inspectActor`）はCSRF Tokenを照合せず、Tokenのないhandleでも動き、idleを延長しない。
- 認証の公開Error写像、`SessionBoundOperation`、HTTP・BrowserでのCSRFの検証は#335以降が行う。

### 検証の担当

| 検証 | 内容 | 担当 |
| --- | --- | --- |
| 専用leaseの実PG | lease内のCSRF照合（`use`の3つのleaseすべて）。不一致なら発行・消費をせずdeny Auditだけ | #330 |
| 専用leaseの実PG | createの型付き拒否（コード未消費、業務不変、usageは`inspect`）、判定順（古い版の在籍者は`CONFLICT`、現在の版の非Owner・Closing・Archivedは`NOT_FOUND`）、4つの再送照合箇所の型付き照合不一致（業務書込なし、拒否Auditだけをcommit、lease障害Alertなし） | #333 |
| Rateの実PG | 最終枠、2接続、rollbackで戻らない、障害時fail-closed、CSRF不一致で予約しない、`use`は回復のleaseを含めて予約1回、再送hitでも消費、招待Rate表の清掃 | #332 |
| `AuthenticatedOperation`経由の予約（Fakeの能力） | 受諾はCSRF照合の後に予約する、予約で拒否したら業務を実行しない、既存の`createGroup`・`myGroups`には予約を掛けない | #335（予約呼出し）、#337（一覧・受諾） |
| 契約（Unit、Fakeの能力） | 各fieldの入力検査、内部結果から公開codeへの写像の全件、CSRF不一致で業務を実行しない、能力未注入で`SERVICE_UNAVAILABLE`、入口制限、V19のHTTP前提 | #335（コード操作）、#337（GM操作） |
| 宛先索引の実PG | 書込（作成、受諾、取消、Owner譲渡、Close、Archive、Retention削除）、複数Pendingの1件受諾で行が消える、ADR #55 §7の0件確認 | #334 |
| 一覧・受諾の実PG | 一覧のdecrypt 0・再認可・想定内除外とAlertの区別、受諾の事前認可（非宛先は復号0で`CONFLICT`なし、Lock後の索引の再照合）、V04、V20のPG部分 | #336 |
| HTTP経由の実PG | 開発Compositionで実能力を接続し、V19のHTTP部分とV20を`/graphql`経由で通す。Rate超過、処理時間差の計測（記録だけ）。R5のwiring Gate | #338 |
| V19のBrowser | URL・Storage・consoleへの漏れ、明示コピー、発行の結果不明で自動再送しない、Tabへ戻ったら古い表示を消す | #339、#340 |
| V20のBrowserと全Journey | 発行→一度だけ表示→明示コピー→Ownerの入力→照合番号→宛先の一覧→受諾→`/groups` | #341 |
| Accessibility | axe、キーボード操作、dialogのfocus、`aria-describedby`、`aria-live="polite"` | #339、#340、#341 |
| 独立Security Review | 実装PRごとに`security-reviewer`。このADRは#330のPRで対象にする | 全実装Task |

未実施として残すもの: ProductionのPeer抽出・Proxy、実Google、処理時間の均一性、負荷と容量、Productionの鍵Provider、Restore中の公開経路の挙動（Production Gate）。

### 文書同期の分担

Ruleや説明の記述は、そのRuleに当たるCodeとTestを変える差分で一緒に変える。

| Task | 文書 |
| --- | --- |
| #330 | このADR、ADR一覧、Amends先の「Amended By」行とSupplements先の「Supplemented by」行、`docs/security/invitation-code-lifecycle.md`（R2の内部保存結果と公開結果の区別、宛先本人のPending一覧と受諾の文、R5、B5の参照）、`docs/product/design-gates.md`、共有認証Application READMEの`RecipientCodeSessionPort`の責務、認証postgres READMEの`use`の順序（CSRF照合の位置）、GM Application READMEの入力 |
| #333 | 認証postgres READMEの回復時の扱い、GM Application READMEのCallbackの扱い |
| #332 | 共有認証Application READMEの予約Port、認証postgres READMEの予約の位置、認証のMigration README、`docs/security/authentication-http-boundary.md`（招待Rateの節、業務GraphQLの節の「8 code」「RateはProduction Gate」）、OpenAPIの「eight codes」、`docs/api/graphql-contracts.md`の公開Errorの種類数と「Rate limitはProduction Gate」、`docs/api/README.md`・`apps/api/README.md`・`backend.md`の公開Errorの種類数 |
| #335 | SDL、Operation catalog、OpenAPIのlease記述、`docs/api/README.md`の公開Operation一覧、`backend.md`の共通GraphQLのRule・公開Operation一覧・実装状況の表、`authentication-http-boundary.md`の「activity lease」「actorSubjectだけ」、共有認証Application READMEのTrace |
| #334、#336 | GMのMigration README、GM Application README、GM Infrastructure README |
| #337 | SDL、Operation catalog、GM GraphQL Presentation README、`docs/api/README.md`の公開Operation一覧、`backend.md`の依存表・公開Operation一覧・実装状況の表、Architecture Test、共有認証Application READMEのTrace |
| #338 | 開発Runbook、`backend.md`の`dev/`とRuntimeの行、`apps/api/README.md`のRuntimeの段落、共有認証Application READMEのTrace、#307の追補ADR |
| #339〜#341 | `docs/product/mvp-web-group-management-inventory.md` |

## Review Trigger

- Peer抽出（#295）が決まったとき: lease前のPeer別Rate（7B・7C）を再評価する。
- Production Security Gate: 本人Pending一覧のSecurity audit（5-audit）、Rateの数値と全体予算、処理時間差、照合番号の運用を再評価する。
- #331でGroup概要の読取契約を決めたとき: 一覧の表示項目、照合番号、Owner側の取消経路との関係を見直す（見直した結論は[Group概要の読取とOwnerによる招待の確認・取消の公開契約](group-overview-and-owner-invitation-cancel-contract.md)の§14。本人Pending一覧の表示項目は変えない）。
- 専用leaseの入口（`SessionBoundOperation`）やcredential handleを招待以外の操作へ使う要求が出たとき。
- 宛先索引の期限切れ行が候補上限（50件）に近づく兆候、またはRate超過の実測で数値やWindowが合わないと分かったとき。
- GMのRestore（#286）でGM側のPending Invitationと宛先索引の整合を決めるとき。
