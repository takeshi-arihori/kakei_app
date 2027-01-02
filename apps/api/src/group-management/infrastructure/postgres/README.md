# GMのPostgreSQL保存と認証Scope参加

[Task #242](https://github.com/takeshi-arihori/kakei_app/issues/242)、[Accepted招待コード設計](../../../../../../docs/security/invitation-code-lifecycle.md)に従う。Domain/公開API/通常main・Devの接続は変更しない。

## 保存責務

- [PostgresGroupCommitKernel](group-commit-kernel.ts)が既存locator key-state、CloseIntent登録、State Writer、保護operation、共通locatorを所有する。PoolやTransaction制御を持たない。
- [PostgresGroupRepository](group-repository.ts)はstandaloneのBEGIN/COMMIT/rollback/releaseと、Unique敗者の全rollback後の成功照会を所有する。COMMIT送信後の障害は接続を破棄し、確定失敗とせず同operationで照合する。
- 接続を借りるAdapterは、[`borrowConnection`／`returnConnection`](borrowed-connection.ts)を使う（#408）。Poolは貸出し中の接続を監視しないので、直接`pool.connect()`を呼ぶと、切断時の`error` Eventの受け手がなくAPIのProcessが終了する。`borrowed-connection.spec.ts`が、接続を切る偽ServerでAdapterごとに検証する。
- [State Writer](group-state-writer.ts)と[Preparer](group-record-preparer.ts)はoperation形式に依存せず、既存CAS/Policy版/現在行/追記履歴/在籍索引を共用する。
- #309: 同じState Writerが、[Actor単位のGroup索引](../../../../../../docs/adr/group-actor-membership-index.md)`group_actor_membership_index`も既存の在籍索引と同じActor集合・同じTransactionで置き換える。digestはContext単位の`GroupActorMembershipIndexKeyPort.currentDigest`（現行鍵版だけ）で作り、GroupIdを入力に含めない。鍵の失敗・不正値は保存全体を`Unavailable`にする。読取は下の#310の節。
- #334: 同じState Writerが、[招待の公開契約ADR](../../../../../../docs/adr/recipient-invitation-public-contract.md)§5の宛先索引`group_invitation_recipient_index`も同じTransactionで置き換える。載せるのは、GroupがActiveで、Pendingの宛先のうち、そのGroupのActive Participantでない者（重複なし、期限では絞らない）で、Close・Archive・受諾・取消・Leave等の後も保存のたびに全置換する。digestは`GroupInvitationRecipientIndexKeyPort.currentDigest`（現行鍵版だけ）で作り、GroupIdを入力に含めない。鍵の失敗・不正値・鍵版の混在は保存全体を`Unavailable`にする。鍵Portを注入しないComposition（#338より前の開発Composition）は宛先索引の表に触れず、宛先が1人以上いる保存を`Unavailable`にする（fail-closed）。実PG検証は`test/group-invitation-recipient-index.integration.spec.ts`。一覧の読取は下の#352の節、受諾の事前認可は下の#353の節。
- [共通Reader](group-read-repository.ts)はActor/opの全Command・全Group共通namespaceを読む。[operation codec](group-operation-record.ts)は旧payloadVersion1をbyte不変で使い、新payloadVersion2だけを追加する。Envelope/AAD/schemaVersionは既存形式を維持する。新旧actionの衝突は両側でMismatchにし、新actionを文字列fingerprintへ偽装しない。

## #310 自分のGroup一覧の読取

[`PostgresMyGroupListReader`](my-group-list-reader.ts)が[Group一覧ADR](../../../../../../docs/adr/group-create-and-my-group-list-contract.md)論点4と[Actor単位のGroup索引ADR](../../../../../../docs/adr/group-actor-membership-index.md)§2に従い、Applicationの`MyGroupListReadPort`を実装する。業務Poolの接続を自分で取得し、1 TransactionのBEGIN／COMMIT／ROLLBACK／releaseを所有する。認証Poolやleaseは扱わず、業務Transactionをleaseの内側で開閉するのは呼出し側（[業務GraphQLの認証境界ADR](../../../../../../docs/adr/business-graphql-authentication-boundary.md)）である。

1. 件数上限（1〜51）を検証し、鍵Portの`candidateDigests`で現行＋Retiredの全候補digestを得る。候補0件・空digest・不正／重複した鍵版は照会せずに失敗する。鍵Providerの待機中は接続を取らない。
2. 全候補のOR条件で`group_actor_membership_index`を引き、`group_aggregate_record.created_at`の新しい順（同時刻は`group_id`昇順）に最大`limit`件のGroupIdを得る。1つのGroupが複数の鍵版でhitする不整合は失敗にする。全候補missならGroup行を読まず、Group鍵の取得も復号もしない。
3. hitしたGroupをCommandの`FOR UPDATE`と同じGroupId昇順に`FOR SHARE`する。Lock待ちの間に削除されたGroupは除く。
4. Lock後に自分の索引行が残っているかを同じ候補digestで再確認する。消えていればLeave等との正常な競合として、復号せず、Alertもせずに除く。
5. 残ったGroupだけを既存の[共通Reader](group-read-repository.ts)で復号し、固定した`aggregate_version`／`access_policy_version`と一致することを確かめる。
6. commitし、Groupとその固定版（`myGroups.version`、#337）と、索引のhit数（競合で除いた件数を含む）を返す。

1の候補の検証、3〜5、Transactionの所有（失敗時のrollbackと接続の破棄）は、#352の宛先索引の読取と共通の[`context-index-candidate-read.ts`](context-index-candidate-read.ts)にある。表名は2つの射影索引の固定値だけを受け付け、型を迂回した値も照会前に拒否する。`context-index-candidate-read.spec.ts`は候補の検証、固定値以外の表名の拒否、GroupId昇順のLockと競合での除外を検証する。

索引行が残っているのに再認可で否になるGroupは返す。再認可と除外はApplicationが行い、[通知Adapter](../my-group-list-integrity-alert.ts)が固定の種別と`groupId`だけをCompositionの通知先へ渡す。鍵Port・接続・SQL・Lock・復号・版の不一致は一覧全体を`Unavailable`にしてrollbackし、rollbackにも失敗した接続はPoolへ戻さず破棄する。Lock timeout等のTransaction設定と、開発用鍵Providerの用途追加は#314のCompositionが持つ。Security auditは書かない（Group一覧ADR論点4）。

`test/my-group-list-reader.integration.spec.ts`は実PostgreSQLで、miss時の復号0、他Actorの非開示、並び・上限・Retired鍵版、2接続でのLock後の競合除外（Leave・削除）とcommit後の版、索引の不整合時のApplicationでの除外と通知、hit数による`hasMore`、各障害の全体失敗とLock解放を検証する。`my-group-list-reader.spec.ts`はrollback失敗時の接続破棄を検証する。

## #352 本人宛てPending一覧の読取

[`PostgresMyPendingInvitationListReader`](my-pending-invitation-list-reader.ts)が[招待の公開契約ADR](../../../../../../docs/adr/recipient-invitation-public-contract.md)§5 一覧の読取1〜3に従い、Applicationの`MyPendingInvitationListReadPort`を実装する。業務Poolの接続とTransactionの所有、認証Poolを扱わないことは#310の一覧と同じである。

1. 件数上限（1〜50）を検証し、宛先索引の鍵Portの`candidateDigests`で現行＋Retiredの全候補digestを得る。候補の検証と、鍵Providerの待機中に接続を取らないことは#310と同じ。
2. 全候補のOR条件で`group_invitation_recipient_index`を引き、索引行の`created_at`（Groupの最終保存時刻）の新しい順（同時刻は`group_id`昇順）に`limit`＋1件までのGroupIdを得る。`limit`件を超えたかを`moreCandidates`として返し、超えた分はLockも復号もしない（50件を超えたときの選び方は#352のDecision Checkに記録したADRの範囲内の具体化）。全候補missならGroup行を読まず、Group鍵の取得も復号もしない。
3. 先頭`limit`件を共通Helperで`FOR SHARE`し、Lock後に自分の宛先索引行が残っているかを再確認する。消えていれば並行の受諾・取消・Close・削除との正常な競合として、復号せず、Alertもせずに除く。
4. 残ったGroupだけを復号し、固定した版・Policy版との一致を確かめ、Groupと固定版を返す。

宛先・Pending・期限・GroupのActive・自分がActive Participantでないことの再認可はApplicationが行う。索引行が残るのに否となったGroupは、[通知Adapter](../my-pending-invitation-list-integrity-alert.ts)が固定の種別と`groupId`だけをCompositionの通知先へ渡す。障害は一覧全体を`Unavailable`にしてrollbackする。Security auditは書かない（ADR 5-audit）。#338で開発Compositionが通知先を固定Code`PENDING_INVITATION_LIST_INTEGRITY_ALERT`とRandom Group IDのLogへ接続した。

`test/my-pending-invitation-list-reader.integration.spec.ts`は実PostgreSQLで、miss時の復号0、他Actor宛てだけのGroupの非開示、Use Caseを通した6項目と期限切れの除外、索引の保存時刻による候補の選択と`moreCandidates`、50件を超えたときの復号件数、Retired鍵版、2接続でのLock後の競合除外（取消・受諾・削除）とcommit後の版、索引の不整合時の除外と通知、各障害の全体失敗と、読取とは別のSessionから見たLock解放を検証する。`my-pending-invitation-list-reader.spec.ts`は件数上限・鍵の失敗で接続を取らないことと、rollback失敗時の接続破棄を検証する。

## #353 受諾の事前認可

[`PostgresRecipientInvitationAcceptance`](recipient-invitation-acceptance.ts)が[招待の公開契約ADR](../../../../../../docs/adr/recipient-invitation-public-contract.md)§5 受諾の事前認可に従い、Applicationの`RecipientInvitationAcceptancePort`を実装する。業務Poolの接続と1 TransactionのBEGIN／COMMIT／ROLLBACK／releaseを所有し、保存は[共通kernel](group-commit-kernel.ts)とState Writerを使う（自分の宛先索引行の削除もState Writerが同じTransactionで行う）。認証Poolは扱わない。#359で、手順2・4〜6とTransactionの所有を、取消と共通の[`PostgresPreauthorizedGroupCommand`](preauthorized-group-command.ts)へ切り出した。このAdapterは手順1と手順3・4の宛先索引の照会文だけを用意する。

1. 宛先索引の鍵Portの`candidateDigests`で現行＋Retiredの全候補digestを得る。候補の検証と、鍵Providerの待機中に接続を取らないことは#310・#352と同じ。鍵の障害で`Unavailable`を返しても、Applicationの結果不明の照合が保存済みの成功を返す。
2. kernelの`prepare`でlocatorの鍵世代を`FOR SHARE`で固定し、同じoperationの保存成功を共通Readerで照合する。同じ内容なら`Replayed`、別内容・別actionなら`OperationMismatch`にする（受諾後に自分の索引行が消えていても再送を返す）。
3. 全候補のOR条件で、そのGroupの自分の`group_invitation_recipient_index`行を照会する。missならGroupをLockも復号もせず`NotRecipient`にする。
4. Groupを`FOR UPDATE`で固定し、同じTransactionで保存成功を再照合して並行した同じoperationの成功へ収束させてから、同じ候補で索引を再照会する。Groupの削除や索引行の消失（並行の取消・受諾・Close等）なら、復号せず`NotRecipient`にする。
5. Groupを復号し、固定した`aggregate_version`／`access_policy_version`と一致することを確かめ、Applicationの`decide`をLock中に同期で呼ぶ。拒否は保存せず`Rejected`、例外は保存せず`Unavailable`にする。
6. 受諾計画が事前認可したGroup・Actor・`operationId`・fingerprintと一致し、結果が受諾であることを確かめ、kernelの`stage`で状態・履歴・索引・operation・locatorを保存してCOMMITする。計画の期待版はLock中のGroupに対するCASが、結果のGroupは保存するGroupとの一致をState Writerが強制する。

同じ`operationId`を別Groupの受諾で並行に使い、locatorの一意制約で後になった場合は、全rollback後に勝者を照合し、同じ内容なら`Replayed`、別内容なら`OperationMismatch`にする。鍵・接続・SQL・Lock・復号・版の不一致・保存の失敗は全rollbackして`Unavailable`にし、入力を含まない通知だけを送る。rollbackに失敗した接続と、COMMIT送信後に失敗した接続はPoolへ戻さず破棄する（後者は結果不明として、Applicationが`findOperation`で照合する）。Lock timeout等のTransaction設定はPoolを作るCompositionが持つ。Security auditとAlertは書かない（#353のDecision Check）。#338で開発Compositionが業務Poolへ接続した。

`test/recipient-invitation-acceptance.integration.spec.ts`は実PostgreSQLで次を検証する。

- 非宛先（別Groupの宛先である場合を含む）: Groupの復号0、GroupのLockを待たないこと、期待版によらない`NOT_FOUND`
- 宛先: Retired鍵版、受諾の保存と自分の索引行だけの削除、別Groupの自分宛て招待IDの組み合わせ（V20）
- 再送: Mismatch、内部Commandとの共通namespace
- 2接続でのLock後の競合: 取消、版の進行、削除、別operationの受諾、同じoperationの並行、別Groupでのlocator競合
- 障害: 鍵・復号・保存・COMMIT前後・ROLLBACKの障害でのrollback、Lockの解放、接続の破棄
- `decide`: 例外の扱い、事前認可外の計画の拒否

## #358 Group概要の読取

[`PostgresGroupOverviewReader`](group-overview-reader.ts)が[Group概要と招待取消のADR](../../../../../../docs/adr/group-overview-and-owner-invitation-cancel-contract.md)§3の判定順2〜4に従い、Applicationの`GroupOverviewReadPort`を実装する。業務Poolの接続とTransactionの所有、認証Poolを扱わないことは#310の一覧と同じである。

1. 型を迂回した入力を拒否し、コード入力の`loadForInvitation`と同じGroup単位の用途鍵（`actorAccessIndexDigestInput`、現行版のdigestだけ）で閲覧者のdigestを求める。空digest・不正な鍵版は照会せずに失敗する（missと誤って扱わない）。鍵Providerの待機中は接続を取らない。
2. `group_actor_access_index`をそのGroupと閲覧者のdigestで照会する。missならGroup行をLockも復号もせず、commitして`NotIndexed`を返す。
3. hitならGroupの保存行を`FOR SHARE`で固定し、`aggregate_version`／`access_policy_version`が保存の形かを確かめる。Lock待ちの間にGroup行が消えていれば（索引行もcascadeで消える）、復号せず`NotIndexed`にする。
4. 同じ条件で索引を再照合する。消えていれば退出・Archive等との正常な競合として、復号せず、Alertもせずに`NotIndexed`にする。
5. 既存の[共通Reader](group-read-repository.ts)で復号し、固定した版・Policy版と一致することを確かめ、commitしてからGroupと固定版を返す。operation locatorは読まない。

Transactionの所有（失敗時のrollbackと、rollbackにも失敗した接続の破棄）は、[`context-index-candidate-read.ts`](context-index-candidate-read.ts)の`runIndexReadTransaction`を使う。手順2〜5の読取（commitを除く）は、#383で支出のための在籍確認と共通の[`access-indexed-group-read.ts`](access-indexed-group-read.ts)へ切り出した。手順1の照会値の準備（digestと鍵版の検証）と手順2・4の照会は、#359で取消と共通の[`group-actor-access-index.ts`](group-actor-access-index.ts)へ切り出した。access索引はGroup単位の用途鍵でGroupIdを入力に含むので、Context単位の射影索引の共通Helper（`readLockedIndexedGroups`）は使わない。対象者の再認可、Clock、要約はApplicationが行う。索引行が残るのに否となったGroupは、[通知Adapter](../group-overview-integrity-alert.ts)が固定の種別`GroupOverviewDeniedIndexHit`と`groupId`だけをCompositionの通知先へ渡す（一覧の`MyGroupListDeniedIndexHit`と区別する）。鍵Port・接続・SQL・Lock・復号・版の不一致は`Unavailable`にしてrollbackする。Lock timeout等のTransaction設定は業務Poolを作るCompositionが持つ（開発Compositionへは#361で接続した）。Security auditは書かない（ADR 6A）。

`test/group-overview-reader.integration.spec.ts`は実PostgreSQLで、索引miss（不在、非在籍、自分宛てのPendingだけ、退出済み、ArchivedのownerAtArchiveでない元参加者、別Groupの在籍者）での復号0と区別しない`NOT_FOUND`、missでは他接続のLockを待たないこと、Use Caseを通した7項目・保存済みの版・期限前のPendingだけの招待一覧（Closing・Archived・非Ownerはなし）・Active参加者の一覧（退出後の再参加、Archivedを含む。#387）、2接続でのLock後の競合（退出・削除で復号0、Lock待ち後のcommit後の版と一覧、読取が先に固定したときの旧版と書込の待機）、索引の不整合時の通知、読取の前後で保存行と索引が変わらないこと、各障害の全体失敗と、読取とは別のSessionから見たLock解放を検証する。`group-overview-reader.spec.ts`は鍵の失敗・不正なdigestで接続を取らないこと、照会の順序、rollback失敗時の接続破棄を検証する。

## #359 Ownerによる招待取消の事前認可

[`PostgresOwnerInvitationCancellation`](owner-invitation-cancellation.ts)が[Group概要と招待取消のADR](../../../../../../docs/adr/group-overview-and-owner-invitation-cancel-contract.md)§4の判定順1〜5と契約OCに従い、Applicationの`OwnerInvitationCancellationPort`を実装する。業務Poolの接続と1 Transactionを所有し、認証Poolは扱わない。

- 事前認可の索引は#358の概要と同じ`group_actor_access_index`で、照会値の準備と照会は共通の[`group-actor-access-index.ts`](group-actor-access-index.ts)を使う（Group単位の用途鍵の現行版digestだけ。空digest・不正な鍵版は照会せずに失敗し、鍵Providerの待機中は接続を取らない）。索引はActive Participantと、ArchivedのGroupのownerAtArchiveを持つ。
- Transactionは#353の受諾と共通の[`PostgresPreauthorizedGroupCommand`](preauthorized-group-command.ts)が持つ。順に、kernelの`prepare`（locatorの鍵世代を`FOR SHARE`）と成功再送の照合（hitすれば索引もGroupも見ずに`Replayed`／`OperationMismatch`）、access索引の照会（missならGroupをLockも復号もせず`NotIndexed`）、Groupの`FOR UPDATE`、成功再送の再照合、索引の再照合（Group行・索引行が消えていれば復号せず`NotIndexed`）、復号と固定した`aggregate_version`／`access_policy_version`の確認、Lock中に同期の`decide`、計画の検証（事前認可したGroup・Actor・`operationId`・fingerprintと一致し、結果が`InvitationCancelled`）、kernelの`stage`による保存（宛先索引の置き換えはState Writerが同じTransactionで行う）とCOMMITである。
- 取消の成功後も操作者の索引行は残るので、Lock後の成功再送の再照合がないと、並行した同じoperationの取消が`CONFLICT`になる。このため共通部品は、索引の再照合より先に常に成功再送を再照合する（受諾の結果は変わらない）。
- locatorの一意制約で後になった同じ`operationId`の並行使用、鍵・接続・SQL・Lock・復号・版の不一致・保存の失敗、rollback失敗とCOMMIT送信後の障害の扱いは#353と同じである。Lock timeout等のTransaction設定は業務Poolを作るCompositionが持つ（開発Compositionへは#361で接続した）。Security auditとGMの招待Auditは書かない（ADR 6A）。

`test/owner-invitation-cancellation.integration.spec.ts`は実PostgreSQLで次を検証する。`owner-invitation-cancellation.spec.ts`は鍵の失敗・不正なdigestで接続を取らないことを検証する。

- 索引miss（別Groupの在籍者、自分宛てのPendingだけの非在籍者、退出済み、不在）: Groupの復号0、期待版によらない`NOT_FOUND`、GroupのLockを待たないこと
- 判定順: Ownerの版の不一致は`CONFLICT`、非Ownerの在籍者は版の一致で`NOT_FOUND`・不一致で`CONFLICT`、期限ちょうど・取消済み・受諾済み・別Groupの招待ID・Closingは`NOT_FOUND`
- 保存: 1 Transactionでの招待・版・`accessPolicyVersion`・operation結果と宛先索引の対象行だけの削除、Owner譲渡後の現在Ownerによる取消
- 再送: Owner譲渡と退出の後の再送、内部Commandで保存した取消の再送、Mismatch
- 2接続でのLock後の競合: 受諾との並行（どちらが先でも片方だけ成立）、別operationの取消、同じoperationの取消の収束、版の進行、索引行の消失、削除、別Groupでのlocator競合
- 障害: 鍵・復号・Clock・保存・COMMIT前後・ROLLBACKの障害でのrollback、Lockの解放、接続の破棄
- `decide`: 例外の扱い、事前認可外の計画の拒否
- 招待コードから作った招待を取り消しても、コードは`consumed`のままで再入力でも招待できないこと（OC-INV-2）

## 認証Scopeへの参加

[createEnlistedGroupRepository](enlisted-group-repository.ts)は、Compositionから`registerGroupParticipant`関数と必要なWriter/暗号/鍵Portだけを受ける。owner registry、Pool、接続取得、BEGIN/COMMIT/ROLLBACK/releaseを保持・公開しない。登録で返るquery/run/beginPlan/attestを非公開にし、Applicationへは[#241のPort](../../application/recipient-invitation-repository.ts)と保守診断だけを返す。

prepareは同registryのqueryでlocator→proof key-stateをFOR SHAREし、世代をScope identityへ固定する。Actor/Session/codeより前に実行し、Group Lock後にkey-stateへ戻らない。rotationは同じ行の排他Lockを必要とする。current proofが未設定/利用不能でも保持済み成功の読取は可能で、新規時だけcurrentを要求する。

`findOperation`は保存成功のActor/op/Group/版/形式を照合し、結果行をFOR SHAREして削除と直列化する。コード行/宛先Actor/現在Owner/Group現在版/current proof鍵を再送条件にしない。proof照合はApplicationが保存世代の独立Portで行う。

`loadForInvitation`は在籍索引→Group FOR UPDATE→索引再照合→復号の順とし、非在籍はdecrypt0で存在非開示のnullを返す。Groupを複数扱う場合もID昇順を要求する。認可済みRootは呼出し側へ返すGroupと参照を共有しない非公開payloadとして固定し、stage時に独立復元する。返却GroupのOwner/Policy/内部状態を書き換えても認可根拠を変更できない。stageは認可loadしたActor/版と、単一Created履歴/期待Root/Policy/結果/最小本文を照合する。既存の純粋Group遷移と一致したRootだけを共通kernelへ渡す前にregistryの`beginPlan`で新規handle/計画/本文を一回受付し、実GM Audit成功後だけ同handle/codeId/宛先/operation/本文をattestする。

偽Scope、他Scopeの本文、異binding、失敗計画、CAS/Unique/SQL/暗号/Audit障害から新規証跡を返さない。各GM操作は登録GM専用の`run`で開始時から受領/完了/失敗を追跡する。入力Copyは同期開始し、SQLや`beginPlan`前のProvider待機も未完了として登録する。GM操作を重ねて受け付けず、先行stageの証跡や消費があっても未await/未完了/失敗からcommitできない。検証失敗の記録は不可逆で、例外を握り潰しても解除できない。未await/握り潰しSQL/受付終了/consumeと本文の一致は実registryにも検証させ、ownerが全rollbackする。seal後の遅延Provider完了は新規SQLを実行できず、rollbackのdrainは既に開始したSQLだけを待ち、未応答Providerを待たない。保存済みoperationを新規消費証跡へ変換したり、新規業務を自動再実行したりしない。

## Auditと保持

[独立Audit Protector](../group-invitation-audit.ts)はGM/Group単位の独立256-bit鍵を注入し、Actor/Group/Invitation/request-fingerprintをcanonical TLVと異なるpurposeでHMACする。Group DEK、locator、code proof、認証Audit鍵を流用しない。request semanticはActor/Group/Resource/action/Policy版/operation/proofに束縛し、入力をawait前にCopyする。[Audit Writer](group-invitation-audit-writer.ts)は同queryへ最小仮名だけを保存する。

Auditの平文はserver request UUID/UTC/action/decision/reason/Policy版/用途別仮名/要求指紋/鍵世代だけ。直接Actor/Group/Invitation/codeId、原コード、proof、Profile、SQL例外を保存しない。Group削除cascadeを持たず90日保持し、Audit鍵はその保持と関連Backup35日まで保持する。今回のWriterは招待作成の成功Auditを対象とし、汎用Snapshot Auditや拒否記録/公開運用の完成を意味しない。

proof世代/値とcodeId/宛先bindingは保護operation内だけに置き、平文Actor/proof参照索引を増やさない。`countProofReferences`は保持中の保護結果を検証してlive参照件数を返し、破損/鍵喪失をskipしない。0件は破棄許可ではなく、具体Providerの関連Backup35日window closureも必須。Adapterに鍵破棄能力を追加せず、コード行清掃/Actor削除へproof/Audit鍵を巻き込まない。

## 検証と残る境界

Unitは旧byte互換、新形式/未知field/版/用途/結果binding、Audit独立参照vectorと非同期Copy、偽Scope/能力非公開を確認する。実PGは実GM/既存AEAD/実registryを使い、保存/故障全rollback、非在籍decrypt0、現在Owner喪失・code行なし・旧proof再送、共通namespace/Unique/CAS、2接続のkey-state/Group Lock、結果不明後の明示照会、参照検査/削除を検証する。

実PGでの認証ownerとコード消費Writerは合成であり、実Session本人性・実コード消費・両Context Auditの業務atomicityを保証しない。この#242 Suiteの境界と別に、[#243の内部Composition](../../../recipient-invitation-runtime.ts)と実Session/コード消費の統合Suiteを追加した。清掃/Restoreは#244/#245、公開契約は#246以降。具体鍵Provider、90日清掃、Backup/Restore、Ledger/Witness、退会、Ingress/監視と既存Production Gateは別途必要であり、通常mainへwireしない。開発（Dev）は#338で使い捨て開発Compositionだけへ接続した（清掃・Restoreは接続しない。[招待の開発Composition ADR](../../../../../../docs/adr/development-composition-recipient-invitation.md)）。


## #383・#426 支出のための在籍確認

[`expense-membership-confirmation.ts`](expense-membership-confirmation.ts)が[支出登録の整合性と保護保存のADR](../../../../../../docs/adr/expense-registration-consistency-and-protection.md)§1と、精算前の訂正・取消（[Epic #424の承認](https://github.com/takeshi-arihori/kakei_app/issues/424#issuecomment-8174902351)）のGroup Management側を実装する。登録用の`PostgresExpenseRegistrationMembership`、一覧の参照用の`PostgresExpenseViewingMembership`、訂正・取消用の`PostgresExpenseChangeMembership`、支出1件の詳細用の`PostgresExpenseDetailViewingMembership`は、結果だけが違う。Expense Recordingの型はImportせず、登録用は`ExpenseRegistrationMembershipPort`、一覧の参照用は`ExpenseViewingMembershipPort`と同じ形を持つ。変更用と詳細用のPortは#427・#431が宣言する。PortとAdapterをつなぐのはCompositionだけとする。接続するのは使い捨て開発Compositionだけである（登録用と一覧用は#389、変更用と詳細用は#433）。

1. `prepare`: 接続を取る前に、Group概要と同じGroup単位の用途鍵で操作者のdigestを求める。queryは受け取らない。鍵の失敗、空digest、不正な鍵版は例外にし、missと扱わない。
2. `confirm`: 呼出し側が開いたTransactionの`GroupSqlQuery`だけを借り、[`access-indexed-group-read.ts`](access-indexed-group-read.ts)で索引照会 → Group行の`FOR SHARE` → 索引の再照合 → 復号と版の照合を行う。索引のmissとLock後の消滅は、復号せず`NotAvailable`にする。
3. 固定した版のGroupで、Applicationの`judgeExpenseRegistration`／`judgeExpenseViewing`／`judgeExpenseChange`／`judgeExpenseDetailViewing`が判断する。

1と2、不整合の通知、例外への置き換えは、#454で精算用と共通の[`membership-confirmation.ts`](membership-confirmation.ts)へ切り出した。

呼出し側が守る条件:

- 分離levelはREAD COMMITTEDとする。Lock待ちの間に確定した変更を、索引の再照合で読むためである。
- `confirm`は1つのTransactionで1回だけ呼ぶ。GMの表への`SELECT`だけを行い、`BEGIN`・`COMMIT`・`ROLLBACK`・接続の解放をしない。Group行の共有Lockは、呼出し側のTransactionが終わるまで残る。
- 支出の行をLockするなら、`confirm`の後にする。Lock順は常に「Group行 → 支出の行」とする。
- 例外（`ExpenseMembershipUnavailable`）ならTransaction全体をrollbackする。例外は入力・識別子・元の例外を持たない。Lock timeout等の設定は、Poolを作るCompositionが持つ。

用途鍵のProviderは、不在のGroupにも同じようにdigestを返すこと。失敗させると`prepare`が障害になり、Groupの有無が利用者に分かる。

索引行が残るのに操作者が閲覧の対象者でなければ、固定の種別`ExpenseMembershipDeniedIndexHit`と`groupId`だけを通知し、`NotAvailable`を返す。Closing中のActive参加者は索引に載るのが正しいので、登録と変更を断っても通知しない。通知はTransactionとLockの中で待つので、通知先は短時間で終えること。通知先の失敗は障害にする。通知先の接続は#389のCompositionが行う。

`test/membership-confirmation.integration.spec.ts`は実PostgreSQLで、状態ごとの各用途の結果と復号の有無、missがLockを待たないこと、2接続での競合（先に確定した退出・削除・Closing開始・参加者の増加・Owner移譲の反映、確認の後の退出・Closing開始・Owner移譲が呼出し側のcommitまで待つこと、確認どうしが並行すること）、SELECTだけを発行しTransactionとLockを呼出し側に残すこと、索引の不整合の通知、各障害を検証する。支出の保存と合わせた原子性は、登録を#385、変更を#430で検証した。`membership-confirmation.spec.ts`は準備の失敗、照会の順序、段階ごとの障害と例外の内容を検証する。どちらも、次の節の精算の2用途を同じ条件で含む。

## #454 精算のための在籍確認

[`settlement-membership-confirmation.ts`](settlement-membership-confirmation.ts)が、精算の操作用の`PostgresSettlementOperationMembership`と、参照用の`PostgresSettlementViewingMembership`を提供する（[Epic #451の具体化](https://github.com/takeshi-arihori/kakei_app/issues/451#issuecomment-8297481608)）。準備、順序、呼出し側が守る条件は支出用と同じで、共通の[`membership-confirmation.ts`](membership-confirmation.ts)が行う。支出用と違うのは次だけである。

- 判断はApplicationの`judgeSettlementOperation`／`judgeSettlementViewing`が行う。
- 例外は`SettlementMembershipUnavailable`、索引の不整合の通知は`SettlementMembershipDeniedIndexHit`とする。索引と鍵は支出用と共有する。
- Lock順は「Group行 → 精算の行 → 支出の行」とする。参照では、精算への関与の判定を終えるまでTransactionを保つ。

Settlementの型はImportしない。Portは#458が宣言し、つなぐのはCompositionだけとする（#465）。現在はどこにも接続していない。精算・支出の行のLockと合わせた原子性は#461・#462で検証する。


## 新規計画受付の契約Trace（#242）

Knowledge State: Confirmed。根拠はAccepted R4/IC-FAIL-2と#242 Done Criteriaの同Scope/一回証跡/部分確定禁止。技術的受付を新しいDomain Invariantと混同しない。

| ID / 分類・責務 | 条件と状態保証 | 検証 |
| --- | --- | --- |
| GM-PRE-1 / Identity・Trust Boundary | open/準備済みの新規Scope、同一handle/code/宛先、同Scope本文、未受付のoperationをbeginPlanで束縛する | caller-only誤用、偽binding/他Scope本文、受付前DML拒否 |
| GM-PRE-2 / Application・Persistence | 認可loadのActor/版と、純粋Group遷移/最小結果/履歴が一致する | 偽Root、返却GroupのOwner/Policy/内部状態変更、CAS、在籍索引/decrypt0 |
| GM-POST-1 / Persistence | 同queryのGroup/履歴/operation/locator/GM Auditが成功後だけattestする。stageはcommit結果ではない | 各write/Audit故障、Audit guard除去Mutation |
| GM-POST-2 / Coordination | attestは受付時のoperation/本文handleと一致する。GM業務DMLは受付済み計画だけ | operation/value差替え、未受付DML、二度目の受付 |
| GM-INV-1 / Domain | 既存GroupのActive Owner/在籍人数等の業務不変条件を維持し、7日Pending/枠予約なしを変更しない | 既存Domain回帰、実Group遷移再照合 |
| GM-FAIL-1 / Infrastructure | 受付前の検証失敗を含むGM操作失敗/不正受付/再受付はScopeを失敗済みにする。例外を握り潰してもcommit不可 | caller-only+非SQL障害、二度目stageのRoot/operation/本文検証失敗からの先行証跡消費拒否 |
| GM-FAIL-2 / Infrastructure | 新規ScopeのSQL/非SQL障害、SQL前の未await/未完了GM操作は未完成計画を確定せず全rollbackする | fault injection、Provider待機中の未await load/replay、遅延完了のSQL拒否、握り潰し、非SQL障害 |
| GM-FAIL-3 / Concurrency | Unique/CAS敗者は全rollback後の照会、COMMIT不明は同operation明示照会。業務自動再実行なし | 2接続/応答喪失/保存世代再送 |

この受付は認証ownerの管理用queryを制限せず、SQL TransactionのBEGIN/COMMIT/ROLLBACK能力をGMへ渡さない。共有認証はGMの業務意味を持たず、実GM Adapterだけが成功計画とAuditを証明する。


## #243での接続

内部Compositionが本Adapterの登録関数と、実認証lease/消費Writerを一つのregistryへ束縛する。`recipient-invitation-atomicity.integration.spec.ts`は#242の合成owner/Writerを使わず、実Session/Record MAC/一回消費/両Auditと実Group Command競合を検証する。Adapterへ認証SQL・接続・commit所有権は追加しない。GroupのOwner/版/人数/本人受諾/7日Pending/枠予約なし、保存proof世代replay、GM Auditの90日保持は維持する。
