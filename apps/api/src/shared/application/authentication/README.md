# 共有認証Application

ログイン試行・Actor対応・Sessionの技術Use CaseとPortを置く。本人性は有効Sessionから解決し、GroupのRole・Invitation・業務判断は各Contextが所有する。

## 招待コードのPolicyと契約（#236）

[Accepted設計](../../../../../../docs/security/invitation-code-lifecycle.md)のR1〜R4に対応する内部部品。#236自身はPolicy/型だけを対象とする。暗号は#238、専用leaseは#239の実装Traceを参照し、公開APIや実GM統合の完成とは区別する。

| 部品 | 責務と限界 |
| --- | --- |
| `recipient-code-input.ts` | await前にcanonical 43文字を同期検証し、独立した32-byte入力値を作る。trim・大小変換・非canonical末尾bitを許可しない。秘密値を列挙可能なPropertyやJSONへ展開せず、暗号Adapterには毎回Copyを渡す。メモリの強制消去を保証するものではない |
| `recipient-code-record.ts` | 最小Inventory・用途別byte型・固定失敗。未知field・状態/日時/版/byte長を検証してCopyする。構造検証はMAC/epoch/本人認証の代替ではない。配列は独立Copyであり、MAC検証は#238以降が担う |
| `recipient-code-policy.ts` | 非負safe integerのClock、10分期限の等値拒否、Issuedからの一方向終端化、再発行計画。渡されたactive Actor/epochはtrusted factsでありPolicyが認証したとは扱わない。旧Issuedを変更せず置換計画を返し、新行/Auditと全rollbackできる保存境界へ渡す |
| `recipient-code-ports.ts` | 発行・取消・状態確認・初回消費と成功再送の内部契約。消費handle、GM保存証跡、確定本文、検索/MAC/Audit出力を別の型にする。Brandは誤用検出だけで、偽造・別Scope・二重受付の実行時拒否は#239の非公開registryで実証する |

一Actor一IssuedはPolicyが受け取る唯一の旧Recordと新規発行計画、#237の制約、#239/#240のActor排他Lockと共通commitで成立させる。PolicyのUnit Testだけで競合や保存の原子性を保証しない。

新規作成ではGMの現在Owner・Group版・人数等を別途検証する。成功再送はcaller-only preflightと専用lease内で共通GM operationを照合し、保存proof世代で元の内容を検証する。期限切れ/清掃済みコード・宛先無効・Owner喪失を理由に既存成功を誤拒否せず、現在有効なcaller Sessionは必須とする。再送でPolicyの消費を再実行しない。

取消は本人保有照合後だけAlreadyInactiveを返す。不在行の所有をPolicyが判定することはできず、他人のcodeIdとの外部差異を公開しない責務はAdapter/公開契約へ残る。コード取消は作成済みInvitationを消さない。logoutだけでコードを失効させる入力もPolicyへ追加しない。

## 契約と検証Trace

| 設計 / Done Criteria | #236の検証 | 後続で必要なEvidence |
| --- | --- | --- |
| V01 / IC-PRE-2 | 正規形、独立Base64url実装との256合成入力の一致、空白/Unicode/padding/末尾bit/大小の区別、入力と配列のCopy | HTTPでの形式拒否・Store非呼出しは#246後の公開実装 |
| V02 / IC-PRE-4 | 10分期限の直前・等値・後、Clock/版overflow、Actor/epoch不一致 | Lock待機と最終serialize時点の再確認は#239/#243 |
| V03/V07 / IC-INV-2/FAIL-1 | 再発行/消費/取消計画、全終端状態、不変な旧Issued、disabled拒否 | 2接続の排他、一回消費・MAC・Audit・GMとの共通rollbackは#239〜#243 |
| R4 / IC-FAIL-2 | 最小Inventoryの形、未知field/status・不正Metadata・用途型の拒否 | 暗号認証・差替え検知は#238、実PG制約は#237 |
| V11 / IC-POST-2 | 再送と消費を分けたPort、opaque handleと確定本文の型検査 | GM共通namespace・保存proof世代・原子的な成功再送は#241〜#243 |

