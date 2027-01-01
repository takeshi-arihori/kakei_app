# GraphQL Operation契約

## 目的と正本境界

このcatalogは、実装済みのtop-level GraphQL OperationをUse Case、認可、失敗、TestへTraceする。GraphQL Type、Field、Input、Resultの構造は[`apps/api/schema.graphql`](../../apps/api/schema.graphql)を正本とし、この文書へSDLを複製しない。

OperationをSchemaへ追加・変更・削除するTaskは、同じ差分で対応entryとTest参照を更新する。未実装Operationを先行記載せず、未決の認証Provider、公開Error code、Pagination、Complexity、Rate limitは`Proposed`または`Open Question`として明示し、Accepted扱いしない。

Knowledge Stateは次の3値だけを使う。

- `Confirmed`: 現行Schema、実装、TestまたはAccepted Decisionで確認できる
- `Proposed`: TaskまたはADRで提案中であり、現行契約ではない
- `Open Question`: 判断根拠またはOwner Decisionが不足している

各`Query.<field>`／`Mutation.<field>` entryには、`Context`、`Use Case`、`Actor`、`Authorization`、`Input`、`Result`、`Error`、`Idempotency`、`Concurrency / Retry`、`Compatibility`、`Schema`、`Implementation`、`Test`を1件ずつ記載する。

## Query.apiStatus

- Knowledge State: Confirmed
- Context: Shared API。業務Bounded Contextに属さない疎通確認
- Use Case: ClientがGraphQL endpointの疎通状態を確認する
- Actor: 現行のGraphQL transportへ到達できるClient。本人性は要求しない（認証leaseを開かない未認証field）
- Authorization: 業務認可なし。共通GraphQL境界のRequest前提（`X-Kakei-Request: 1`、Originは存在すれば設定Originと完全一致、`Sec-Fetch-Site`は存在すれば`same-origin`）だけを満たす（[業務GraphQLの認証境界ADR](../adr/business-graphql-authentication-boundary.md)）
- Input: 引数なし。HTTP request envelopeは[`openapi.yaml`](openapi.yaml)を参照する
- Result: `ApiStatus!`を返す。Type／Field構造はSchemaを参照する
- Error: Operation固有の業務Errorはない。構文・検証・上限違反は[入口制限](#入口制限)の`INVALID_REQUEST`（400）、Request前提（`X-Kakei-Request`・Origin・`Sec-Fetch-Site`）の違反は403＋`REQUEST_REJECTED`。予期しないErrorは`NODE_ENV`に関係なく`SERVICE_UNAVAILABLE`へmaskし、`originalError`を出さない。公開Errorは9 code・固定文・requestIdだけ
- Idempotency: 状態を変更しないQueryで、operation IDまたはidempotency keyを使用しない
- Concurrency / Retry: 共有状態を変更しないため同じQueryを再実行できる。再試行Policyは採用していない
- Compatibility: Field名またはResult型の変更はSDL変更としてReviewする。Versioning方針は未決であり、このentryでは採用しない
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`resolvers.ts`](../../apps/api/src/presentation/graphql/resolvers.ts)
- Test: [`app.spec.ts`](../../apps/api/src/app.spec.ts)、[`graphql-entry-authentication.spec.ts`](../../apps/api/src/presentation/graphql/graphql-entry-authentication.spec.ts)

## Mutation.createGroup

- Knowledge State: Confirmed
- Context: Group Management（[Group一覧ADR](../adr/group-create-and-my-group-list-contract.md) §1、#312）
- Use Case: ログインした本人がGroupを作成し、作成者が最初のActive ParticipantかつOwnerになる（`GroupCommandService.createGroup`）
- Actor: 認証lease（`activity`）の`actorSubject`だけ。Inputに`actorSubject`・Role・Participantを持たせない
- Authorization: 業務GraphQLの共通境界（`X-Kakei-Request`、一致Origin必須、canonical形式の`X-CSRF-Token`、lease内のSession束縛CSRF照合。[業務GraphQLの認証境界ADR](../adr/business-graphql-authentication-boundary.md)）を通った本人なら作成できる。Group単位の認可はない
- Input: `CreateGroupInput.operationId`だけ。小文字canonicalのUUIDv4以外は、本人性とCSRFを確かめた後にUse Caseを呼ばず`INVALID_INPUT`
- Result: `CreateGroupResult.groupId`だけ。`participantId`・`version`は返さない
- Error: `AUTHENTICATION_REQUIRED`、`REQUEST_REJECTED`、`INVALID_INPUT`、`OPERATION_MISMATCH`（同じ`operationId`を別Commandで使用済み）、`SERVICE_UNAVAILABLE`（`UNAVAILABLE`、`GROUP_ALREADY_EXISTS`、その他のApplication Error、想定外例外、業務commit後の認証commit失敗による結果不明、Use Case未注入）。写像は[`group-public-error.ts`](../../apps/api/src/group-management/presentation/graphql/group-public-error.ts)の1 Module。構文・検証違反（未知のInput field等）は[入口制限](#入口制限)の`INVALID_REQUEST`
- Idempotency: 同じActor・同じ`operationId`の再送は最初と同じ`groupId`を返す（Use Caseの既存再送照合）。別のActorには結果を返さず、再送の成功は一覧の閲覧権限を与えない
- Concurrency / Retry: Clientは作成の1回の意図ごとに`crypto.randomUUID()`で生成し、結果不明（`SERVICE_UNAVAILABLE`、通信断）では同じ値で再送する。成功または確定Errorの後は破棄する
- Compatibility: 結果へのGroup要約の追加は互換的に行える。Field名・型の変更はSDL変更としてReviewする
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`group-management-resolvers.ts`](../../apps/api/src/group-management/presentation/graphql/group-management-resolvers.ts)、[`group-graphql-mapping.ts`](../../apps/api/src/group-management/presentation/graphql/group-graphql-mapping.ts)、[`use-case-inputs.ts`](../../apps/api/src/group-management/application/use-case-inputs.ts)。Use Caseは`createApp`の`groupManagement`へ注入する（開発Compositionへの注入は#314）
- Test: [`group-management-graphql.spec.ts`](../../apps/api/src/group-management/presentation/graphql/group-management-graphql.spec.ts)（Fakeの認証能力とUse Case）、[`app.spec.ts`](../../apps/api/src/app.spec.ts)。実DBでの作成と再送は#314
- Web Client（#315）: BrowserのClient Componentが同一Originの`/graphql`（[`app/graphql/route.ts`](../../apps/web/app/graphql/route.ts)、developmentだけ固定loopbackへ転送）へ送る。CSRF Tokenは`/auth/session`から得る。操作IDの保持と再送は[`group-creation-controller.ts`](../../apps/web/src/features/groups/group-creation-controller.ts)（寿命は共通の[`operation-id.ts`](../../apps/web/src/shared/lib/operation-id.ts)、#362）、送信は[`create-group-client.ts`](../../apps/web/src/features/groups/graphql/create-group-client.ts)（同一Originへの送信は共通の[`business-graphql-browser.ts`](../../apps/web/src/shared/graphql/business-graphql-browser.ts)、#339）。Server Actionsは使わない

## Query.myGroups

