# Group Management Application

既存`GroupCommandService`はGroupの純粋判断とstandalone `GroupRepository`を調整する。認証・SQL・暗号の実装をDomainへ移さず、公開API/通常mainへの接続は別Gateとする。

## #241 コードからのInvitation作成

`use-cases/registered-recipient-invitation-service.ts`の`RegisteredRecipientInvitationService.create`が、`CreateInvitationFromRecipientCode`の内部契約を実装する。入力は不透明なcredential handle（`SessionCredential`、#330）、不変CodeSecret、groupId、expectedVersion、operationIdだけ。handleは中身を読まず、`isSessionCredential`で`parse`が作った本物か（Prototypeが同じだけの偽Object・Proxy・Copyでないか）を確かめて`RecipientCodeSessionPort.use`へ渡す。lease内のCSRF不一致（`csrf-rejected`）はGroupを読まずにそのまま返す（[ADR](../../../../../docs/adr/recipient-invitation-public-contract.md)）。Actor/宛先/Role/codeIdのClient申告、未知field/accessor/prototype、不正VO/版をawait前に拒否し、正規秘密値VOの派生prototypeも受け付けない。caller/recipient/codeIdは`RecipientCodeSessionPort.use`の検証済みfactsから得て、各Callbackのawait前に固定する。

新規作成は認可付きGroup loadと期待版照合後、全blocking Lock後Clock/Server InvitationIdを使い`Group.inviteParticipant`へ委譲する。現在Owner/Active/人数4未満/自己・Active重複判断を重複実装しない。7日Pendingを作るだけでParticipantを追加せず、枠予約なし・Owner譲渡後Pending維持・本人受諾・Left後の新Participantでの再参加を変更しない。

### 再送と保存計画

1. caller-only preflightでGMのActor内・全Command/全Group共通operation namespaceを照会する。成功は保存action/version、Group/要求版、保存proof世代/値、元Actor/operation、最小結果を照合して返す。現在Owner/現在Group版/宛先有効性/code行/current proof鍵を条件にしない。
2. missはNoReplayだけで終え、新規専用lease内でもownerがoperationを再照合する。並行成功があればcreateせず再送へ収束する。二つのleaseは別Transactionであり、preflightで業務保存しない。
3. createだけ認可付きGroup load/純粋判断/current proof作成を行う。`RecipientInvitationCommitPlan`は新Group/期待版、Invitation Created履歴、空のmembership/Closing変更、typed fingerprintと最小成功結果、codeId/recipient binding、同scopeの確定本文handleを持つ。
4. GM-owned `stage(scope, handle, plan)`が保存とGM Auditをstageして同scopeの登録Adapterによる証跡を返し、Applicationが`scope.consume(handle, evidence)`を一度だけ要求する。standalone commit/別Poolへfallbackしない。実コードWriter/Invitation/両Context Auditの原子性は下記#243の内部統合で検証する。

失敗/Conflict/Mismatchでは成功operationを保存せず、業務状態の部分commitを認めない。業務拒否と照合不一致は例外ではなく型付きの結果で返す（#333、[ADR](../../../../../docs/adr/recipient-invitation-public-contract.md) Implementation）。