Testは合成入力のみ。`recipient-code-policy.spec.ts`は純粋判断、`recipient-code-ports.spec.ts`は型契約、既存`architecture-dependencies.spec.ts`は依存方向を検証する。SQL/Schema/既存認証Port/Invitationの7日・受諾契約は変更しない。清掃/Restore・具体Provider/Production Gate完了前に通常main・Production・HTTPへ接続しない。開発（Dev）は、[招待の開発Composition ADR](../../../../../../docs/adr/development-composition-recipient-invitation.md)（#338）に従って使い捨て開発Compositionだけへ接続し、コードの清掃・Actor削除・Restoreは開発へも接続しない。

## 専用本人性lease（#239）

`RecipientCodeSessionLeasePort`は発行/取消向け本人Actor排他leaseと、caller-only再送照会→新規caller/recipient共有leaseを分ける内部入口である。Callbackへ渡すActorはSessionから解決し、宛先facts/消費handleはLock/MAC/epoch/lookup検証後にだけ発行する。Sessionとコード期限を全blocking Lock後と本文確定/commit前に再検証する。GroupのOwner/版/人数/本人受諾を共有認証へ移さない。

GM key-state準備/保存証跡と認証の消費WriterはInfrastructure/Compositionの登録能力で接続する。[Store/Scope契約](../../infrastructure/authentication/postgres/README.md#239-コード専用session-lease)に能力分離と失敗契約を記載する。実GM Adapterなしの正例は合成参加者であり、#240のStore本文、#241のGM Command、#242の実Adapter、#243のコード消費/両Audit原子性を代替しない。状態照会のidle非更新入口と管理Storeは#240で追加する。清掃/Restore/公開接続は後続Taskに残す。

## コード管理契約（#240）

[管理Store](../../infrastructure/authentication/postgres/README.md#240-コードの発行取消状態確認)が発行/再発行/取消/状態確認を実装する。`inspectActor`は本人Actorの共有Lockと有効Sessionを検証し、idleを更新しない専用入口で、CSRFを照合しない。`withActor`の管理排他/idle更新と分け、状態照会のためGM登録を要求しない。発行の秘密値はcommit確認後だけ、状態照会はcodeId/state/expiresAtだけ。COMMIT結果不明を失敗確定とせず、自動再発行/原値復元は行わない。

`RecipientCodeStateKeyAllocationPort`は読取Cryptoと独立した明示発行能力。codeId/束縛Actor/世代/期限に一致する固定Ackを要求し、新Recordはcreated=trueだけを受理する。旧Record再MAC用の既存鍵はcreated=falseで再確認できるが、再生成/上書き/破棄Scope復活は認めない。孤立Scopeも有限期限の全世代inventoryに残し、#244/#245の清掃/Restoreと本番ProviderのEvidenceへ引き継ぐ。共有認証からGMの型/Domain/SQLを参照しない。


## Session credential handleとlease内のCSRF照合（#330）

`RecipientCodeSessionPort`・`RecipientCodeSessionLeasePort`の本人性の入力は、Session秘密値の文字列ではなく`session-credential.ts`の`SessionCredential`とする。正規形（32 byteを表すbase64url 43文字）のSession秘密値と任意のCSRF Tokenだけを受け付け、値はModule内のWeakMapに置いて列挙・JSON・文字列化・Copyで外へ出さない。開けるのは専用lease Adapterだけで、PresentationやGM Applicationは中身を読まずに渡す。本物のhandleかどうかは`isSessionCredential`で中身を開かずに確かめる。変更系（`withActor`と`use`の各lease）はCSRF Tokenを必須とし（Tokenがなければ接続前に拒否する）、有効Sessionの確認後、Callbackより前にCSRFを照合し、不一致なら型付きの`RecipientCodeCsrfRejected`（`csrf-rejected`）を返す。状態確認の`inspectActor`はCSRFを照合しない。公開契約は[ADR](../../../../../../docs/adr/recipient-invitation-public-contract.md)、実PG検証は[認証保存README](../../infrastructure/authentication/postgres/README.md#239-コード専用session-lease)へTraceする。

## 招待操作のRate予約（#332）

`invitation-rate-ports.ts`の`InvitationRate.reserve(operation, actorSubject, signal)`は、[ADR](../../../../../../docs/adr/recipient-invitation-public-contract.md)§7の招待6操作（`recipient-code-issue`・`recipient-code-inspect`・`recipient-code-revoke`・`recipient-code-use`・`pending-invitation-list`・`invitation-accept`）の予算を、本人性を確立したActorについて1回予約する。結果は`allowed`・`limited`・`unavailable`の3つで、待ち時間を返さない。実装は[認証保存README](../../infrastructure/authentication/postgres/README.md#招待操作のrate332)の`createPostgresInvitationRate`。

`RecipientCodeSessionLeasePort`は予約する操作を引数で受ける（`withActor`は発行か取消、`inspectActor`は状態確認か、業務でない拒否Audit用の`null`）。`use`はpreflightのleaseだけで`recipient-code-use`を予約する。超過は型付きの`RecipientCodeRateLimited`（`rate-limited`）で、`RecipientCodeSessionPort`の発行・取消・状態確認・`use`と、GMのコード入力Use Caseがそのまま返す。公開code`RATE_LIMITED`への写像と、一覧・受諾の`AuthenticatedOperation`への予約は#335が行う。

## GraphQLへの公開（#335）

招待コードの発行・状態確認・取消は、共通GraphQLの[`recipient-code-resolvers.ts`](../../../presentation/graphql/recipient-code-resolvers.ts)が`RecipientCodeSessionPort`の`issue`・`inspect`・`revoke`を呼んで公開する。[`session-bound-operation.ts`](../../../presentation/graphql/session-bound-operation.ts)が`SessionCredential.parse`でhandleを作り（CSRF TokenはMutationだけ）、型付きの`unauthenticated`・`csrf-rejected`・`rate-limited`・`unavailable`を公開Errorへ写像する。共通GraphQLは`openSessionCredential`を呼ばない。一覧・受諾は`AuthenticatedOperation`が`InvitationRate.reserve`をlease内のCSRF照合の直後に1回呼ぶ（fieldへの適用は#337で、Group ManagementのPresentationが`pending-invitation-list`・`invitation-accept`を指定する）。GMのコード入力（#337）も`SessionBoundOperation`でhandleを作り、`RecipientCodeSessionPort.use`を呼ぶGM Use Caseへ渡す。型付きの`unavailable-to-actor`・`conflict`・`operation-mismatch`は#337がGMの公開Error写像で`NOT_FOUND`・`CONFLICT`・`OPERATION_MISMATCH`にする。契約は[Operation catalog](../../../../../../docs/api/graphql-contracts.md)へTraceする。

## 内部共通commit（#243）

`RecipientCodeSessionPort.use`は任意のAbortSignalを実leaseへ渡せる。GM型/SQLを共有Applicationへ追加せず、[内部Composition](../../../recipient-invitation-runtime.ts)が実lease/消費Writer/GM Serviceを同registryで接続する。消費Policyは一度の終端計画だけを返し、新MAC/CAS/両Audit/commitを自ら実行しない。実PG検証は[認証保存README](../../infrastructure/authentication/postgres/README.md#243-実コード消費と内部composition)へTraceする。#244/#245の保守/復旧、#246以降の公開契約と本番Gateは残る。

## コード保守のPort契約（#266）

[Accepted ADR](../../../../../../docs/adr/recipient-code-maintenance-key-inventory.md)のD1/D3/D4/D5に対応する契約で、Actor削除統合は`recipient-code-actor-deletion.ts`（D2）が持つ。`AuthenticationKeyScope`・DEK Port・codec・`authenticationMaintenanceScope`は変更しない。通常main/Dev/Productionと`recipient-invitation-runtime.ts`へwireしない（`architecture-dependencies.spec.ts`で検査する）。

| 部品 | 責務と限界 |
| --- | --- |
| `recipient-code-maintenance-ports.ts` | コード専用の`RecipientCodeKeyScope`、1 ticket=1 codeIdの票、保守Port（`blockActor`/`scopePage`/`prepare`/`find`/`pending`/`byOperation`/`scopes`/`complete`）。Providerが満たす契約を定義する |
| `recipient-code-maintenance-guard.ts` | Portの応答を信頼せず検証する入口。全世代を閉じる`close`も持つ。検証失敗とProvider障害は固定の`RecipientCodeUnavailable`へ揃え、原因を外へ出さない |
| `recipient-code-cleanup-service.ts` | コード清掃の内部入口（#258、#259）。`run`が小Batch、`cleanOne`が1件。ticket→行除去→全世代closure→0-row→完了の順で進め、未達と確定した不一致では封鎖する。`dueAt`到達と0-rowはここで確認し、範囲は[Runbook](../../../../../../docs/operations/invitation-code-retention-restore.md#259-コード清掃の小batchと封鎖)に記載する |
| `recipient-code-actor-deletion.ts` | Actor削除へのコード参加（#260）。`register`が封鎖→固定snapshot→ticket登録、`finish`が行除去→全世代closure→0-row→再snapshotの照合を行う。範囲は[Runbook](../../../../../../docs/operations/invitation-code-retention-restore.md#260-actor削除へのコード参加)に記載する |
| `recipient-code-restore-discard.ts` | Restoreへのコード参加（#284）。Restore runを所有operationとし、初回fence閉鎖UTCを`dueAt`にして固定snapshot→未知行の照合→ticket登録・採用→行除去→全世代closure→0-row→再snapshot→コード表全体の0-rowを確定し、closure集合を返す。DB境界`RecipientCodeRestoreDatabase`もここで定義する。範囲は[Runbook](../../../../../../docs/operations/invitation-code-retention-restore.md#284-restoreへのコード参加)に記載する |
| `recipient-code-key-lifecycle.ts` | `allocate`はActorへ束縛する。封鎖後とticket登録済みcodeIdへの追加`allocate`は、同一Descriptorの再確認と再MACを含めて`unavailable`とする |

ticketの規則は次のとおり。

- `prepare`はfindの結果を`expected`へ渡すCASとする。結果は`created`/`resumed`/`adopted`/`satisfied`の4種で、重複ticketを作らない。
- `dueAt`は`allocate`が保持する`expiresAt`を超えない。超える要求はProviderが拒否する。例外はRestoreの`basis: 'restore-fence'`だけで、初回fence閉鎖UTCを起算とするので`expiresAt`より後の`dueAt`を受理する（ADR #278 論点7、2026-11-15 Owner Decision）。既存ticketの窓は、この場合も前倒しだけを認める。guardは未知の`basis`をProviderへ渡さず拒否する。
- 採用時の`dueAt`は所有側と採用側の最小値、`deadline`は`dueAt+24h`で、前倒しだけを認める。窓の変更、採用の記録、完了で版が1つ上がる。
- 完了済みticketの`prepare`は窓を動かさず、採用だけを記録する`satisfied`を返す。
- closureの`operationId`は採用経由でも常に所有operationとする。guardは`verifyClosure`に加えて全世代の`destroyed`も照合する。DB 0-rowと`dueAt`到達の確認はguardの外で、各入口（`recipient-code-cleanup-service`、Actor削除、Restore）が行う。`verifyComplete`は再検証したclosureを返す（Restoreが`evidenceDigest`へ入れる）。完了済みticketのscopeは`scopes`で解決し、`scopePage`が完了済みscopeを残すかに依存しない。

`scopePage`は票のないscopeも含む固定snapshotを返す。guardは件数、重複、Actor条件、cursorの発行元をPageをまたいで検証し、完全性を保証できない`unavailable`を空の成功へ読み替えない。ただしProviderが全件を隠して空のsnapshotを主張する嘘はguardでは検出できず、完全列挙と封鎖の線形化は実ProviderのProduction Gateに残る。Actor削除は外部Completeの前に再snapshotと`byOperation`を照合する（`recipient-code-actor-deletion.ts`）。