- Knowledge State: Confirmed
- Context: Group Management（[Group一覧ADR](../adr/group-create-and-my-group-list-contract.md) §2〜§4、#308・#312）
- Use Case: ログインした本人が、いま参照できる自分のGroupを一覧で確認する（`MyGroupQueryService.listMyGroups`）
- Actor: 認証lease（`activity`）の`actorSubject`だけ。引数なし
- Authorization: 業務GraphQLの共通境界（`X-Kakei-Request`、Originは存在すれば一致、CSRF不要）を通った本人。一覧の対象と再認可（Archived以外は自分のActive Participant、ArchivedはownerAtArchiveだけ）はApplicationが行う
- Input: なし
- Result: `MyGroupList`（`items`と`hasMore`）。各要素は`groupId`、`lifecycle`（ACTIVE／CLOSING／CANCELING／ARCHIVED）、`myRole`（OWNER／PARTICIPANT）、`activeParticipantCount`、`createdAt`、`joinedAt`、`deleteEligibleAt`（Archivedだけ値あり）、`version`（読取PortがLock後に照合したGroupの版。Ownerのコード入力の期待版に使う。[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §4、#337）。時刻はRFC 3339 UTC（ミリ秒）。作成の新しい順（同時刻は`groupId`昇順）に最大50件。空は`items: []`・`hasMore: false`
- Error: `AUTHENTICATION_REQUIRED`、`REQUEST_REJECTED`、`SERVICE_UNAVAILABLE`（読取障害、Application Error、写像できない値（`Int`の範囲外の版・人数を含む）、想定外例外、Use Case未注入。一部だけは返さない）。非在籍のGroupは含まれないだけで、`NOT_FOUND`を使わない
- Idempotency: 状態を変更しないQuery。認証leaseのidle延長だけが起こる
- Concurrency / Retry: 同じQueryを再実行できる。読取の固定版照合は読取Port（#310）が行う
- Compatibility: cursor pagination（`after`引数と`endCursor`）は後から互換的に追加できる。Group名等の表示属性は未提供。`version`は#337で互換的に追加した（#305 §2のAmends）
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`group-management-resolvers.ts`](../../apps/api/src/group-management/presentation/graphql/group-management-resolvers.ts)、[`group-graphql-mapping.ts`](../../apps/api/src/group-management/presentation/graphql/group-graphql-mapping.ts)、[`list-my-groups.ts`](../../apps/api/src/group-management/application/use-cases/list-my-groups.ts)。PostgreSQLの読取Adapterは#310、開発Compositionへの注入は#314
- Test: [`group-management-graphql.spec.ts`](../../apps/api/src/group-management/presentation/graphql/group-management-graphql.spec.ts)、[`list-my-groups.spec.ts`](../../apps/api/src/group-management/application/use-cases/list-my-groups.spec.ts)、[`app.spec.ts`](../../apps/api/src/app.spec.ts)。実DBでの一覧は#310・#314、`version`の固定版は[`my-group-list-reader.integration.spec.ts`](../../apps/api/test/my-group-list-reader.integration.spec.ts)
- Web Client（#315）: `/groups`のServer Componentが[`my-groups-server.ts`](../../apps/web/src/features/groups/graphql/my-groups-server.ts)（`server-only`）からServer間で送る。Cookieの選別と送信は共通の[`business-graphql-server.ts`](../../apps/web/src/shared/graphql/business-graphql-server.ts)（#339）が行う。開発Session Cookie 1つだけを転送し、`X-Kakei-Request: 1`を付け、Originを付けず、no-store。development以外ではAPIへ接続しない

## Query.myRecipientCode

- Knowledge State: Confirmed
- Context: 共有認証（Bounded Contextに属さない招待コードの技術操作。[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §1・§2、#335）
- Use Case: ログインした本人が、自分の招待コードの最新Recordの状態を確認する（`RecipientCodeSessionPort.inspect`）
- Actor: 専用lease（`inspect`。idleを延長しない）が確かめた本人だけ。引数なし。Resolverは`SessionBoundOperation`でCSRFなしのcredential handleを作って渡すだけで、中身を読まない
- Authorization: 業務GraphQLの共通境界（`X-Kakei-Request`、Originは存在すれば一致、CSRF不要）を通った本人。本人のRecordだけを返す
- Input: なし
- Result: `RecipientCodeStatus`（`codeId`、`state`＝ISSUED／CONSUMED／REPLACED／REVOKED／EXPIRED、`expiresAt`）または`null`（本人のRecordがない）。時刻はRFC 3339 UTC（ミリ秒）。原値は返さない（R1）。`CONSUMED`は「Ownerが入力済み」の案内に使い、相手のGroupやOwnerを返さない
- Error: `REQUEST_REJECTED`（`X-Kakei-Request`・Origin・`Sec-Fetch-Site`のRequest前提の違反。実行前の403で`data`なし）、`AUTHENTICATION_REQUIRED`（Cookieなし・形式不正、失効等）、`RATE_LIMITED`（Actor別30／分、全体600／分。専用lease内で予約）、`SERVICE_UNAVAILABLE`（障害、写像できない状態・時刻、想定外例外、能力未注入）。nullable fieldなので、実行中のError（403以外）では`data.myRecipientCode`が`null`になる
- Idempotency: 状態を変更しないQuery。予約だけが消費される
- Concurrency / Retry: 同じQueryを再実行できる。発行の結果不明の後に1回だけ自動で確認し、Pollingはしない（ADR §9）
- Compatibility: 状態の追加はenumの変更としてReviewする。Field名・型の変更はSDL変更としてReviewする
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`recipient-code-resolvers.ts`](../../apps/api/src/presentation/graphql/recipient-code-resolvers.ts)、[`session-bound-operation.ts`](../../apps/api/src/presentation/graphql/session-bound-operation.ts)。能力は`createApp`の`recipientCodes`へ注入する（#338で開発Compositionだけが注入する）。通常mainは未注入で封鎖する
- Test: [`recipient-code-graphql.spec.ts`](../../apps/api/src/presentation/graphql/recipient-code-graphql.spec.ts)（Fakeの能力）、[`session-bound-operation.spec.ts`](../../apps/api/src/presentation/graphql/session-bound-operation.spec.ts)、[`app.spec.ts`](../../apps/api/src/app.spec.ts)。専用leaseとRateの実PGは#330・#332、HTTP経由の実PGは#338の[`recipient-invitation-local-runtime.integration.spec.ts`](../../apps/api/test/recipient-invitation-local-runtime.integration.spec.ts)、Browserは#339の[`invitations.e2e.ts`](../../apps/web/e2e-auth/invitations.e2e.ts)
- Web Client（#339）: `/invitations`のServer Componentが[`recipient-code-server.ts`](../../apps/web/src/features/invitations/graphql/recipient-code-server.ts)（`server-only`）からServer間で送り、初期表示にする。画面へ戻ったとき（`visibilitychange`・focus・bfcacheからの`pageshow`）と発行の結果不明の後は、Browserが[`recipient-code-client.ts`](../../apps/web/src/features/invitations/graphql/recipient-code-client.ts)から同一Originの`/graphql`へ送る。応答の検査は[`recipient-code-response.ts`](../../apps/web/src/features/invitations/graphql/recipient-code-response.ts)

## Mutation.issueRecipientCode

- Knowledge State: Confirmed
- Context: 共有認証（[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §1・§2、#335）
- Use Case: ログインした本人が招待コードを発行する。明示の再発行も同じfieldで、旧Issuedは同じcommitでReplacedになる（R1、`RecipientCodeSessionPort.issue`）
- Actor: 専用lease（`activity`）が確かめた本人だけ。Inputなし
- Authorization: 業務GraphQLの共通境界（`X-Kakei-Request`、一致Origin必須、canonical形式の`X-CSRF-Token`）を通り、専用lease内でSession束縛CSRFと一致した本人
- Input: なし
- Result: `IssueRecipientCodeResult`（`code`＝base64url 43文字の原値、`codeId`、`expiresAt`）。原値は発行commit後のこの応答でだけ1回返し、再表示しない（R1）。Server側は応答へ写した後に原値のCopyを0で消す
- Error: `REQUEST_REJECTED`（Request前提・Origin・CSRF形式の違反は実行前の403、専用lease内のCSRF不一致は200）、`AUTHENTICATION_REQUIRED`、`RATE_LIMITED`（Actor別3／分、全体60／分）、`SERVICE_UNAVAILABLE`（障害、commit結果不明、写像できない値、想定外例外、能力未注入）。Errorには原値・`codeId`を含めない
- Idempotency: operation IDを持たない。呼ぶたびに新しいコードを発行し、前のIssuedをReplacedにする
- Concurrency / Retry: 同じ本人の発行は専用lease内で本人のIssued行をLockして直列になる。`SERVICE_UNAVAILABLE`・通信断でもClientは自動で再送せず、`myRecipientCode`を1回だけ確認して、`codeId`が違えば明示の再発行を案内する（R1、ADR §9）。`RATE_LIMITED`は自動で再試行しない
- Compatibility: Field名・型の変更はSDL変更としてReviewする
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`recipient-code-resolvers.ts`](../../apps/api/src/presentation/graphql/recipient-code-resolvers.ts)、[`session-bound-operation.ts`](../../apps/api/src/presentation/graphql/session-bound-operation.ts)
- Test: [`recipient-code-graphql.spec.ts`](../../apps/api/src/presentation/graphql/recipient-code-graphql.spec.ts)、[`session-bound-operation.spec.ts`](../../apps/api/src/presentation/graphql/session-bound-operation.spec.ts)、[`app.spec.ts`](../../apps/api/src/app.spec.ts)。BrowserでのV19（結果不明・古い表示の消去・漏れの検査）は#339の[`invitations.e2e.ts`](../../apps/web/e2e-auth/invitations.e2e.ts)
- Web Client（#339）: BrowserのClient Componentが[`recipient-code-client.ts`](../../apps/web/src/features/invitations/graphql/recipient-code-client.ts)から同一Originの`/graphql`へ送る。CSRF Tokenは`/auth/session`から得る。原値は[`recipient-code-controller.ts`](../../apps/web/src/features/invitations/recipient-code-controller.ts)のmemoryにだけ置き、消す時機は[`recipient-code-state.ts`](../../apps/web/src/features/invitations/recipient-code-state.ts)の状態遷移が決める。Server Actionsは使わない