- 再送照合: 保存operationが別Commandのもの（legacy `CommandFingerprint`）か、Group・要求版・コード（保存世代のproofでverifyがfalse）が違えば`operation-mismatch`を返す。照会したActor・operationと違う保存Recordや、保存fingerprintの自己整合の崩れは保存の不整合なので障害にする。proof鍵の障害はverifyの例外のまま伝え、照合不一致と型付けしない。
- 新規判断: 判定順は在籍→版→Domain（#36と同じ）。非在籍（Group不在を含む）はGroupを復号せずに`unavailable-to-actor`、在籍者の版の不一致は`conflict`、版の一致後のDomain拒否のうち現在Ownerでない・Active以外（Closing、Archived）・Active 4人・宛先のActive重複（自己招待を含む）は`unavailable-to-actor`にまとめる。ADRが列挙しない拒否（Owner不在の不整合、Server生成IDの衝突等）は障害にする。
- 拒否はどれも業務計画（`beginPlan`）の前に返すので、lease ownerが消費権を手放し、拒否Auditだけをcommitする（[認証のpostgres README](../../shared/infrastructure/authentication/postgres/README.md#333-コード入力の型付き拒否と照合不一致)）。公開Error（`NOT_FOUND`、`CONFLICT`、`OPERATION_MISMATCH`）への写像は#337が行う。

Callback障害/結果不明はlease ownerのrollback/unavailableへ委譲する。新operationや新規処理の自動retryは行わず、明示再送で保存成功を再照会する。Responseはkind/groupId/invitationId/versionだけで、codeId/宛先/Profile/原コード/proofを展開しない。

### fingerprintと共通namespace

`group-policy-digest.ts`の`recipientCodeInvitationFingerprint`は既存GM canonical TLVを用いる。tag1は`group-recipient-invitation-fingerprint/v1`、2は新action、3はGroup ID、4は要求版の十進表記、5はproof鍵世代、6は32byte proof。tag昇順・1byte tag/4byte big-endian length、文字はUTF-8、proofはbinaryとする。旧string用vectorと既存locatorのtag/内容は変更しない。

proofはGM独立用途`gm-recipient-code-request/v1`の保存世代で照合し、lookup Digest/状態MACや原コードを既存JSON `CommandFingerprint`へ入れない。proof/byte列は同期Copyする。再送は保存世代でverifyし、current世代で作り直さない。新規のcodeId/宛先bindingは保護operation内だけへ保存する。

`RecipientInvitationRepository.findOperation`はlegacy `StoredOperation`も同じnamespaceから返す契約で、新Commandは異actionをMismatchにする。新しいコード用locator/Table/namespaceを作らない。新recordをlegacy readerへ無理に渡さず、既存codec/旧Command側を含む相互の異action拒否と同一保存kernelへの物理接続は[#242の保存Adapter](../infrastructure/postgres/README.md)で実装する。#241時点では既存Repository/SQL codecを変更せず、新しいrecordを実保存しなかった。現在の#242は共通kernelと新旧codecの相互Mismatchを実PGで検証する。

### 能力と未接続の境界

- `findOperation`: Actor/operationだけで保護検証済み保存成功を読む。Group復号/現在権限を再送条件にしない。
- `loadForInvitation`: membershipの存在非開示を先に照合し、権限外decrypt0を維持してGroupと版を固定する。実Lock/復号は#242のEvidenceが必要。
- `currentProofKeyVersion`: Actorより前に固定済みのGM key-stateを読む。Callback内で後付けLockしない。
- `stage`: Group/版/履歴/共通operation/GM Auditと、handle/codeId/宛先/operation/本文のregistry attestationを同scopeへ束縛する。接続所有権/commit能力を借用しない。

`registered-recipient-invitation-service.spec.ts`はfake lease/参加Portで入力・順序・Group判断・再送・結果不明・障害・snapshot/本文非漏出を検証する。proofの計算は合成鍵を使う既存暗号Adapterを使用し、`recipient-code-invitation-fingerprint.spec.ts`は独立encoder/byte Copy/用途/形式と旧locatorの不変を照合する。fakeのscope/証跡/commit/競合は実認証・SQL・registry・atomicityの証明ではない。

実GM Adapter/相互codec/namespace/復号0/保存証跡は#242、コード消費と両Context共通commitは下記#243で検証し、清掃/Restoreは#244/#245、公開契約/UIは#246以降へ残す。通常main/Dev/HTTPへのwiring、新Provider/Production有効化は行わない（#241〜#243時点。使い捨て開発Compositionへの接続は#338、[招待の開発Composition ADR](../../../../../docs/adr/development-composition-recipient-invitation.md)）。


## #242の保存Adapter

[GM-owned認証Scope参加](../infrastructure/postgres/README.md)が本Portを実装する。共有認証の登録関数から得たquery/run/beginPlan/attestの限定能力を非公開保持し、key-stateをActorより前に固定する。操作全体の受領/完了/失敗を追跡し、認可load/期待Root/履歴/最小結果/本文を照合して、共通保存kernelと実GM Auditの成功後だけ証跡を返す。code行/宛先Actor/current proof鍵を読まない保存世代replayと、旧Commandとの共通namespaceを維持する。

この接続の実PG検証は、認証owner/コード消費Writerを合成したGM参加境界である。#241のfake検証や#242の成功から、#243の実Session本人性・実コード消費・両Context業務atomicityを推論しない。公開API/UIと通常main/Dev/Productionは未接続のまま（#243時点。#338で使い捨て開発Compositionだけが`/graphql`へ接続した。通常main・Productionは未接続）。


## #243の実内部統合

[内部Composition](../../recipient-invitation-runtime.ts)は本Serviceへ実lease/実GM Adapter/proofを注入し、同じregistryで実コード消費と両Auditまでを共通commitする。`create(command, signal?)`の中断要求はPortを通してlease ownerへ渡す。ServiceはSQL/接続所有/コードRecordを持たず、Groupの既存Domain判断を維持する。

caller-only missと専用lease内の再照合、コードLock待機後の再照合により、並行成功を消費済み/期限理由で誤拒否しない。保存障害/結果不明後の一回照合はlease ownerが行い、Serviceの新規Callbackを自動retryしない。確定本文だけを返し、照会missで結果不明を確定失敗へ読み替えない。実検証と未実証の運用境界は[認証保存README](../../shared/infrastructure/authentication/postgres/README.md#243-実コード消費と内部composition)に記載する。


## #308 自分のGroup一覧のQuery

[Group一覧ADR](../../../../../docs/adr/group-create-and-my-group-list-contract.md)の論点2〜4を、`use-cases/list-my-groups.ts`の`MyGroupQueryService.listMyGroups`が実装する。入力は信頼済みActorだけで、結果は表示属性なしの要約（`groupId`、`lifecycle`、`myRole`、`activeParticipantCount`、`createdAt`、`joinedAt`、`deleteEligibleAt`、#337の`version`）を作成の新しい順（同時刻は`groupId`昇順）に最大50件と`hasMore`で返す。

- `my-group-list-read-port.ts`の`MyGroupListReadPort.readCandidates`へ51件を要求する。Portは1 Transactionで索引のhitを`groupId`昇順に固定版で読み、版を確かめた`Group`をその版（#337の`version`）と一緒に、索引のhit数とともに返す。Lock後に自分の索引行が消えていたGroupは、退出等との競合として復号せずに除く（#306 2A）。障害は`Unavailable`にし、一部だけは返さない。
- 索引のhitは認可の根拠にしない。ApplicationがArchived以外は自分のActive Participant、ArchivedはownerAtArchiveだけを許す述語で再認可し、否の候補は除いて`MyGroupListIntegrityAlertPort`へ`groupId`だけを通知する。Leftの旧Participantは対象にせず、再参加は新しいParticipantで判定する。
- `createdAt`は`joinOrder = 1`の参加者の`joinedAt`から導出する。対象者の述語と7項目の導出は、#358のGroup概要と共有する`use-cases/group-viewer-summary.ts`に置く（`viewerParticipantOf`、`summarizeForViewer`）。
- `hasMore`は索引のhit数が51件あるかで決める（#306 2A）。Portが競合で除いた候補と、再認可で除外した候補も数え、続きがある可能性を隠さない。
- Portの`Unavailable`・例外、hit数の不整合（要求件数の超過、返したGroup数より少ない、整数でない）、`groupId`の重複、`joinOrder = 1`の参加者がないGroup、通知の失敗は、一覧全体を`MyGroupListApplicationError('UNAVAILABLE')`にする。

索引のKeyは[Actor単位のGroup索引ADR](../../../../../docs/adr/group-actor-membership-index.md)（#306）に従い、`group-policy-digest.ts`の`actorMembershipIndexDigestInput`とContext単位の`GroupActorMembershipIndexKeyPort`で作る。GroupIdを入力に含めず、Group DEK・Group単位HMAC・locator・Audit鍵と共有しない。書込は#309のState Writer、読取は#310の[`PostgresMyGroupListReader`](../infrastructure/postgres/README.md#310-自分のgroup一覧の読取)。

`list-my-groups.spec.ts`はfake Portで対象・写像・並び・上限・除外と通知・障害を検証する。fakeの成功はPostgreSQLのLock、復号、索引の存在非開示の証明ではなく、#310の`test/my-group-list-reader.integration.spec.ts`で実PG検証する。GraphQL公開は#312で、Security auditは書かない（ADR論点4）。

## #312 公開Transportからの入力組立

`use-case-inputs.ts`の`createGroupCommandFrom`と`listMyGroupsQueryFrom`は、認証leaseが与えたActorとClientの`operationId`（文字列）から、`createGroup`のCommandと一覧のQueryをDomain Value Objectで組み立てる。依存表上PresentationはDomainを参照できないため、Value Objectの生成だけをここに置く。業務Ruleと再送照合は既存Use Caseのままで、`operationId`のUUIDv4形式の公開検査は[GraphQL Presentation](../presentation/graphql/README.md)が先に行う。

## #337 招待の公開経路の入力組立と結果の読取

- `recipientCodeEntryFrom`は、コード入力のClient入力を専用leaseより前に秘密値（共有認証の`RecipientCodeSecret.parse`）とValue Objectへ固定する。コードが正規形でなければnullを返し（Presentationが`INVALID_INPUT`にする）、入力値を例外へ含めない。コードの形式の正本は共有認証に置き、Presentationへ複製しない。
- `createInvitationFromRecipientCodeCommandFrom`は、固定した入力と共通GraphQLが作ったcredential handleから`RegisteredRecipientInvitationService.create`のCommandを組み立てる。handleの中身は開かない。
- `listMyPendingInvitationsQueryFrom`と`acceptRecipientInvitationCommandFrom`は、認証leaseが与えたActorから本人Pending一覧（#352）のQueryと受諾（#353）のCommandを組み立てる。
- `registered-recipient-invitation-service.ts`の`readRecipientInvitationCreated`は、`create`がcommit後に返す確定本文（`kind`・`groupId`・`invitationId`・`version`）を厳格に読み、公開結果の`groupId`と`invitationId`だけを返す。形が違えばnull。本文の形はこのModuleが所有するので、読取も同じModuleに置く。`version`は成功再送でも作成直後の値なので返さない（ADR §2）。
- 自分のGroup一覧の読取Port（`my-group-list-read-port.ts`）は、Groupと一緒にLock後に照合した版（`LoadedGroup`）を返し、`list-my-groups.ts`は1以上の安全な整数でない版を一覧全体の`UNAVAILABLE`にして、要約へ`version`を足す（ADR §4。Ownerのコード入力の期待版）。

## #334 宛先索引の鍵Port

[招待の公開契約ADR](../../../../../docs/adr/recipient-invitation-public-contract.md)§5の宛先索引は、本人Pending一覧の候補列挙（#352）と受諾の事前認可（#353）だけに使う射影で、認可の根拠にしない。Keyは`group-policy-digest.ts`の`invitationRecipientIndexDigestInput`（用途`group-invitation-recipient-index/v1`、宛先のActor subjectだけでGroupIdを含めない）とContext単位の`GroupInvitationRecipientIndexKeyPort`で作る。書込は`currentDigest`（現行鍵版だけ）、読取は`candidateDigests`（現行とRetiredの全候補）を使う。Group DEK・Group単位HMAC・locator・Actor単位Group索引・Audit鍵とMaterialを共有せず、用途の型が違うのでActor単位Group索引の鍵Portとは取り違えられない。書込は#334のState Writer（[Infrastructure README](../infrastructure/postgres/README.md)）、読取は#352の一覧と#353の受諾の事前認可（どちらも下の節）が担当する。

## #352 本人宛てPending一覧のQuery

[招待の公開契約ADR](../../../../../docs/adr/recipient-invitation-public-contract.md)§5の一覧の読取と§6の表示項目を、`use-cases/list-my-pending-invitations.ts`の`MyPendingInvitationQueryService.listMyPendingInvitations`が実装する。入力は認証で確立した宛先本人だけで、結果は`invitationId`、`groupId`、`groupVersion`、`invitedAt`、`expiresAt`、`activeParticipantCount`の6項目を`invitedAt`の新しい順（同時刻は`invitationId`昇順）に最大20件と`hasMore`で返す。Group名や他人宛ての招待は返さず、Groupの閲覧権限にもならない。

- `my-pending-invitation-list-read-port.ts`の`MyPendingInvitationListReadPort.readCandidates`へ50件を要求する。Portは1 Transactionで宛先索引のhitを`groupId`昇順に固定版で読み、Groupとその版、索引の候補が50件を超えたか（`moreCandidates`）を返す。Lock後に自分の索引行が消えていたGroupは、並行の受諾・取消等との競合として復号せずに除く。
- 索引のhitは認可の根拠にしない。候補を読んだ後にClockを1回だけ読み、GroupがActive、自分がActive Participantでない、自分宛てのPendingがある、で再認可する。否のGroupは除いて`MyPendingInvitationListIntegrityAlertPort`へ`groupId`だけを通知する。自分宛てのPendingのうち`now >= expiryAt`のものは不整合ではないので、黙って除く（索引は期限で絞らない）。同じGroupの自分宛てPendingはそれぞれ1件として返す。
- `hasMore`は、有効な招待が20件を超えたか、Portの`moreCandidates`で決める。
- Portの`Unavailable`・例外、契約違反（50件の超過、`groupId`の重複、1以上の安全な整数でない版、真偽値でない`moreCandidates`）、Clockと通知の失敗は、一覧全体を`MyPendingInvitationListApplicationError('UNAVAILABLE')`にする。元の例外は原因として保持せず、messageにActorを含めない。

`list-my-pending-invitations.spec.ts`はfake Portで対象・写像・期限の境界・除外と通知・並び・上限・`hasMore`・障害を検証し、実PGの読取は#352の`test/my-pending-invitation-list-reader.integration.spec.ts`で検証する。GraphQL公開は#337、開発Compositionへの接続は#338（`test/recipient-invitation-local-runtime.integration.spec.ts`で`/graphql`経由の実PGを検証）で、Security auditは書かない（ADR 5-audit）。

## #353 公開経路の受諾と事前認可

[招待の公開契約ADR](../../../../../docs/adr/recipient-invitation-public-contract.md)§3の受諾のErrorと§5の受諾の事前認可を、`use-cases/accept-recipient-invitation.ts`の`RecipientInvitationAcceptanceService.accept`が実装する。入力は認証で確立した宛先本人、`operationId`、`groupId`、`invitationId`、本人Pending一覧で得た期待版である。内部Commandの`GroupCommandService.acceptInvitation`は宛先索引で事前認可せず、非宛先にもGroupを復号して`CONFLICT`を返すので、公開経路へ接続しない。

- 期待版が1以上の安全な整数でなければ、I/Oの前に`INVALID_EXPECTED_VERSION`にする。
- fingerprintは内部Commandと共通の`acceptInvitationFingerprint`で作り、Actor内・全Command共通のnamespaceで再送とMismatchを判定する。内部Commandで保存した同じ内容の受諾も再送として返す。
- `recipient-invitation-acceptance-port.ts`の`RecipientInvitationAcceptancePort.acceptAsRecipient`は1 Transactionで、成功再送の照合、宛先索引の照会（missなら復号せず`NotRecipient`）、`FOR UPDATE`、同じTransactionでの成功再送の再照合（並行した同じoperationの成功へ収束させる）と索引の再照会（missなら`NotRecipient`）、復号と固定版の確認を行い、Lock中に同期の`decide`を呼ぶ。
- `decide`は版の照合をDomainより前に置き（不一致は`CONFLICT`。#36の内部Commandと同じ順）、一致した場合だけParticipantIdとClockを1回ずつ得て、Domainの`acceptInvitation`で判断する。Groupが非Active、Invitationの不在・Pendingでない・期限切れ（`now >= expiryAt`）・他人宛て、Active Participantの上限（4人）、自分がすでにActive Participant、は`NOT_FOUND`にまとめる。ADRに列挙のない拒否（招待より前の時刻、ParticipantIdの衝突、Clock・ID生成の失敗）は`UNAVAILABLE`にする（#353のDecision Check）。
- 宛先索引でhitしない者は、期待版が違っても`CONFLICT`ではなく`NOT_FOUND`にする。拒否は確定した失敗なので、結果不明の照合をしない。
- Portの`Unavailable`・例外（COMMIT結果不明を含む）は、同じoperationの保存成功を`findOperation`で1回だけ照合する。見つかればその結果、別内容・別actionなら`OPERATION_MISMATCH`、無い・読めないなら`UNAVAILABLE`にする。新規処理は再実行しない。
- Errorのmessageと原因にActor・Group・Invitation・digestを含めない。Security auditとAlertは書かない（既存の受諾Commandと同じで、ADRはAlertを一覧だけに定める。#353のDecision Check）。

`accept-recipient-invitation.spec.ts`はfake Portで入力検査、fingerprintの共有、判断の順序と写像、Clockの読取、再送、結果不明の照合を検証する。PostgreSQLの事前認可・Lock・競合は`test/recipient-invitation-acceptance.integration.spec.ts`で実PG検証する。GraphQL `acceptInvitation`での公開は#337、開発Compositionへの接続と`/graphql`経由の実PGは#338。

## #358 Group概要のQuery

[Group概要と招待取消のADR](../../../../../docs/adr/group-overview-and-owner-invitation-cancel-contract.md)の§1〜§3と契約ID GOのApplication側を、`use-cases/get-group-overview.ts`の`GroupOverviewQueryService.getGroupOverview`が実装する。入力は認証で確立した閲覧者と`groupId`だけで、結果は`myGroups`の1行と同じ7項目（`groupId`、`lifecycle`、`myRole`、`activeParticipantCount`、`createdAt`、`joinedAt`、`deleteEligibleAt`）、固定版の`version`、Active参加者の一覧（`activeParticipants`、#387）、Owner向けPending招待一覧（`pendingInvitations`）である。退出した参加者、履歴、Close進捗、表示属性は返さない。

- `group-overview-read-port.ts`の`GroupOverviewReadPort.readForViewer`は1 Transactionで、`group_actor_access_index`の照会（missなら復号せず`NotIndexed`）、`FOR SHARE`、同じTransactionでの索引の再照合（消えていれば復号せず`NotIndexed`）、復号と固定版の確認を行い、commitしてからGroupとその版を返す。障害は`Unavailable`にする。
- 索引のhitは認可の根拠にしない。Portの後に、`myGroups`と同じ述語（Archived以外は自分のActive Participant、ArchivedはownerAtArchive）で再認可する。否なら`GroupOverviewIntegrityAlertPort`へ`groupId`だけを通知して`NOT_FOUND`にする。`NotIndexed`は通知せずに同じcode・messageの`NOT_FOUND`にし、不在と権限外を区別しない。
- 再認可を通った後にClockを1回だけ読む。GroupがActiveで、閲覧者が現在Owner（`ownerParticipantId`が閲覧者のParticipant）のときだけ、`now < expiryAt`のPendingを`invitedAt`の新しい順（同時刻は`invitationId`昇順）に最大20件と`hasMore`で返す。項目は`invitationId`、`invitedAt`（`createdAt`）、`expiresAt`（`expiryAt`）だけで、宛先・発行者は返さない。Owner譲渡前の招待も現在Ownerに出る。非Owner、Closing・Canceling、Archived（`myRole = Owner`でも）は`null`。
- `activeParticipants`は[手入力支出の公開契約ADR](../../../../../docs/adr/manual-expense-public-contract.md) §2に従い、Active参加者の`participantId`・`joinOrder`・`isMe`・`isOwner`だけを`joinOrder`の昇順で返す。概要を見られる人には、役割と段階によらず返す。Archivedでは終了した時点のActive参加者を返し、`isOwner`は`ownerAtArchive`の1件になる。Actorの識別子は返さない。
- `version`と2つの一覧は、Portが返した同じ固定版のGroupから作る。
- Portの`Unavailable`・例外、契約違反（別の`groupId`、1以上の安全な整数でない版、未知の`kind`）、`joinOrder = 1`の参加者がないGroup、Clockと通知の失敗は、全体を`GroupOverviewApplicationError('UNAVAILABLE')`にする。元の例外は原因として保持せず、messageにActor・Group・digestを含めない。
- 業務状態を変えない。ADR 6AによりSecurity auditとGMの招待Auditは書かない。

`get-group-overview.spec.ts`はfake Port・Alert・Clockで対象者と7項目、参加者一覧の内容・並び・退出と再参加・段階ごとの扱い、Pending一覧の条件・期限の境界・並び・上限・`hasMore`・Owner譲渡、`NotIndexed`と再認可の否の区別、判定の順序、障害を検証する。PostgreSQLの事前認可・Lock・競合・復号0は`test/group-overview-reader.integration.spec.ts`で実PG検証する。入力の組立とGraphQL `group(groupId)`での公開は#360、開発Compositionへの接続は#361。

## #359 Ownerによる招待取消（公開経路）

[Group概要と招待取消のADR](../../../../../docs/adr/group-overview-and-owner-invitation-cancel-contract.md)の§4と契約ID OCのApplication側を、`use-cases/cancel-owner-invitation.ts`の`OwnerInvitationCancellationService.cancel`が実装する。入力は認証で確立した操作者、`operationId`、`groupId`、`invitationId`、Group概要で得た期待版である。内部Commandの`GroupCommandService.cancelInvitation`はaccess索引で事前認可せず、非在籍者にもGroupを復号して`CONFLICT`を返すので、公開経路へ接続しない。

- 期待版が1以上で、+1しても安全な整数でなければ、I/Oの前に`INVALID_EXPECTED_VERSION`にする（公開経路ではPresentationが先に`INVALID_INPUT`で拒否する。#360）。
- fingerprintは内部Commandと共通の`cancelInvitationFingerprint`で作り、Actor内・全Command共通のnamespaceで再送とMismatchを判定する。内部Commandで保存した同じ内容の取消も再送として返す。
- `owner-invitation-cancellation-port.ts`の`OwnerInvitationCancellationPort.cancelAsOwner`は1 Transactionで、成功再送の照合（hitすれば索引もGroupも見ずに返すので、Owner譲渡・退出の後も再送できる）、`group_actor_access_index`の照会（missなら復号せず`NotIndexed`）、`FOR UPDATE`、同じTransactionでの成功再送の再照合と索引の再照合（消えていれば復号せず`NotIndexed`）、復号と固定版の確認を行い、Lock中に同期の`decide`を呼ぶ。取消の成功後も自分の索引行は残るので、並行した同じoperationの取消はLock後の再送照合で先行した保存へ収束する。
- `decide`は版の照合をDomainとClockより前に置き（不一致は`CONFLICT`。#36の内部Commandと同じ順）、一致した場合だけClockを1回読み、Domainの`cancelInvitation`で判断する。ADR §4の手順6の`NOT_CURRENT_OWNER`、`GROUP_NOT_ACTIVE`、`INVITATION_NOT_FOUND`、`INVITATION_NOT_PENDING`、`INVITATION_EXPIRED`（`now >= expiryAt`）は`NOT_FOUND`にまとめる。ADRに列挙のない拒否（`OWNER_MISSING`、招待より前の時刻等）とClockの失敗は`UNAVAILABLE`にする。Owner譲渡の後は、旧Ownerが作った招待も現在Ownerが取り消せる。
- 保存計画は招待の`Cancelled`だけを変更にし、結果は`InvitationCancelled`。Domainが`accessPolicyVersion`を進め、宛先索引はState Writerが同じTransactionで置き換える。
- access索引でhitしない者（不在、非在籍、Left、自分宛てのPendingだけの非在籍者、別Groupの在籍者）は、期待版が違っても`CONFLICT`ではなく`NOT_FOUND`にする。拒否は確定した失敗なので、結果不明の照合をしない。
- 結果は`groupId`と`invitationId`だけで、`version`を返さない（成功再送で古い版が返るため。Clientは概要を取り直す）。
- Portの`Unavailable`・例外（COMMIT結果不明を含む）は、同じoperationの保存成功を`findOperation`で1回だけ照合する。見つかればその結果、別内容・別actionなら`OPERATION_MISMATCH`、無い・読めないなら`UNAVAILABLE`にする。新規処理は再実行しない。
- Errorのmessageと原因にActor・Group・Invitation・digestを含めない。ADR 6AによりSecurity auditとGMの招待Auditは書かず、ADR 5AによりRateも掛けない。取消は消費済みの招待コードを戻さない（OC-INV-2）。

`cancel-owner-invitation.spec.ts`はfake Port・Clockで入力検査、fingerprintが内部Commandの保存するものと一致すること、判断の順序（版→Clock→Domain）と写像、保存計画、結果の形、再送、結果不明の照合を検証する。PostgreSQLの事前認可・Lock・競合・復号0は`test/owner-invitation-cancellation.integration.spec.ts`で実PG検証する。入力の組立とGraphQL `cancelInvitation`での公開は#360、開発Compositionへの接続は#361。

## #360 Group概要と招待取消の入力組立

`use-case-inputs.ts`の`getGroupOverviewQueryFrom`と`cancelOwnerInvitationCommandFrom`は、認証leaseが与えたActorとClientの入力から、概要（#358）のQueryと取消（#359）のCommandをDomain Value Objectで組み立てる。IDのUUIDv4形式と期待版の範囲の公開検査は、[GraphQL Presentation](../presentation/graphql/README.md)が先に行う。`cancelOwnerInvitationCommandFrom`のCommandは公開経路専用の`OwnerInvitationCancellationService`へ渡し、内部Commandの`GroupCommandService.cancelInvitation`には使わない。

## #383・#426 支出のための在籍の判断

[支出登録の整合性と保護保存のADR](../../../../../docs/adr/expense-registration-consistency-and-protection.md)§1と、精算前の訂正・取消（[Epic #424の承認](https://github.com/takeshi-arihori/kakei_app/issues/424#issuecomment-8174902351)）のうち、Group Managementの判断を`expense-membership.ts`が行う。どれも、Lockで固定した版のGroupと、認証で確立した操作者だけから決める純粋な関数である。

- `judgeExpenseRegistration`: ActiveなGroupのActive参加者なら、Active参加者の全員の`participantId`と`joinOrder`を参加順に返す。
- `judgeExpenseViewing`: Group概要と同じ対象者（`viewerParticipantOf`）なら、閲覧できる事実だけを返す。Closing中の参加者とArchivedの`ownerAtArchive`を含む。
- `judgeExpenseChange`（#426、訂正・取消用）: ActiveなGroupのActive参加者なら、本人の`participantId`・`joinOrder`と、現在のOwnerかだけを返す。支出の登録者かどうかと、変更の権限の判定は、支出を所有するExpense Recordingが行う。
- `judgeExpenseDetailViewing`（#426、支出1件の詳細用）: `judgeExpenseViewing`と同じ対象者に、現在のOwnerかとGroupがActiveかを返す。Archivedには現在のOwnerがいないので、`ownerAtArchive`もOwnerとしない（一覧・概要の役割の表示とは違う）。
- それ以外は、理由を区別しない`NotAvailable`にする。

結果の型は、Expense Recordingと共有せずここで宣言する。Lock、索引の照合、復号、不整合の通知は[保存Adapter](../infrastructure/postgres/README.md#383426-支出のための在籍確認)が行う。

## #454 精算のための在籍の判断

精算の操作と参照（[Epic #451の承認](https://github.com/takeshi-arihori/kakei_app/issues/451#issuecomment-8297462906)と[具体化](https://github.com/takeshi-arihori/kakei_app/issues/451#issuecomment-8297481608)）のうち、Group Managementの判断を`settlement-membership.ts`が行う。支出用と同じ純粋な関数で、否の結果と現在のOwnerの判定は`membership-judgment.ts`で共有する。

- `judgeSettlementOperation`（申請・承認・却下・取り下げ用）: ActiveなGroupのActive参加者なら、本人の`participantId`・`joinOrder`と、現在のOwnerか（`isCurrentOwner`）だけを返す。
- `judgeSettlementViewing`（参照用）: `judgeExpenseViewing`と同じ対象者に、本人の`participantId`・`joinOrder`、Ownerの参照範囲を持つか（`isOwner`）、GroupがActiveか（`isGroupActive`）だけを返す。支出の詳細用と違い、Archivedの`ownerAtArchive`も`isOwner`を真にする。Archive後もOwnerの参照範囲を持つためである（[ADR #55](../../../../../docs/adr/snapshot-revision-security-and-retention.md)§4）。
- それ以外は、理由を区別しない`NotAvailable`にする。Ownerの主体参照とほかの参加者の情報は返さない。

どちらの`Confirmed`も在籍だけを示す。精算への関与と、操作の資格は、精算を所有するSettlementが判定する。退出した人・再参加した人の精算の参照と承認は、退出を公開する前に決める。