## Mutation.revokeRecipientCode

- Knowledge State: Confirmed
- Context: 共有認証（[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §1〜§3、#335）
- Use Case: ログインした本人が、自分の有効な招待コードを取り消す（`RecipientCodeSessionPort.revoke`）
- Actor: 専用lease（`activity`）が確かめた本人だけ。Inputの`codeId`は本人のRecordの照合にだけ使う
- Authorization: `issueRecipientCode`と同じ。他人のRecordは取り消せない
- Input: `RevokeRecipientCodeInput.codeId`だけ。小文字canonicalのUUIDv4以外は、専用leaseより前に（未認証でも）`INVALID_INPUT`とし、入力値をErrorへ返さない
- Result: `RevokeRecipientCodeResult.status`（`REVOKED`、または`ALREADY_INACTIVE`）。他人の`codeId`、不在、終端、清掃済みは`ALREADY_INACTIVE`で区別しない
- Error: `INVALID_INPUT`、`REQUEST_REJECTED`（`issueRecipientCode`と同じ）、`AUTHENTICATION_REQUIRED`、`RATE_LIMITED`（Actor別10／分、全体120／分）、`SERVICE_UNAVAILABLE`（障害、commit結果不明、想定外例外、能力未注入、Portの存在非開示の拒否）。`NOT_FOUND`は使わない
- Idempotency: 同じ`codeId`の再送は、取消済みなら`ALREADY_INACTIVE`を返す
- Concurrency / Retry: 本人の対象行をLockして判定する。結果不明では同じ`codeId`で再送できる
- Compatibility: Field名・型の変更はSDL変更としてReviewする
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`recipient-code-resolvers.ts`](../../apps/api/src/presentation/graphql/recipient-code-resolvers.ts)、[`session-bound-operation.ts`](../../apps/api/src/presentation/graphql/session-bound-operation.ts)
- Test: [`recipient-code-graphql.spec.ts`](../../apps/api/src/presentation/graphql/recipient-code-graphql.spec.ts)、[`session-bound-operation.spec.ts`](../../apps/api/src/presentation/graphql/session-bound-operation.spec.ts)、[`app.spec.ts`](../../apps/api/src/app.spec.ts)。Browserでの取消と結果不明の再試行は#339の[`invitations.e2e.ts`](../../apps/web/e2e-auth/invitations.e2e.ts)
- Web Client（#339）: `issueRecipientCode`と同じClientから送る。押したときに原値を消してから送り、結果不明（`SERVICE_UNAVAILABLE`。Portの存在非開示の拒否を含む）では、同じ`codeId`での再試行と期限の時刻を案内する。「一時的」とは言わない。取消の通信中に期限の時刻に達していれば、結果不明でも再試行を案内せず、期限切れとして伝える

## Mutation.createInvitationFromRecipientCode

- Knowledge State: Confirmed
- Context: Group Management（[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §1〜§3、§7、#337）。コードの本人性・消費は共有認証の専用leaseが行う
- Use Case: Groupの現在Ownerが、宛先本人から受け取った招待コードを入力し、宛先本人へのPending Invitationを作る（`RegisteredRecipientInvitationService.create`）
- Actor: 専用leaseが確かめた本人だけ（usageは新規作成の成功だけ`activity`。成功再送・拒否・照合不一致は`inspect`で、idleを延長しない。ADR §1）。Resolverは`SessionBoundOperation`でCSRF付きのcredential handleを作って渡すだけで、中身を読まない。Inputに`actorSubject`・Role・宛先を持たせない（宛先はコードから得る）
- Authorization: 業務GraphQLの共通境界（`X-Kakei-Request`、一致Origin必須、canonical形式の`X-CSRF-Token`）を通り、専用leaseの最初でSession束縛CSRFと一致した本人。Groupの在籍索引のhit、期待版、現在Owner・Active・自己招待・重複・4人はUse Caseが判定する（判定順は#36のまま）
- Input: `CreateInvitationFromRecipientCodeInput`（`code`、`groupId`、`expectedVersion`、`operationId`）。`code`は`[A-Za-z0-9_-]`の43文字の正規形（正本は共有認証の`RecipientCodeSecret`。Applicationの組立関数が使う）、`groupId`・`operationId`は小文字canonicalのUUIDv4、`expectedVersion`は1以上。違反は専用leaseより前に（未認証でも）`INVALID_INPUT`とし、入力値をErrorへ返さない。`Int`の範囲を超える値は入口の`INVALID_REQUEST`
- Result: `CreateInvitationFromRecipientCodeResult`（`groupId`、`invitationId`）だけ。内部の保存結果（`version`を含む）はApplicationの読取関数で厳格に読み、`version`を返さない（成功再送で作成直後の版を現在の版と誤認させない）。形が違う、または`groupId`が入力と違えば`SERVICE_UNAVAILABLE`。Ownerの画面は成功後に`group(groupId)`（Group概要）を取り直す（[Group概要と招待取消のADR](../adr/group-overview-and-owner-invitation-cancel-contract.md)が#246 §2をAmends）
- Error: `INVALID_INPUT`、`REQUEST_REJECTED`（Request前提・Origin・CSRF形式の違反は実行前の403、専用lease内のCSRF不一致は200）、`AUTHENTICATION_REQUIRED`、`RATE_LIMITED`（Actor別10／分、全体120／分。専用leaseで1回だけ予約）、`NOT_FOUND`（#333の`unavailable-to-actor`。コードの不在・終端・期限切れ、宛先が非active、非在籍、Group不在、現在Ownerでない・Closing／Archived・自己招待・Active重複・4人。区別しない）、`CONFLICT`（#333の`conflict`。有効なコードを持つそのGroupの在籍者で期待版が不一致。コードは消費しない）、`OPERATION_MISMATCH`（#333の`operation-mismatch`）、`SERVICE_UNAVAILABLE`（障害、commit結果不明、想定外の結果・例外、能力未注入）。業務拒否の写像は[`group-public-error.ts`](../../apps/api/src/group-management/presentation/graphql/group-public-error.ts)。取消（`revokeRecipientCode`）は`unavailable-to-actor`を`SERVICE_UNAVAILABLE`にするが、コード入力はADR §3の表で`NOT_FOUND`を公開する
- Idempotency: 同じ本人・同じ`operationId`の再送は、最初と同じ`groupId`・`invitationId`を返す（Use Caseのcaller-onlyの再送照合）。別の内容・別Commandでの再使用は`OPERATION_MISMATCH`
- Concurrency / Retry: Clientは入力の操作ごとに`crypto.randomUUID()`で生成し、結果不明（`SERVICE_UNAVAILABLE`、通信断）では同じ値で再送する。`RATE_LIMITED`は自動で再試行しない（同じ`operationId`のまま後で送り直せる）。結果不明の再試行は最初の入力（`expectedVersion`を含む）のまま同じ`operationId`で送る。成功・`CONFLICT`・`NOT_FOUND`・結果不明の後は`group(groupId)`を取り直し、取り直した`version`は新しい`operationId`の入力にだけ使う（[Group概要と招待取消のADR](../adr/group-overview-and-owner-invitation-cancel-contract.md)§9が#246 §4の第2項をAmends）
- Compatibility: Field名・型の変更はSDL変更としてReviewする
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`group-management-resolvers.ts`](../../apps/api/src/group-management/presentation/graphql/group-management-resolvers.ts)、[`group-graphql-mapping.ts`](../../apps/api/src/group-management/presentation/graphql/group-graphql-mapping.ts)、[`group-public-error.ts`](../../apps/api/src/group-management/presentation/graphql/group-public-error.ts)、[`use-case-inputs.ts`](../../apps/api/src/group-management/application/use-case-inputs.ts)、[`registered-recipient-invitation-service.ts`](../../apps/api/src/group-management/application/use-cases/registered-recipient-invitation-service.ts)、[`session-bound-operation.ts`](../../apps/api/src/presentation/graphql/session-bound-operation.ts)。能力は`createApp`の`groupManagement.recipientInvitations`へ一覧・受諾と1組で注入する（#338で開発Compositionだけが注入する）。通常mainは未注入で封鎖する
- Test: [`recipient-invitation-graphql.spec.ts`](../../apps/api/src/group-management/presentation/graphql/recipient-invitation-graphql.spec.ts)（Fakeの能力とUse Case）、[`use-case-inputs.spec.ts`](../../apps/api/src/group-management/application/use-case-inputs.spec.ts)、[`registered-recipient-invitation-service.spec.ts`](../../apps/api/src/group-management/application/use-cases/registered-recipient-invitation-service.spec.ts)。専用leaseとRateの実PGは#330・#332・#333、HTTP経由の実PGは#338の[`recipient-invitation-local-runtime.integration.spec.ts`](../../apps/api/test/recipient-invitation-local-runtime.integration.spec.ts)
- Web Client（#340）: `/groups/[groupId]`のBrowserのClient Componentが、同一Originの`/graphql`へ[`create-invitation-client.ts`](../../apps/web/src/features/groups/graphql/create-invitation-client.ts)から送る。CSRF Tokenは`/auth/session`から得る。`expectedVersion`はdialogを開いたときに取り直した`Query.group`の`version`とし、コードとともに最初の送信で固定して、結果不明の再試行でも変えない。操作IDの破棄と概要の取り直しの時機は[`code-entry-controller.ts`](../../apps/web/src/features/groups/code-entry-controller.ts)、表示の状態遷移は[`code-entry-state.ts`](../../apps/web/src/features/groups/code-entry-state.ts)が決める。コードの形式は送信前に[`recipient-code-input.ts`](../../apps/web/src/features/groups/schemas/recipient-code-input.ts)で確かめる。Browserでの検証は[`code-entry.e2e.ts`](../../apps/web/e2e-auth/code-entry.e2e.ts)。Server Actionsは使わない

## Query.myPendingInvitations

- Knowledge State: Confirmed
- Context: Group Management（[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §2・§5・§6・§7、#352・#337）
- Use Case: ログインした本人が、自分宛てのPending Invitationを一覧で確認する（`MyPendingInvitationQueryService.listMyPendingInvitations`）
- Actor: 認証lease（`activity`）の`actorSubject`だけ。引数なし
- Authorization: 業務GraphQLの共通境界（`X-Kakei-Request`、Originは存在すれば一致、CSRF不要）を通った本人。宛先索引での事前認可とLock後の再認可（宛先が自分・Pending・期限内・Group Active・自分がActive Participantでない）はApplicationと読取Portが行う。一覧はGroupの閲覧権限にならない
- Input: なし
- Result: `MyPendingInvitationList`（`items`と`hasMore`）。各要素は`invitationId`、`groupId`、`groupVersion`（受諾の期待版）、`invitedAt`、`expiresAt`、`activeParticipantCount`だけ。Group名・Owner・ParticipantIdは返さない。時刻はRFC 3339 UTC（ミリ秒）。`invitedAt`の新しい順（同時刻は`invitationId`昇順）に最大20件
- Error: `AUTHENTICATION_REQUIRED`、`REQUEST_REJECTED`、`RATE_LIMITED`（Actor別30／分、全体600／分。`AuthenticatedOperation`のlease内で本人性の確立後に1回予約）、`SERVICE_UNAVAILABLE`（読取障害、Application Error、写像できない値（`Int`の範囲外を含む）、想定外例外、能力未注入、招待Rate未注入。一部だけは返さない）。対象外は含まれないだけで、`NOT_FOUND`を使わない
- Idempotency: 状態を変更しないQuery。認証leaseのidle延長と予約だけが起こる
- Concurrency / Retry: 同じQueryを再実行できる。`RATE_LIMITED`は自動で再試行しない
- Compatibility: cursor paginationは後から互換的に追加できる。Field名・型の変更はSDL変更としてReviewする
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`group-management-resolvers.ts`](../../apps/api/src/group-management/presentation/graphql/group-management-resolvers.ts)、[`group-graphql-mapping.ts`](../../apps/api/src/group-management/presentation/graphql/group-graphql-mapping.ts)、[`list-my-pending-invitations.ts`](../../apps/api/src/group-management/application/use-cases/list-my-pending-invitations.ts)、[`authenticated-operation.ts`](../../apps/api/src/presentation/graphql/authenticated-operation.ts)（予約）。注入は`Mutation.createInvitationFromRecipientCode`と同じ
- Test: [`recipient-invitation-graphql.spec.ts`](../../apps/api/src/group-management/presentation/graphql/recipient-invitation-graphql.spec.ts)、[`app.spec.ts`](../../apps/api/src/app.spec.ts)。Use Caseと宛先索引の読取は#352、HTTP経由の実PGは#338の[`recipient-invitation-local-runtime.integration.spec.ts`](../../apps/api/test/recipient-invitation-local-runtime.integration.spec.ts)
- Web Client（#341）: `/invitations`のServer ComponentがServer間で最初の一覧を取得し（[`pending-invitation-server.ts`](../../apps/web/src/features/invitations/graphql/pending-invitation-server.ts)、developmentだけ）、受諾の後と「一覧を更新」の取り直しはBrowserが同一Originの`/graphql`へ送る（[`pending-invitation-client.ts`](../../apps/web/src/features/invitations/graphql/pending-invitation-client.ts)）。Pollingしない。Browserでの検証は[`accept-invitation.e2e.ts`](../../apps/web/e2e-auth/accept-invitation.e2e.ts)

## Mutation.acceptInvitation

- Knowledge State: Confirmed
- Context: Group Management（[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §2・§3・§5・§7、#353・#337）
- Use Case: 宛先本人が自分宛てのPending Invitationを受諾し、GroupのActive Participantになる（`RecipientInvitationAcceptanceService.accept`）
- Actor: 認証lease（`activity`）の`actorSubject`だけ。Inputに`actorSubject`・Participantを持たせない
- Authorization: 業務GraphQLの共通境界（`X-Kakei-Request`、一致Origin必須、canonical形式の`X-CSRF-Token`、lease内のSession束縛CSRF照合）を通った本人。宛先索引での事前認可、期待版、Domainの受諾（宛先本人、Pending、期限、Active、4人、Active重複）はUse Caseが判定する
- Input: `AcceptInvitationInput`（`groupId`、`invitationId`、`expectedVersion`、`operationId`）。ID類は小文字canonicalのUUIDv4、`expectedVersion`は1以上。違反は本人性・CSRF照合・予約の後に`INVALID_INPUT`（形式不正も予算を消費する）。`Int`の範囲を超える値は入口の`INVALID_REQUEST`
- Result: `AcceptInvitationResult.groupId`だけ。`participantId`・`version`は返さない
- Error: `INVALID_INPUT`、`REQUEST_REJECTED`、`AUTHENTICATION_REQUIRED`、`RATE_LIMITED`（Actor別10／分、全体120／分。CSRF照合の直後に1回予約）、`NOT_FOUND`（宛先索引のmiss、Invitationの不在・取消・受諾済み・期限切れ・他人宛て、Group非Active、満員、Active重複。区別しない）、`CONFLICT`（宛先索引でhitし、期待版が不一致）、`OPERATION_MISMATCH`、`SERVICE_UNAVAILABLE`（障害、業務commit後の認証commit失敗による結果不明、想定外例外、能力未注入、招待Rate未注入）。Applicationの`INVALID_EXPECTED_VERSION`は`INVALID_INPUT`、`UNAVAILABLE`は`SERVICE_UNAVAILABLE`。写像は[`group-public-error.ts`](../../apps/api/src/group-management/presentation/graphql/group-public-error.ts)
- Idempotency: 同じ本人・同じ`operationId`の再送は最初と同じ結果を返す（Use Caseの再送照合を索引の照合より先に行う）
- Concurrency / Retry: Clientは受諾の操作ごとに`crypto.randomUUID()`で生成し、結果不明では同じ値で再送する。`RATE_LIMITED`は自動で再試行しない。`CONFLICT`の後は`myPendingInvitations`を取り直す
- Compatibility: Field名・型の変更はSDL変更としてReviewする
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`group-management-resolvers.ts`](../../apps/api/src/group-management/presentation/graphql/group-management-resolvers.ts)、[`group-public-error.ts`](../../apps/api/src/group-management/presentation/graphql/group-public-error.ts)、[`use-case-inputs.ts`](../../apps/api/src/group-management/application/use-case-inputs.ts)、[`accept-recipient-invitation.ts`](../../apps/api/src/group-management/application/use-cases/accept-recipient-invitation.ts)。注入は`Mutation.createInvitationFromRecipientCode`と同じ
- Test: [`recipient-invitation-graphql.spec.ts`](../../apps/api/src/group-management/presentation/graphql/recipient-invitation-graphql.spec.ts)、[`use-case-inputs.spec.ts`](../../apps/api/src/group-management/application/use-case-inputs.spec.ts)。Use Caseと宛先索引の照合は#353、HTTP経由の実PGは#338の[`recipient-invitation-local-runtime.integration.spec.ts`](../../apps/api/test/recipient-invitation-local-runtime.integration.spec.ts)
- Web Client（#341）: `/invitations`のBrowserのClient Componentが、同一Originの`/graphql`へ[`pending-invitation-client.ts`](../../apps/web/src/features/invitations/graphql/pending-invitation-client.ts)から送る。CSRF Tokenは`/auth/session`から得る。`expectedVersion`は確認dialogを開いた時点の一覧の`groupVersion`に固定し、結果不明の再試行でも変えない。操作IDの破棄と一覧の取り直しの時機は[`pending-invitation-controller.ts`](../../apps/web/src/features/invitations/pending-invitation-controller.ts)、表示の状態遷移は[`pending-invitation-state.ts`](../../apps/web/src/features/invitations/pending-invitation-state.ts)が決める。Browserでの検証は[`accept-invitation.e2e.ts`](../../apps/web/e2e-auth/accept-invitation.e2e.ts)。Server Actionsは使わない

## Query.group

- Knowledge State: Confirmed
- Context: Group Management（[Group概要と招待取消のADR](../adr/group-overview-and-owner-invitation-cancel-contract.md) §1〜§3・§8、#358・#360。`activeParticipants`は[手入力支出の公開契約ADR](../adr/manual-expense-public-contract.md) §2、#387）
- Use Case: ログインした本人が、参照できる1つのGroupの概要とActive参加者を確認する。現在Ownerは、Pending招待の一覧も確認する（`GroupOverviewQueryService.getGroupOverview`）
- Actor: 認証lease（`activity`）の`actorSubject`だけ
- Authorization: 業務GraphQLの共通境界（`X-Kakei-Request`、Originは存在すれば一致、CSRF不要）を通った本人。対象者は`myGroups`と同じ（Archived以外は自分がActive Participant、ArchivedはownerAtArchiveだけ）。access索引での事前認可とLock後の再認可は読取PortとApplicationが行う
- Input: 引数`groupId`だけ。小文字canonicalのUUIDv4以外は、本人性を確かめた後にUse Caseを呼ばず`INVALID_INPUT`
- Result: `GroupOverview`。`myGroups`の1行と同じ7項目と`version`（Lockで固定した版。取消とコード入力の期待版に使う）、`activeParticipants`、`pendingInvitations`を返す。`activeParticipants`は、Active参加者の`participantId`・`joinOrder`・`isMe`・`isOwner`だけを`joinOrder`の昇順で、対象者全員に返す。Archivedでは終了した時点のActive参加者を返し、`isOwner`は`ownerAtArchive`の1件になる。`pendingInvitations`は、GroupがActiveで閲覧者が現在Ownerのときだけ値を持ち、それ以外は`null`（Errorにしない）。各要素は`invitationId`・`invitedAt`・`expiresAt`だけで、期限前のPendingを`invitedAt`の新しい順（同時刻は`invitationId`昇順）に最大20件と`hasMore`で返す。対象がなければ`items: []`・`hasMore: false`。時刻はRFC 3339 UTC（ミリ秒）。招待の宛先・発行者とActorの識別子は返さない
- Error: `INVALID_INPUT`、`REQUEST_REJECTED`、`AUTHENTICATION_REQUIRED`、`NOT_FOUND`（不在、非在籍、退出済み、自分宛てのPendingがあるだけの非在籍者、他GroupのID。区別しない）、`SERVICE_UNAVAILABLE`（読取・Clock・Alertの障害、写像できない値（`Int`の範囲外の版・参加者番号を含む）、想定外例外、能力未注入。一部だけは返さない）。写像は[`group-public-error.ts`](../../apps/api/src/group-management/presentation/graphql/group-public-error.ts)
- Rate: 掛けない（ADR 5A）。Production Gateで業務GraphQLのRateを決めるときに対象へ含める
- Idempotency: 状態を変更しないQuery。認証leaseのidle延長だけが起こる
- Concurrency / Retry: 同じQueryを再実行できる。`version`と2つの一覧は同じ固定版から作る
- Compatibility: 退出した参加者・履歴・表示属性は未提供で、後から互換的に追加できる。Field名・型の変更はSDL変更としてReviewする。ネストListは1つのAggregateから作る最大4件の参加者と最大20件の招待で追加のI/Oがないので、Cost分析は不要とした（Group概要のADR §2と同じ理由）
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`group-management-resolvers.ts`](../../apps/api/src/group-management/presentation/graphql/group-management-resolvers.ts)、[`group-graphql-mapping.ts`](../../apps/api/src/group-management/presentation/graphql/group-graphql-mapping.ts)、[`use-case-inputs.ts`](../../apps/api/src/group-management/application/use-case-inputs.ts)、[`get-group-overview.ts`](../../apps/api/src/group-management/application/use-cases/get-group-overview.ts)。能力は`createApp`の`groupManagement.ownerInvitations`へ取消と1組で注入する。#361で使い捨て開発Compositionだけが注入する。通常mainは未注入で封鎖する
- Test: [`owner-invitation-graphql.spec.ts`](../../apps/api/src/group-management/presentation/graphql/owner-invitation-graphql.spec.ts)（Fakeの認証能力とUse Case）、[`use-case-inputs.spec.ts`](../../apps/api/src/group-management/application/use-case-inputs.spec.ts)、[`app.spec.ts`](../../apps/api/src/app.spec.ts)。Use Caseと実PGの読取は#358の[`group-overview-reader.integration.spec.ts`](../../apps/api/test/group-overview-reader.integration.spec.ts)、HTTP経由の実PGは#361の[`recipient-invitation-local-runtime.integration.spec.ts`](../../apps/api/test/recipient-invitation-local-runtime.integration.spec.ts)
- Web Client（#362）: `/groups/[groupId]`のServer Componentが[`group-overview-server.ts`](../../apps/web/src/features/groups/graphql/group-overview-server.ts)（`server-only`）からServer間で送り、初期表示にする。コード入力（#340）のdialogを開いたとき、取消・コード入力の成功・`CONFLICT`・`NOT_FOUND`・結果不明の後、結果不明のまま操作をやめたとき、取り直しに失敗してコード入力のdialogで「もう一度確認する」を押したとき、取消・コード入力の後に「戻る」やbfcacheからの復帰で表示し直したときは、Browserが[`group-overview-client.ts`](../../apps/web/src/features/groups/graphql/group-overview-client.ts)から同一Originの`/graphql`へ送って取り直す。Pollingはしない。`NOT_FOUND`と`INVALID_INPUT`は同じ案内にする。支出の一覧画面（#390）は、状態と`activeParticipants`だけをServer間で読む（[`Query.groupExpenses`](#querygroupexpenses)）。支出の登録画面（#391）は、同じ項目を、開いたときはServer間で、送る直前と`CONFLICT`の後はBrowserから読む（[`Mutation.registerExpense`](#mutationregisterexpense)）。支出の訂正画面（#436）は、開いたときはServer間で、最新を読み直すときはBrowserから読む（[`Mutation.correctExpense`](#mutationcorrectexpense)）

## Mutation.cancelInvitation

- Knowledge State: Confirmed
- Context: Group Management（[Group概要と招待取消のADR](../adr/group-overview-and-owner-invitation-cancel-contract.md) §4・§8〜§10、#359・#360）
- Use Case: Groupの現在Ownerが、Pending招待を取り消す（`OwnerInvitationCancellationService.cancel`）。内部Commandの`GroupCommandService.cancelInvitation`は事前認可をしないので、公開経路へ接続しない
- Actor: 認証lease（`activity`）の`actorSubject`だけ。Inputに`actorSubject`・Roleを持たせない
- Authorization: 業務GraphQLの共通境界（`X-Kakei-Request`、一致Origin必須、canonical形式の`X-CSRF-Token`、lease内のSession束縛CSRF照合）を通った本人。access索引での事前認可、期待版、Domainの取消（現在Owner、Active、Pending、期限前）はUse Caseが判定する
- Input: `CancelInvitationInput`（`groupId`、`invitationId`、`expectedVersion`、`operationId`）。ID類は小文字canonicalのUUIDv4、`expectedVersion`は1以上。違反は本人性とCSRFを確かめた後に`INVALID_INPUT`。`Int`の範囲を超える値は入口の`INVALID_REQUEST`
- Result: `CancelInvitationResult`（`groupId`、`invitationId`）だけ。成功再送で古い版を返さないよう、`version`は返さない
- Error: `INVALID_INPUT`、`REQUEST_REJECTED`、`AUTHENTICATION_REQUIRED`、`NOT_FOUND`（access索引のmiss、または期待版が一致したうえで、現在Ownerでない・Group非Active・招待の不在・取消済み・受諾済み・期限切れ。区別しない）、`CONFLICT`（在籍者で期待版が不一致）、`OPERATION_MISMATCH`、`SERVICE_UNAVAILABLE`（障害、ADRに列挙のないDomainの拒否、業務commit後の認証commit失敗を含む結果不明、想定外例外、能力未注入）。Applicationの`INVALID_EXPECTED_VERSION`は`INVALID_INPUT`、`UNAVAILABLE`は`SERVICE_UNAVAILABLE`。写像は[`group-public-error.ts`](../../apps/api/src/group-management/presentation/graphql/group-public-error.ts)
- Rate: 掛けない（ADR 5A）。扱いは`Query.group`と同じ
- Idempotency: 同じ本人・同じ`operationId`・同じ内容の再送は、現在の権限を問わず最初と同じ結果を返す。別の内容・別Commandでの再使用は`OPERATION_MISMATCH`
- Concurrency / Retry: Clientは取消の操作ごとに`crypto.randomUUID()`で生成する。結果不明の再試行は、最初の入力（`expectedVersion`を含む）のまま同じ`operationId`で送る。成功・`CONFLICT`・`NOT_FOUND`・結果不明の後は`group(groupId)`を取り直し、取り直した`version`は新しい`operationId`の操作にだけ使う（ADR §9）
- Compatibility: Field名・型の変更はSDL変更としてReviewする
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`group-management-resolvers.ts`](../../apps/api/src/group-management/presentation/graphql/group-management-resolvers.ts)、[`group-graphql-mapping.ts`](../../apps/api/src/group-management/presentation/graphql/group-graphql-mapping.ts)、[`use-case-inputs.ts`](../../apps/api/src/group-management/application/use-case-inputs.ts)、[`cancel-owner-invitation.ts`](../../apps/api/src/group-management/application/use-cases/cancel-owner-invitation.ts)。注入は`Query.group`と同じ
- Test: [`owner-invitation-graphql.spec.ts`](../../apps/api/src/group-management/presentation/graphql/owner-invitation-graphql.spec.ts)、[`use-case-inputs.spec.ts`](../../apps/api/src/group-management/application/use-case-inputs.spec.ts)、[`app.spec.ts`](../../apps/api/src/app.spec.ts)。Use Caseと実PGの取消は#359の[`owner-invitation-cancellation.integration.spec.ts`](../../apps/api/test/owner-invitation-cancellation.integration.spec.ts)、HTTP経由の実PGは#361の[`recipient-invitation-local-runtime.integration.spec.ts`](../../apps/api/test/recipient-invitation-local-runtime.integration.spec.ts)
- Web Client（#362）: BrowserのClient Componentが`Query.group`と同じClientから送る。CSRF Tokenは`/auth/session`から得る。対象と`expectedVersion`は確認dialogを開いたときの値に固定し、結果不明の再試行でも変えない。操作IDの破棄と取り直しの時機は[`owner-invitation-controller.ts`](../../apps/web/src/features/groups/owner-invitation-controller.ts)、表示の状態遷移は[`owner-invitation-state.ts`](../../apps/web/src/features/groups/owner-invitation-state.ts)が決める。Browserでの検証は[`group-overview.e2e.ts`](../../apps/web/e2e-auth/group-overview.e2e.ts)。Server Actionsは使わない

## Mutation.registerExpense

- Knowledge State: Confirmed
- Context: Expense Recording（[手入力支出の登録と一覧の公開契約](../adr/manual-expense-public-contract.md) §4・§5、#384・#385・#388）
- Use Case: GroupのActive参加者が、手入力の支出を登録する（`RegisterManualExpenseService.register`）
- Actor: 認証lease（`activity`）の`actorSubject`だけ。Inputに登録者を持たせない
- Authorization: 業務GraphQLの共通境界（`X-Kakei-Request`、一致Origin必須、canonical形式の`X-CSRF-Token`、lease内のSession束縛CSRF照合）を通った本人。ActiveなGroupのActive参加者であることは、Use Caseが保存と同じTransactionで確かめる
- Input: `RegisterExpenseInput`。`groupId`・`operationId`は小文字canonicalのUUIDv4、`occurredOn`は実在するYYYY-MM-DDでAsia/Tokyoの今日まで、`amount`は1〜2,147,483,647円、`description`は任意（省略と`null`は内容なし、空文字は拒否）でcode point 1〜50、`allocations`は0%を含むActive参加者全員で合計100%。検査は本人性とCSRFを確かめた後にUse Caseが行い、違反は項目を区別せず`INVALID_INPUT`。`participantId`は形式を検査せず、確認した参加者と照合する。`Int`の範囲外は入口の`INVALID_REQUEST`
- Result: `RegisterExpenseResult`（`expenseId`）だけ
- Error: `INVALID_INPUT`、`REQUEST_REJECTED`、`AUTHENTICATION_REQUIRED`、`NOT_FOUND`（不在、非在籍、退出済み、Active以外のGroup。区別しない）、`CONFLICT`（割合の対象が、確認時点のActive参加者の全員と違う）、`OPERATION_MISMATCH`、`SERVICE_UNAVAILABLE`（障害、業務commit後の認証commit失敗を含む結果不明、想定外例外、能力未注入）。写像は[`expense-public-error.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-public-error.ts)
- Rate: 掛けない（ADR §5）。Production Gateで決める
- Idempotency: 同じGroup・同じ本人・同じ`operationId`・同じ内容の再送は、現在の在籍を問わず最初と同じ`expenseId`を返す。内容が違えば`OPERATION_MISMATCH`。割合の並び順は内容の違いとみなさない
- Concurrency / Retry: Clientは登録の意図ごとに`crypto.randomUUID()`で`operationId`を作る。結果不明の再試行は、入力を変えず同じ`operationId`で送る（ADR §6）
- Compatibility: 登録した支出の訂正と取消は`Mutation.correctExpense`・`Mutation.cancelExpense`で行う。Field名・型の変更はSDL変更としてReviewする
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`expense-recording-resolvers.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-recording-resolvers.ts)、[`expense-public-error.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-public-error.ts)、[`register-manual-expense.ts`](../../apps/api/src/expense-recording/application/use-cases/register-manual-expense.ts)。能力は`createApp`の`expenseRecording`へ一覧と一緒に注入する。注入するのは開発Compositionだけ（#389）で、通常mainは未注入で封鎖する
- Test: [`expense-recording-graphql.spec.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-recording-graphql.spec.ts)（Fakeの認証能力とPort）、[`app.spec.ts`](../../apps/api/src/app.spec.ts)。Use Caseは[`register-manual-expense.spec.ts`](../../apps/api/src/expense-recording/application/use-cases/register-manual-expense.spec.ts)。HTTP経由の実PG17は[`expense-recording-local-runtime.integration.spec.ts`](../../apps/api/test/expense-recording-local-runtime.integration.spec.ts)（#389）
- Web Client（#391）: `/groups/[groupId]/expenses/new`のBrowserが[`register-expense-client.ts`](../../apps/web/src/features/expenses/graphql/register-expense-client.ts)から同一Originの`/graphql`へ、`X-CSRF-Token`付きで送る。入力は[`expense-input.ts`](../../apps/web/src/features/expenses/schemas/expense-input.ts)で先に検査する。`SERVICE_UNAVAILABLE`と通信断は結果不明として入力を固定し、同じ`operationId`で再試行する。`CONFLICT`では参加者を取り直す。Browserでの検証は[`expense-registration.e2e.ts`](../../apps/web/e2e-auth/expense-registration.e2e.ts)

## Query.groupExpenses

- Knowledge State: Confirmed
- Context: Expense Recording（[手入力支出の登録と一覧の公開契約](../adr/manual-expense-public-contract.md) §4・§5・§8、#386・#388）
- Use Case: ログインした本人が、参照できるGroupの支出を登録の新しい順に確認する（`ListGroupExpensesService.list`）
- Actor: 認証lease（`activity`）の`actorSubject`だけ
- Authorization: 業務GraphQLの共通境界（`X-Kakei-Request`、Originは存在すれば一致、CSRF不要）を通った本人。対象者は`Query.group`と同じ（Active参加者は参加前の分も含む全支出、ArchivedはownerAtArchiveだけ）。閲覧の可否は、支出と`after`を調べる前に確かめる
- Input: 引数`groupId`と任意の`after`（前のページの最後の`expenseId`）。小文字canonicalのUUIDv4以外は、本人性を確かめた後に`INVALID_INPUT`
- Result: `GroupExpenseList`。登録の新しい順（同時刻は`expenseId`昇順）に最大20件と`hasMore`。`payer`と`allocations`（参加順）の参加者は、支出に保存した登録時の値から作る。`registeredAt`はRFC 3339 UTC（ミリ秒）。内容は現在の版のもので、`status`は登録済みか取消済みか、`isCorrected`は一度でも訂正したかを表す（取り消した後も変わらない。#432）。取り消した支出も元の位置に残る。登録者は返さない
- Error: `INVALID_INPUT`（形式の違反、`after`がそのGroupの支出でない。別のGroupの支出と不在を区別しない）、`REQUEST_REJECTED`、`AUTHENTICATION_REQUIRED`、`NOT_FOUND`（閲覧できないGroup。理由も`after`の正否も区別しない）、`SERVICE_UNAVAILABLE`（障害、1件でも読めない支出、`Int`の範囲外の値、想定外例外、能力未注入。一部だけは返さない）。写像は登録と同じ
- Rate: 掛けない（ADR §5）。扱いは`Mutation.registerExpense`と同じ
- Idempotency: 状態を変更しないQuery。認証leaseのidle延長だけが起こる
- Concurrency / Retry: 同じQueryを再実行できる。続きを読む間に登録された支出は、続きに出ないことがある（ADRの残Risk）
- Compatibility: 件数の指定、絞込みは未提供。Field名・型の変更はSDL変更としてReviewする。件数が20件に固定で、`allocations`は最大4件、追加のI/Oがないので、Cost分析は不要とした（ADR §8）
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`expense-recording-resolvers.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-recording-resolvers.ts)、[`expense-public-error.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-public-error.ts)、[`list-group-expenses.ts`](../../apps/api/src/expense-recording/application/use-cases/list-group-expenses.ts)。注入は`Mutation.registerExpense`と同じ
- Test: [`expense-recording-graphql.spec.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-recording-graphql.spec.ts)、[`app.spec.ts`](../../apps/api/src/app.spec.ts)。Use Caseは[`list-group-expenses.spec.ts`](../../apps/api/src/expense-recording/application/use-cases/list-group-expenses.spec.ts)。HTTP経由の実PG17は[`expense-recording-local-runtime.integration.spec.ts`](../../apps/api/test/expense-recording-local-runtime.integration.spec.ts)（#389）
- Web Client（#390）: `/groups/[groupId]/expenses`のServer Componentが[`group-expenses-server.ts`](../../apps/web/src/features/expenses/graphql/group-expenses-server.ts)（`server-only`）からServer間で送る。Browserからは送らない。続きの位置はURLの`after`に持つ。支出を読めた後に`Query.group`で状態とActive参加者を読み、番号へ「あなた」「オーナー」「退出済み」を添える。どちらかを読めなければ一覧を出さない。`INVALID_INPUT`は、`after`を送っていて`groupId`がUUIDv4なら位置の誤り、それ以外は`NOT_FOUND`と同じ案内にする。`status`と`isCorrected`は「取消済み」「訂正あり」として示す（#434）。Browserでの検証は[`expenses.e2e.ts`](../../apps/web/e2e-auth/expenses.e2e.ts)

## Mutation.correctExpense

- Knowledge State: Confirmed
- Context: Expense Recording（[精算前の手入力支出の訂正と取消](../adr/manual-expense-correction-and-cancellation.md) §1・§2・§5・§6、#427・#430・#432）
- Use Case: 登録者本人か現在のGroup Ownerが、精算前の手入力支出を訂正する（`ChangeManualExpenseService.correct`）
- Actor: 認証lease（`activity`）の`actorSubject`だけ。Inputに操作者を持たせない
- Authorization: 業務GraphQLの共通境界（`Mutation.registerExpense`と同じ）を通った本人。ActiveなGroupのActive参加者で、登録者本人か現在のOwnerであることは、Use Caseが保存と同じTransactionで確かめる
- Input: `CorrectExpenseInput`。変えない項目も含めて、訂正後の全項目を送る。各項目の条件は`Mutation.registerExpense`と同じ。加えて、`expenseId`は小文字canonicalのUUIDv4、`expectedVersion`は見ていた版（`Query.groupExpense`の`version`）で1以上、`reason`は任意で条件は`description`と同じ。割合の対象は、現在ではなく登録時の参加者全員とする
- Result: `CorrectExpenseResult`（`expenseId`）だけ
- Error: `INVALID_INPUT`（入力条件の違反、何も変わらない訂正、割合の対象が登録時の参加者と違う。後の2つは、権限と版を確かめた後に判定する）、`REQUEST_REJECTED`、`AUTHENTICATION_REQUIRED`、`NOT_FOUND`（不在、非在籍、退出済み、Active以外のGroup、そのGroupにない支出、権限がない。区別しない）、`CONFLICT`（版の不一致、取消済み、訂正が50回の上限に達した。区別しない）、`OPERATION_MISMATCH`、`SERVICE_UNAVAILABLE`（障害、業務commit後の認証commit失敗を含む結果不明、想定外例外、能力未注入）。写像は登録と同じModule
- Rate: 掛けない。Security auditとともにProduction Gateで必ず再評価する（ADR §9）
- Idempotency: 同じGroup・同じ本人・同じ`operationId`・同じ操作と内容の再送は、版が進んでいても、現在の在籍を問わず同じ`expenseId`を返す。内容、操作（登録・訂正・取消）、支出のどれかが違えば`OPERATION_MISMATCH`
- Concurrency / Retry: 同じ版への操作は、先に確定した1件だけが成立する。`CONFLICT`では最新を読み直す。結果不明の再試行は、入力を変えず同じ`operationId`で送る。版の照合で二重に適用されないので、やめて最新を確認してもよい（ADR §5）
- Compatibility: 精算を公開する前に、精算中の支出を変更できない条件を足す（ADR §9の必須条件）。Field名・型の変更はSDL変更としてReviewする
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`expense-recording-resolvers.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-recording-resolvers.ts)、[`expense-public-error.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-public-error.ts)、[`change-manual-expense.ts`](../../apps/api/src/expense-recording/application/use-cases/change-manual-expense.ts)。能力は`createApp`の`expenseRecording.revisions`へ、取消・詳細と1組で注入する。注入するのは開発Compositionだけ（#433）で、通常mainは未注入で封鎖する
- Test: [`expense-recording-graphql.spec.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-recording-graphql.spec.ts)（Fakeの認証能力とPort）。Use Caseは[`change-manual-expense.spec.ts`](../../apps/api/src/expense-recording/application/use-cases/change-manual-expense.spec.ts)。HTTP経由の実PG17は[`expense-recording-local-runtime.integration.spec.ts`](../../apps/api/test/expense-recording-local-runtime.integration.spec.ts)（#433）
- Web Client（#436）: `/groups/[groupId]/expenses/[expenseId]/correct`のFormが、[`correct-expense-client.ts`](../../apps/web/src/features/expenses/graphql/correct-expense-client.ts)からBrowserの同一Origin`/graphql`へ、変えない項目も含む全項目を送る。`expectedVersion`は、画面が読んだ`version`。何も変わっていなければ送らない。結果不明の間は入力を固定し、同じ`operationId`で送り直すか、やめて最新を確認する。`CONFLICT`・`NOT_FOUND`と、やめたときは、Browserから`Query.groupExpense`、`Query.group`の順に読み直し、入力欄を最新に入れ替えて、送った内容を控えとして示す。`INVALID_INPUT`と、`OPERATION_MISMATCH`・`REQUEST_REJECTED`は、項目を示さずに受け付けられなかったと案内する。Browserでの検証は[`expense-correction.e2e.ts`](../../apps/web/e2e-auth/expense-correction.e2e.ts)

## Mutation.cancelExpense

- Knowledge State: Confirmed
- Context: Expense Recording（[精算前の手入力支出の訂正と取消](../adr/manual-expense-correction-and-cancellation.md) §1・§3・§5・§6、#427・#430・#432）
- Use Case: 登録者本人か現在のGroup Ownerが、精算前の手入力支出を取り消す（`ChangeManualExpenseService.cancel`）。取り消した支出は一覧に残り、元に戻せない
- Actor: `Mutation.correctExpense`と同じ
- Authorization: `Mutation.correctExpense`と同じ
- Input: `CancelExpenseInput`。`groupId`・`expenseId`・`operationId`・`expectedVersion`・`reason`の条件は`Mutation.correctExpense`と同じ
- Result: `CancelExpenseResult`（`expenseId`）だけ
- Error: `Mutation.correctExpense`と同じ。ただし、`INVALID_INPUT`は入力条件の違反だけで、訂正の上限は`CONFLICT`にならない（上限の後も取り消せる）
- Rate: `Mutation.correctExpense`と同じ
- Idempotency: `Mutation.correctExpense`と同じ
- Concurrency / Retry: `Mutation.correctExpense`と同じ
- Compatibility: `Mutation.correctExpense`と同じ。取消の取消は作らない
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`expense-recording-resolvers.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-recording-resolvers.ts)、[`change-manual-expense.ts`](../../apps/api/src/expense-recording/application/use-cases/change-manual-expense.ts)。注入は`Mutation.correctExpense`と同じ
- Test: [`expense-recording-graphql.spec.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-recording-graphql.spec.ts)、[`change-manual-expense.spec.ts`](../../apps/api/src/expense-recording/application/use-cases/change-manual-expense.spec.ts)。HTTP経由の実PG17は`Mutation.correctExpense`と同じ
- Web Client（#435）: `/groups/[groupId]/expenses/[expenseId]`の確認dialogが、[`cancel-expense-client.ts`](../../apps/web/src/features/expenses/graphql/cancel-expense-client.ts)からBrowserの同一Origin`/graphql`へ送る。`expectedVersion`は、確認を開いたときに画面が見ていた`version`。結果不明の間は理由を固定し、同じ`operationId`で送り直すか、やめて最新を確認する。成功・`CONFLICT`・`NOT_FOUND`では`Query.groupExpense`を読み直す。`INVALID_INPUT`・`OPERATION_MISMATCH`・`REQUEST_REJECTED`は、受け付けられなかったという同じ案内にする。Browserでの検証は[`expense-cancellation.e2e.ts`](../../apps/web/e2e-auth/expense-cancellation.e2e.ts)

## Query.groupExpense

- Knowledge State: Confirmed
- Context: Expense Recording（[精算前の手入力支出の訂正と取消](../adr/manual-expense-correction-and-cancellation.md) §4・§6、#431・#432）
- Use Case: ログインした本人が、参照できるGroupの支出1件の内訳と変更の履歴、自分が訂正・取消できるかを確認する（`GetGroupExpenseService.get`）
- Actor: 認証lease（`activity`）の`actorSubject`だけ
- Authorization: `Query.groupExpenses`と同じ。閲覧の可否は、支出を調べる前に確かめる
- Input: 引数`groupId`と`expenseId`。小文字canonicalのUUIDv4以外は、本人性を確かめた後に`INVALID_INPUT`
- Result: `GroupExpenseDetail`。`expense`は一覧の1件と同じ形。`version`は訂正・取消で送る版。`viewerCanCorrect`と`viewerCanCancel`は読んだ時点の表示用で、操作のときに確かめ直す。`revisions`は版の昇順で、先頭は登録。`actor`は操作した時点の参加者で、登録では`null`（登録者は返さない）。`at`はRFC 3339 UTC（ミリ秒）。操作者の番号から登録者を推定できることがあるのは、Ownerが受け入れた（ADR §4）
- Error: `INVALID_INPUT`、`REQUEST_REJECTED`、`AUTHENTICATION_REQUIRED`、`NOT_FOUND`（閲覧できないGroup、そのGroupにない支出。区別しない）、`SERVICE_UNAVAILABLE`（障害、読めない支出、`Int`の範囲外の値、想定外例外、能力未注入。一部だけは返さない）。写像は登録と同じModule
- Rate: `Mutation.correctExpense`と同じ
- Idempotency: 状態を変更しないQuery。認証leaseのidle延長だけが起こる
- Concurrency / Retry: 同じQueryを再実行できる
- Compatibility: Field名・型の変更はSDL変更としてReviewする。復号する支出は1件、履歴は最大52版、選択の深さは上限と同じ5なので、Cost分析は不要とした（ADR §6）
- Schema: [`apps/api/schema.graphql`](../../apps/api/schema.graphql)
- Implementation: [`expense-recording-resolvers.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-recording-resolvers.ts)、[`expense-public-error.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-public-error.ts)、[`get-group-expense.ts`](../../apps/api/src/expense-recording/application/use-cases/get-group-expense.ts)。注入は`Mutation.correctExpense`と同じ
- Test: [`expense-recording-graphql.spec.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-recording-graphql.spec.ts)（Fakeの認証能力とPort）。Use Caseは[`get-group-expense.spec.ts`](../../apps/api/src/expense-recording/application/use-cases/get-group-expense.spec.ts)。HTTP経由の実PG17は[`expense-recording-local-runtime.integration.spec.ts`](../../apps/api/test/expense-recording-local-runtime.integration.spec.ts)（#433）
- Web Client（#434）: `/groups/[groupId]/expenses/[expenseId]`のServer Componentが[`group-expenses-server.ts`](../../apps/web/src/features/expenses/graphql/group-expenses-server.ts)からServer間で送る。訂正の画面（#436）も、開いたときは同じ読取りを使い、読み直すときだけBrowserから送る。支出を読めた後に`Query.group`を読み、どちらかを読めなければ何も出さない。`INVALID_INPUT`は`NOT_FOUND`と同じ案内にする。`viewerCanCancel`がtrueのときだけ取消の操作を出し、取消で`version`を送る（#435）。`viewerCanCorrect`がtrueのときだけ訂正の画面へのLinkを出す（#436）。取消済みなのに取り消せる応答、取り消せないのに訂正できる応答、履歴と合わない`version`は契約外とする。Browserでの検証は[`expense-detail.e2e.ts`](../../apps/web/e2e-auth/expense-detail.e2e.ts)

## 入口制限

- Knowledge State: Confirmed（[Accepted ADR](../adr/graphql-entry-hardening.md)、#293・#316）
- 全Operationに共通の実行前検査。Operation entryへ個別に複製しない
- Transport: POST＋`application/json`の単一Operationだけ。GET・batch・`extensions`・GraphiQL・introspection（`__typename`は許可）は受け付けない。HTTP statusとBody上限は[`openapi.yaml`](openapi.yaml)を参照する
- 上限: token 1,000、深さ5、alias 5、top-level field 5、認証付きtop-level field 1、Mutationのtop-level field 1、directive 10。文書内のすべてのOperationに適用する
- 標準検証の手間: graphql-jsの標準検証は、上の承認値とは別に固定の打切りを持つ（graphql 16.15.0以降。値は変更できない）。token上限内でも、同じresponse keyを1つのselection setに数百個並べるような文書は、ほかの違反と同じ400で拒否する
- 認証付きfield: 未認証で公開するroot fieldの許可List（[`graphql-entry.ts`](../../apps/api/src/presentation/graphql/graphql-entry.ts)の`PUBLIC_ROOT_FIELDS`、現在は`Query.apiStatus`だけ）にないroot field。Operationを追加するTaskは、未認証で公開する場合だけ許可Listへ足す
- Error: 違反は`{ errors: [{ message, extensions: { code: 'INVALID_REQUEST', requestId } }] }`（`data`なし、固定message）。全Compositionで同じ形
- Complexity: 導入しない。引数付きPagination・ネストList・Context横断fieldを追加するTaskでCost分析の要否を判定する
- Test: [`graphql-request-body.spec.ts`](../../apps/api/src/presentation/graphql/graphql-request-body.spec.ts)、[`graphql-document-limits.spec.ts`](../../apps/api/src/presentation/graphql/graphql-document-limits.spec.ts)、[`graphql-entry.spec.ts`](../../apps/api/src/presentation/graphql/graphql-entry.spec.ts)、[`app.spec.ts`](../../apps/api/src/app.spec.ts)

## Open Questions / Gate

- Group Managementのその他のOperation（Membership等）、Expense Recordingのその他のOperation（Receipt等）、Settlementの公開Operationは、対応Use Case、本人性、認証認可、公開Error契約がReadyになったTaskで追加する
- 業務Operationの本人性（Operation単位の認証lease）、Origin・CSRF、公開Error code 9種（`RATE_LIMITED`は[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md)§7で追加。#332）、存在非開示の公開形（`NOT_FOUND`の同一化）、no-storeは[業務GraphQLの認証境界ADR](../adr/business-graphql-authentication-boundary.md)でAcceptedとなり、共通境界は#317で実装済み。`Mutation.createGroup`と`Query.myGroups`（#312）、招待コード3操作（#335）、コード入力・本人Pending一覧・受諾（#337）、Group概要・招待取消（#360）、支出の登録・一覧（#388）、支出の訂正・取消・詳細（#432）で`Confirmed`とした。後続の業務Operationも各公開Taskで`Confirmed`にする
- Paginationは支出一覧の`after`（#388）だけを決めた。その他のOperationのPaginationとN+1は未決または別Taskの対象である。Complexityは[入口制限](#入口制限)のReview Triggerで判定する。招待6操作以外のRate limitはProduction Gate（同ADR Decision 6）。招待6操作は[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md)§7のRateを掛ける（予約は#332、`AuthenticatedOperation`の予約呼出しと公開写像は#335、一覧・受諾への適用は#337）
- 未決事項をこのcatalogだけでAcceptedにせず、必要なDecisionと実装Evidenceが揃うまで`Confirmed`にしない

関連Task: [#142](https://github.com/takeshi-arihori/kakei_app/issues/142)
