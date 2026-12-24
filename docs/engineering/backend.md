# Backend開発ルール

この文書は`apps/api`の静的な実装ルールを定める。Repository全体の入口はルート`AGENTS.md`、DDDの判断基準は[domain-design.md](domain-design.md)、テスト方針は[testing.md](testing.md)を正本とする。

## レイヤと依存方向

実装パターンに応じて必要なレイヤ数を決める。

- Transaction Script / Active Record: 3層を許容する。`Presentation -> Application / Business Logic -> Infrastructure / Data Access`を基本とする。
- Domain Model / Event History Domain Model: 4層を必須とする。`Presentation -> Application -> Domain <- Infrastructure`の依存方向を守る。
- 実装パターンは既存Directory構成から逆算せず、業務Rule、Invariant、Lifecycle、履歴要件から判断する。
- 未利用Layerの空Directoryを先行作成しない。Context固有のPresentation／Infrastructureも、Accepted済みTaskで利用を開始するときに追加する。

4層を採用するContextでは次の責務を守る。

- `src/<context>/domain`: Aggregate、Entity、Value Object、Domain Service、Domain Event、不変条件を持つ。
- `src/<context>/application`: Use Caseの順序、認可、Transaction境界、Port呼出しを調整する。
- `src/<context>/presentation`: 共通GraphQLの`AuthenticatedOperation`を使った本人性の受渡し、Input／Output変換、Command／Query呼出しだけを行う。Session・CSRFを自前で検査しない。
- `src/<context>/infrastructure`: Prisma、PostgreSQL、Firestore、KMS、Email、OAuthなどのAdapterを実装する。
- `src/shared/domain`: 複数Contextで意味と変更理由が一致するDomain型だけを置く。
- `src/shared/application`: API内で共有する技術契約の型・Portを置く。用途別Digestの契約を含み、業務Modelや具体暗号実装を置かない。他の共有Applicationだけを参照し、外部ModuleやContext内部へ依存しない。
- `src/shared/application/authentication`: [認証ADR](../adr/google-login-actor-session.md)と[内部Lifecycle契約](../security/google-authentication-lifecycle.md)に従うログイン試行・Actor対応・Sessionの技術Use CaseとPortを置く。Google本人確認は既存Verifier Portへ委譲し、Cookie／Transport、DB／暗号・Audit Adapter、Group Participant／Role／認可を混在させない。Clock／Entropy／原子的StoreをPortとして受け、Test-only StoreをProductionへ配置しない。新業務Contextや独立Packageを追加しない。
- `src/shared/infrastructure/protected-record`: APIの保存Adapterが使うCanonical AADとNode.js標準暗号のWrapperを置く。共有Infrastructure／共有Applicationへ依存でき、外部依存は採用済みの`node:crypto`だけを許可する。Context内部、Domain、Presentationへ依存しない。
- `src/shared/infrastructure/authentication/google-id-token-verifier.ts`: Google公式SDKによるIDトークン検証Adapterを置く。この正確なPathからの`google-auth-library`本体参照だけを追加許可し、他Module／Layer・SDK内部subpathを拒否する。新業務Contextや独立Packageは追加しない。入力／結果Portは共有Applicationに置き、SDK、Session、Actor登録、Group認可を混在させない。[技術契約](../security/google-id-token-verification.md)の検証・Error・通信境界を守る。protected-recordの外部依存許可を広げない。
- `src/shared/infrastructure/authentication`の認証暗号部品は[A2](../security/authentication-protected-storage.md)と[暗号README](../../apps/api/src/shared/infrastructure/authentication/README.md)に従い、認証専用Row Binding／strict Payload／AES-256-GCM／用途別HMACを所有する。暗号Moduleは採用済み`node:crypto`を使い、Port・保存型は共有Applicationに置く。鍵／Nonceは認証専用Provider Portから取得し、Actor登録・認可・Transaction・Audit insert・現在時刻判断・具体Cloud Providerを混在させない。Group用Codecを偽Group IDで流用せず、Test-only ProviderをProductionから参照しない。
- 認証の清掃／削除／Restoreは[保守契約](../security/authentication-maintenance.md)に従い、共有Applicationへ純粋Retention Policy／再試行Coordinator／opaque証跡Portを置く。専用Ledger HMAC／chain検証は認証Infrastructure、Lock／CAS／隔離移行はpostgresへ置く。通常Storeの許可状態を広げず、具体Provider・Scheduler・HTTP・退会認可を混在させない。
- Context Applicationは共有Applicationを、Context Infrastructureは共有Application／共有Infrastructureを参照できる。Domain・Presentationから共有技術基盤への参照、Applicationから共有Infrastructureへの参照を許可しない。複数Contextでの利用だけを理由に独立Packageを追加しない。
- `src/shared/infrastructure/authentication/postgres/`は[Store README](../../apps/api/src/shared/infrastructure/authentication/postgres/README.md)に従い、同一接続の認証保存・Audit・Scope leaseを所有する。このPath以下だけが共有Infrastructureから`pg`本体を参照でき、Application・認証暗号・他の共有Module・pg内部subpathへ許可を広げない。Callbackは共有ApplicationのScopeで本文handleを確定し、参加Repositoryへquery限定能力だけを渡す。Transaction所有・受付終了・commit／rollback・接続解放は参加能力に含めない。具体Provider・HTTP・業務Repository wiringを混在させない。
- `src/presentation/graphql`: GraphQL Schemaの読込、生成型、Context ResolverのComposition、全Context共通の本人性境界（Request前提・Session Cookie選択・Origin・CSRF・認証lease付き`AuthenticatedOperation`と招待Rateの予約呼出し・専用leaseへcredential handleを渡す`SessionBoundOperation`・公開Error 9種とmask・no-store）などTransport全体の共通処理を置く。例外として、Contextに属さない共有認証が所有する招待コード3操作（`myRecipientCode`・`issueRecipientCode`・`revokeRecipientCode`）のResolverもここに置く（[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §1・§13、#335）。認証Applicationは`shared/application/authentication`の型・Portと、credential handleを作る`SessionCredential`だけを参照し、handleの中身を開かない。Context固有のResolver、Input／Output変換、業務Errorから公開Errorへの写像は`src/<context>/presentation/graphql`へ置き、業務の認可はContext Applicationが行う（[業務GraphQLの認証境界ADR](../adr/business-graphql-authentication-boundary.md)）。
- DomainからHono、GraphQL、Prisma、Cloud SDKをImportしない。
- ApplicationはPortへ依存し、Infrastructureが内向きにPortを実装する。
- Resolverへ業務Rule、Repository呼出しの組立、個別の例外変換を散在させない。
- Group Management固有のPresentationを共通`src/presentation/graphql`へ置かない。
- Expense Recording／SettlementのDomainは実装済みである。未実装のApplication／Presentation／Infrastructureは、Accepted済みの個別Taskで必要になったときに追加する。
- `architecture-dependencies.spec.ts`でLayer逆転、Context横断、解決不能、ProductionからTestへの依存を検出する。

## Context別4層と共通入口の実装状況

確認基準はdevelop [`bc7ab5b9c4a3b794e255f8ce05dcd5f42135de1c`](https://github.com/takeshi-arihori/kakei_app/commit/bc7ab5b9c4a3b794e255f8ce05dcd5f42135de1c)を基点とする[#218](https://github.com/takeshi-arihori/kakei_app/issues/218)の認証HTTP・共有Rate・専用開発Composition追加後の差分（2026-10-23確認、以下の全表に適用）。2026-10-19の配置整理時はdevelop `c12ea1ef031e51de3ff2cec8793579212eb2ce6e`を確認したが、#218の追加を含む現在の実装状況とは区別する。Pathは特記しない限り`apps/api/`からの相対Pathである。これは配置と内部実装の確認であり、各機能の完了判定ではない。

4層は責務と依存方向を表す。4つのDirectoryが揃っていることや、Domain／Adapterが存在することを公開Use Caseの完成条件にしない。次の「実装済み」は記載した内部部品の存在を指す。「未実装」のPathは設計上の予定であり、現時点では存在しない。利用開始前に空Directoryを作らない。

### 業務Contextの4層

| Context | Layer | 実在Path・主要Code、または予定Path | 実装状況と責務 |
| --- | --- | --- | --- |
| Group Management | Domain | [`src/group-management/domain/`](../../apps/api/src/group-management/domain)、[`group.ts`](../../apps/api/src/group-management/domain/group.ts)、[`group-value-objects.ts`](../../apps/api/src/group-management/domain/group-value-objects.ts) | 実装済み。Group RootとParticipant／Invitation、Owner・参加・終了等の不変条件と値を所有する。 |
| Group Management | Application | [`src/group-management/application/`](../../apps/api/src/group-management/application)、[`group-command-service.ts`](../../apps/api/src/group-management/application/group-command-service.ts)、[`group-repository.ts`](../../apps/api/src/group-management/application/group-repository.ts)、[`group-close-coordinator.ts`](../../apps/api/src/group-management/application/group-close-coordinator.ts)、[`use-cases/`](../../apps/api/src/group-management/application/use-cases) | 実装済み。内部Command、認可Policy・再送・終了調整・保持期限削除とPortを所有する。#241の[`RegisteredRecipientInvitationService`](../../apps/api/src/group-management/application/use-cases/registered-recipient-invitation-service.ts)と[参加Port契約](../../apps/api/src/group-management/application/README.md)はfakeで内部調整を検証済み。#308の[`use-cases/list-my-groups.ts`](../../apps/api/src/group-management/application/use-cases/list-my-groups.ts)と[読取Port](../../apps/api/src/group-management/application/my-group-list-read-port.ts)は[Group一覧ADR](../adr/group-create-and-my-group-list-contract.md)の再認可・写像・並び・上限をfakeで検証済みで、#310で`hasMore`を索引のhit数から決めるようにした。#352の[`use-cases/list-my-pending-invitations.ts`](../../apps/api/src/group-management/application/use-cases/list-my-pending-invitations.ts)と[読取Port](../../apps/api/src/group-management/application/my-pending-invitation-list-read-port.ts)は[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md)§5・§6の本人Pending一覧（再認可・期限・並び・上限・`hasMore`）をfakeで検証済みで、Security auditは書かない。#353の[`use-cases/accept-recipient-invitation.ts`](../../apps/api/src/group-management/application/use-cases/accept-recipient-invitation.ts)と[受諾Port](../../apps/api/src/group-management/application/recipient-invitation-acceptance-port.ts)は同ADR§3・§5の公開経路の受諾（宛先索引の事前認可の順序、版の照合順、Errorの写像、内部Commandと共通の再送）をfakeで検証済みで、内部Commandの`acceptInvitation`は公開経路へ接続しない。#358の[`use-cases/get-group-overview.ts`](../../apps/api/src/group-management/application/use-cases/get-group-overview.ts)と[読取Port](../../apps/api/src/group-management/application/group-overview-read-port.ts)は[Group概要と招待取消のADR](../adr/group-overview-and-owner-invitation-cancel-contract.md)§1〜§3のGroup概要（`myGroups`と共有する[`group-viewer-summary.ts`](../../apps/api/src/group-management/application/use-cases/group-viewer-summary.ts)の7項目、固定版、Active・現在OwnerのときだけのPending招待一覧、`NotIndexed`と再認可の否を区別しない`NOT_FOUND`）をfakeで検証済みで、Security auditは書かない。#359の[`use-cases/cancel-owner-invitation.ts`](../../apps/api/src/group-management/application/use-cases/cancel-owner-invitation.ts)と[取消Port](../../apps/api/src/group-management/application/owner-invitation-cancellation-port.ts)は同ADR§4・契約OCのOwnerによる招待取消（access索引の事前認可の順序、版→Clock→Domainの判定順、5種のDomainの拒否の`NOT_FOUND`への写像、`groupId`・`invitationId`だけの結果、内部Commandと共通の再送）をfakeで検証済みで、内部Commandの`cancelInvitation`は公開経路へ接続しない。Security audit・GMの招待Audit・Rateは持たない。概要と取消は#360でGraphQLへ公開した（注入は#361で開発Compositionだけ）。#312の[`use-case-inputs.ts`](../../apps/api/src/group-management/application/use-case-inputs.ts)は、Domainを参照できないPresentationのためにprimitiveから`createGroup`のCommandと一覧のQueryを組み立てる。#337で同じModuleにコード入力（コードの形式は共有認証の`RecipientCodeSecret`で検査）・本人Pending一覧・受諾の組立を足し、`RegisteredRecipientInvitationService`にコード入力の確定本文を厳格に読む`readRecipientInvitationCreated`を、自分のGroup一覧の要約に読取Portが固定した`version`を足した。#360で`use-case-inputs.ts`に概要のQueryと取消のCommandの組立を足した。[#242の実GM保存参加](../../apps/api/src/group-management/infrastructure/postgres/README.md)を実装し、[#243の内部Composition](../../apps/api/src/recipient-invitation-runtime.ts)で実Session/実消費/両Auditまで統合検証する。`createGroup`と一覧、#337のコード入力・本人Pending一覧・受諾はGraphQL Presentation（下行）から呼べる。#314で開発Compositionだけが実Adapterと使い捨てGroup鍵へ接続して注入し、#338で同じ開発Compositionがコード入力・本人Pending一覧・受諾も注入した。通常mainへは注入しない。 |
| Group Management | Infrastructure | [`src/group-management/infrastructure/postgres/`](../../apps/api/src/group-management/infrastructure/postgres)、[`group-repository.ts`](../../apps/api/src/group-management/infrastructure/postgres/group-repository.ts)、[`group-management-retention-adapter.ts`](../../apps/api/src/group-management/infrastructure/postgres/group-management-retention-adapter.ts) | 実装済み。ApplicationのPortをPostgreSQL保存・読取・原子的更新・削除へ適合する。[#242の参加Adapter/共通kernel](../../apps/api/src/group-management/infrastructure/postgres/README.md)は認証Scopeのquery限定能力で新旧operation・GM Auditをstageし、standaloneも同じ保存kernelを使う。認証owner/コードWriterを合成したGM境界を実PG検証済みで、#243の実Session/実消費統合Suiteを別に追加した。#309で[Actor単位のGroup索引](../adr/group-actor-membership-index.md)（Migration 0012）をState Writerの全保存経路へ加えた。#334で[招待の宛先索引](../adr/recipient-invitation-public-contract.md)（Migration 0013）を同じWriterの全保存経路へ加えた（#338で開発Compositionへ接続した）。#310で[`my-group-list-reader.ts`](../../apps/api/src/group-management/infrastructure/postgres/my-group-list-reader.ts)が索引から一覧の候補を読み、Lock後の索引再確認・固定版の復号を実PG検証済み。#337でLock後に照合した版も一緒に返す（`myGroups.version`）。#352で[`my-pending-invitation-list-reader.ts`](../../apps/api/src/group-management/infrastructure/postgres/my-pending-invitation-list-reader.ts)が宛先索引から本人Pending一覧の候補を読み、#310と共通の[`context-index-candidate-read.ts`](../../apps/api/src/group-management/infrastructure/postgres/context-index-candidate-read.ts)でLock後の索引再確認・固定版の復号を実PG検証済み。#353で[`recipient-invitation-acceptance.ts`](../../apps/api/src/group-management/infrastructure/postgres/recipient-invitation-acceptance.ts)が宛先索引で受諾を事前認可し、Lock後の索引再照会・固定版の復号・共通kernelでの保存と競合・障害を実PG検証済み。#358で[`group-overview-reader.ts`](../../apps/api/src/group-management/infrastructure/postgres/group-overview-reader.ts)がGroup単位の`group_actor_access_index`でGroup概要を事前認可し、索引missの復号0、Lock後の索引再照合、固定版の復号、競合・障害を実PG検証済み（開発Compositionへは#361で接続）。#359で[`owner-invitation-cancellation.ts`](../../apps/api/src/group-management/infrastructure/postgres/owner-invitation-cancellation.ts)が同じ`group_actor_access_index`で取消を事前認可する。#353の受諾と共通にした[`preauthorized-group-command.ts`](../../apps/api/src/group-management/infrastructure/postgres/preauthorized-group-command.ts)（成功再送、`FOR UPDATE`、Lock後の成功再送と索引の再照合、固定版の復号、共通kernelでの保存）と、#358の概要と共通にした[`group-actor-access-index.ts`](../../apps/api/src/group-management/infrastructure/postgres/group-actor-access-index.ts)の照会を使い、索引missの復号0、受諾との並行、同じoperationの並行の収束、競合・障害、消費済みコードを戻さないことを実PG検証済み（開発Compositionへは#361で接続）。#314で開発Composition（`dev/`）だけが業務Poolと使い捨てGroup鍵へ配線し、実PGで作成・一覧を検証済み。#338で同じ開発Compositionが本人Pending一覧の読取・受諾と、コード入力の保存（宛先索引・招待Audit・再送proofの使い捨て鍵）を配線し、`/graphql`経由の実PGで検証済み。Production公開経路は未接続。 |
| Group Management | Presentation | [`src/group-management/presentation/graphql/`](../../apps/api/src/group-management/presentation/graphql)、[`group-management-resolvers.ts`](../../apps/api/src/group-management/presentation/graphql/group-management-resolvers.ts)、[`group-graphql-mapping.ts`](../../apps/api/src/group-management/presentation/graphql/group-graphql-mapping.ts)、[`group-public-error.ts`](../../apps/api/src/group-management/presentation/graphql/group-public-error.ts) | 実装済み（#312、#337、#360）。`Mutation.createGroup`・`Query.myGroups`（#337で`version`を追加）と、#337の`Mutation.createInvitationFromRecipientCode`・`Query.myPendingInvitations`・`Mutation.acceptInvitation`、#360の`Query.group`・`Mutation.cancelInvitation`のResolver、ID・期待版の形式検査、Input／Output変換、業務Errorから公開Errorへの写像（1 Module）。本人性・CSRF・招待Rateの予約は共通GraphQLの`AuthenticatedOperation`（コード入力は`GraphQLContext`経由の`SessionBoundOperation`と専用lease）に委ねる。Use CaseはCompositionが`createApp`の`groupManagement`へ注入し、未注入なら認証leaseを開かず`SERVICE_UNAVAILABLE`で封鎖する。招待の3 fieldは`groupManagement.recipientInvitations`の1組で受け、未注入ならどのleaseも開かずに封鎖する。概要と取消（予約なし）は`groupManagement.ownerInvitations`の1組で同じように受ける。#314で開発Compositionが作成・一覧を、#338で招待の組を、#361で概要と取消の組を注入する。通常mainは未注入。 |
| Expense Recording | Domain | [`src/expense-recording/domain/`](../../apps/api/src/expense-recording/domain)、[`group-expense.ts`](../../apps/api/src/expense-recording/domain/group-expense.ts)、[`receipt.ts`](../../apps/api/src/expense-recording/domain/receipt.ts)、[`category.ts`](../../apps/api/src/expense-recording/domain/category.ts) | 実装済み。Group Expense／Receipt／Category Root、整数配賦、Bundle・訂正・不変履歴等の内部Rule。Domainへ渡すfactsは実本人性・現在認可・実保存の証拠ではない。 |
| Expense Recording | Application | 予定: `src/expense-recording/application/`（未作成） | 未実装。実Source・Group状態・認可の取得とUse Case調整、共通保存・競合・再送等は後続Task。 |
| Expense Recording | Infrastructure | 予定: `src/expense-recording/infrastructure/`（未作成） | 未実装。採用済み契約に基づく具体保存Adapter等を後続Taskで追加する。 |
| Expense Recording | Presentation | 予定: `src/expense-recording/presentation/graphql/`（未作成） | 未実装。Context固有Resolverと入出力変換の配置先。 |
| Settlement | Domain | [`src/settlement/domain/`](../../apps/api/src/settlement/domain)、[`settlement-case.ts`](../../apps/api/src/settlement/domain/settlement-case.ts)、[`entities/`](../../apps/api/src/settlement/domain/entities)、[`value-objects/`](../../apps/api/src/settlement/domain/value-objects)、[`payment-instruction-derivation.ts`](../../apps/api/src/settlement/domain/payment-instruction-derivation.ts) | 実装済み。Settlement Case Root、不変Snapshot Revision、支払Attempt・取消要求、残高・支払指示導出等の内部Rule。公開Use Caseや実保存は含まない。 |
| Settlement | Application | 予定: `src/settlement/application/`（未作成） | 未実装。Source選択・実認可・予約と精算の原子的更新等を調整するUse Caseは後続Task。 |
| Settlement | Infrastructure | 予定: `src/settlement/infrastructure/`（未作成） | 未実装。具体Portと保存・競合等の契約を確認して追加する。 |
| Settlement | Presentation | 予定: `src/settlement/presentation/graphql/`（未作成） | 未実装。Context固有Resolverと入出力変換の配置先。 |

予定Pathは配置規約を示すもので、個別TaskのReadyや未決契約の採用を意味しない。残る具体Port、実認可、保存・運用等のDecision／実装境界は[設計Gate](../product/design-gates.md)と各Taskで確認する。

### shared・共通GraphQL・Composition入口

`shared`は第4の業務Contextではない。共有Domainの意味と、共有Application／Infrastructureの技術責務を分ける。共通GraphQL入口は`shared/presentation`へ移さない。

| 実在Path・主要Code | 責務と現在の接続状況 |
| --- | --- |
| [`src/shared/domain/money.ts`](../../apps/api/src/shared/domain/money.ts) | 複数Contextで使うJPY金額のValue Object。業務Context固有のRuleを集める場所ではない。 |
| [`src/shared/application/`](../../apps/api/src/shared/application)、[`authentication/google-authentication-service.ts`](../../apps/api/src/shared/application/authentication/google-authentication-service.ts)、[`authentication/authentication-ports.ts`](../../apps/api/src/shared/application/authentication/authentication-ports.ts) | 用途別Digest・Google検証契約、ログイン試行／Actor／Sessionの内部技術Use CaseとPort。HTTP／Cookie・Group Roleとは分離する。#218の認証HTTP Adapterから呼ばれ、専用開発入口だけが実Storeへ接続する。通常mainの本番接続は未有効。 |
| [`src/shared/application/authentication/`](../../apps/api/src/shared/application/authentication)の[`authentication-retention-policy.ts`](../../apps/api/src/shared/application/authentication/authentication-retention-policy.ts)、[`authentication-cleanup-service.ts`](../../apps/api/src/shared/application/authentication/authentication-cleanup-service.ts)、[`authentication-deletion-service.ts`](../../apps/api/src/shared/application/authentication/authentication-deletion-service.ts)、[`authentication-restore-service.ts`](../../apps/api/src/shared/application/authentication/authentication-restore-service.ts) | 認証の期限Policy・清掃・削除再開・Restore Coordinatorと証跡Port。Schedulerや退会受付を実装済みとしない。 |
| [`src/shared/infrastructure/protected-record/`](../../apps/api/src/shared/infrastructure/protected-record)、[`authentication/google-id-token-verifier.ts`](../../apps/api/src/shared/infrastructure/authentication/google-id-token-verifier.ts)、[`authentication/`](../../apps/api/src/shared/infrastructure/authentication) | 保存用暗号Wrapper、Google公式SDK Adapter、認証専用Codec／Digest／Ledger検証。業務Modelや認可、具体Cloud Providerの所有先ではない。 |
| [`src/shared/infrastructure/authentication/postgres/`](../../apps/api/src/shared/infrastructure/authentication/postgres)、[`postgres-authentication-store.ts`](../../apps/api/src/shared/infrastructure/authentication/postgres/postgres-authentication-store.ts)、[`postgres-authentication-cleanup.ts`](../../apps/api/src/shared/infrastructure/authentication/postgres/postgres-authentication-cleanup.ts)、[`postgres-authentication-deletion.ts`](../../apps/api/src/shared/infrastructure/authentication/postgres/postgres-authentication-deletion.ts)、[`postgres-authentication-restore.ts`](../../apps/api/src/shared/infrastructure/authentication/postgres/postgres-authentication-restore.ts) | 認証Store・同Transaction Audit・Scope lease、および保守用のLock／CAS／隔離移行Adapter。#218の専用開発Compositionが認証Storeを接続する。#338で、コード2用途と併存するoption（`recipientCodePurposes: 'coexist'`）を開発Compositionだけが指定し、招待コードの専用leaseと招待Rateも接続する。本番Providerは未接続。[Store README](../../apps/api/src/shared/infrastructure/authentication/postgres/README.md)を参照。 |
| [`src/presentation/graphql/schema.ts`](../../apps/api/src/presentation/graphql/schema.ts)、[`generated/resolvers.ts`](../../apps/api/src/presentation/graphql/generated/resolvers.ts)、[`resolvers.ts`](../../apps/api/src/presentation/graphql/resolvers.ts) | SDL読込・Schema組立（`createGraphQLSchema`）、生成型、Transport全体のResolver集約の入口。`Query.apiStatus`と、Group Management Presentationの`Query.myGroups`・`Mutation.createGroup`（#312）・コード入力・本人Pending一覧・受諾（#337）・Group概要・招待取消（#360）、共有認証の招待コード3操作（#335、下の行）を集約する。Context Resolverへ渡すUse Caseと招待コードの能力は`createApp`から受け取る。 |
| [`src/presentation/graphql/recipient-code-resolvers.ts`](../../apps/api/src/presentation/graphql/recipient-code-resolvers.ts)、[`session-bound-operation.ts`](../../apps/api/src/presentation/graphql/session-bound-operation.ts) | #335の招待コード3操作（[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §1〜§3）。`SessionBoundOperation`がSession CookieとCSRF Token（Mutationだけ）から不透明なcredential handleを作って専用lease（`RecipientCodeSessionPort`）へ渡し、共通の結果（`unauthenticated`・`csrf-rejected`・`rate-limited`・`unavailable`）を公開Errorへ写像する。`AuthenticatedOperation`の入れ子にしない。Resolverは`codeId`の形式検査（leaseより前）と、操作固有の結果の写像だけを行う。CSRF照合・予約・本人性は専用leaseが行う。能力はCompositionが`createApp`の`recipientCodes`へ注入し、未注入なら専用leaseを呼ばず`SERVICE_UNAVAILABLE`で封鎖する。#338で開発Compositionだけが注入する。通常mainは未注入。 |
| [`src/presentation/graphql/graphql-entry.ts`](../../apps/api/src/presentation/graphql/graphql-entry.ts)、[`graphql-request-body.ts`](../../apps/api/src/presentation/graphql/graphql-request-body.ts)、[`graphql-document-limits.ts`](../../apps/api/src/presentation/graphql/graphql-document-limits.ts) | `/graphql`の入口制限（#316、[ADR](../adr/graphql-entry-hardening.md)）。POST＋JSONのBody検査、parse・検証・上限・Operation選択・変数の実行前検査、Yoga設定、固定の`INVALID_REQUEST`とno-store。認証HTTPのBody読取は依存表上参照できないため、同じ値の読取をここに置く。#317で本人性の前提（下行）もこの入口から呼ぶ |
| [`src/presentation/graphql/graphql-request-identity.ts`](../../apps/api/src/presentation/graphql/graphql-request-identity.ts)、[`authenticated-operation.ts`](../../apps/api/src/presentation/graphql/authenticated-operation.ts)、[`public-graphql-error.ts`](../../apps/api/src/presentation/graphql/public-graphql-error.ts) | #317の業務GraphQL境界。Request前提（`X-Kakei-Request`・`Sec-Fetch-Site`・Origin）と固定名Session Cookie選択、Mutationの実行前条件（Origin必須・CSRF形式）、Operation単位の認証lease（`activity`）内でのCSRF照合と業務実行、公開Error 9種（`RATE_LIMITED`は#332）・mask・requestIdを所有する。招待の一覧・受諾のように予約を指定した業務は、lease内のCSRF照合の直後・業務の前に招待Rateを1回予約し、超過・予約障害では業務を実行せず認証leaseをrollbackする（#335。Rateは認証と別のPoolを使う能力の`rate`、未注入なら`SERVICE_UNAVAILABLE`）。Context Presentationは`AuthenticatedOperation`の型（`GraphQLContext`を含む）、`SessionBoundOperation`の型（#337）と公開Errorだけを参照する。`AuthenticatedOperation`を使う業務fieldはGroup Managementの6 fieldで、作成・一覧（#312）とGroup概要・招待取消（#360、ADR 5A）は予約せず、本人Pending一覧（`pending-invitation-list`）と受諾（`invitation-accept`）は予約する（#337）。 |
| [`src/app.ts`](../../apps/api/src/app.ts) | Honoで`/health`を提供し、`/graphql`の全Methodを共通GraphQL入口へ渡す。4認証HTTP経路と業務GraphQLの本人性は注入能力へ委譲し、不在なら認証HTTPは503、認証付きGraphQL fieldは`SERVICE_UNAVAILABLE`、Origin付きGraphQL Requestは403で封鎖する。`groupManagement`（GraphQLで公開するGroup ManagementのUse Case。招待の公開経路は任意の`recipientInvitations`の1組、#337。Group概要と招待取消は任意の`ownerInvitations`の1組、#360）と`recipientCodes`（招待コード3操作の能力、#335）を任意で受け取り、Schemaへ渡す。業務Use Case/Repositoryは組み立てない。 |
| [`src/main.ts`](../../apps/api/src/main.ts)、[`http-server-lifecycle.ts`](../../apps/api/src/http-server-lifecycle.ts) | `createApp`をNode HTTP Serverへ渡す起動入口と、待受Host・Portの検査、期限付きの停止処理（#294）。値と終了Codeは[API README](../../apps/api/README.md#起動設定と終了)を参照する。具体業務／認証Adapterを生成・注入していない。 |
| [`src/recipient-invitation-runtime.ts`](../../apps/api/src/recipient-invitation-runtime.ts) | #243の内部Composition専用Factory。実認証lease/コード消費/GM Application/参加保存/両Auditを同registryへ束縛する。通常main・`app.ts`・`dev/migrate.ts`から未参照で、#338で開発Composition（`dev/`）だけが組み立てて`/graphql`へ接続する。公開するのは内部Use Caseだけで、接続/registry/証跡issuerは返さない。 |
| [`src/presentation/http/authentication/`](../../apps/api/src/presentation/http/authentication) | #218の共有認証HTTP境界。Origin/JSON/Cookie/公開Errorを所有し、認証Application/HTTP Portだけを使う。GraphQLへ認証Mutationを追加しない。例外は招待コードの発行・取消（#335）だけで、ログイン・ログアウト等の4認証APIはGraphQLへ移さない（[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §12・§13）。 |
| [`dev/`](../../apps/api/dev)、[`authentication-development-runtime.ts`](../../apps/api/dev/authentication-development-runtime.ts) | localhost限定の使い捨て開発Composition。実SDK/pg Store/共有Rateを組み、専用DB・単一process lease・非空拒否を適用する。#314で、業務GraphQLの本人性能力と、認証Poolと別の業務Pool（[`development-business-pool.ts`](../../apps/api/dev/development-business-pool.ts)）上のGroup Management（[`group-management-development-composition.ts`](../../apps/api/dev/group-management-development-composition.ts)、[使い捨てGroup鍵](../../apps/api/dev/group-management-development-keys.ts)）を注入する。#338で、招待コード・招待Rate・宛先索引・再送proof・招待Auditの使い捨て鍵と、招待Rate専用Pool（[`recipient-invitation-development-composition.ts`](../../apps/api/dev/recipient-invitation-development-composition.ts)）を組み、招待の7操作を注入する（[招待の開発Composition ADR](../adr/development-composition-recipient-invitation.md)）。#361で、同ADR Decision 6の範囲として、既存の用途鍵と業務PoolだけでGroup概要と公開経路専用の招待取消を注入する。Production build/通常mainから除外する。 |

2026-10-19の旧基準Commitには[PR #228](https://github.com/takeshi-arihori/kakei_app/pull/228)の認証保守Codeが含まれる。その時点で[#217](https://github.com/takeshi-arihori/kakei_app/issues/217)に残ったActor MAC世代移行のMajorは、2026-10-21の追補で、旧公開読取集合への所属と旧MACを世代切替前に検証し、現行MAC世代へCASするよう修正した。新しい読取集合に旧MAC世代を含めない正常移行と、改竄旧MACおよび旧公開集合の世代外MACの拒否・rollbackを実DBで検証する契約は[保守仕様](../security/authentication-maintenance.md)に従う。修正は[PR #230](https://github.com/takeshi-arihori/kakei_app/pull/230)で統合済みであり、過去の未完了記録と修正・評価結果は#217で追跡する。[本番Capability](../operations/authentication-retention-restore.md)と本番公開接続は引き続き別Gateである。

### PortとResolverの依存例

[`GroupCommandService`](../../apps/api/src/group-management/application/group-command-service.ts)はコンストラクタでApplicationの[`GroupRepository`](../../apps/api/src/group-management/application/group-repository.ts)を受け、`load`／`findOperation`／`commit`を通じてDomainのGroupと期待版・再送結果を扱う。[`PostgresGroupRepository`](../../apps/api/src/group-management/infrastructure/postgres/group-repository.ts)がそのInterfaceを`implements`し、具体SQL・Transaction・暗号化保存を担う。PortがApplicationにあることは4層への違反ではない。ApplicationがPostgreSQL実装をImportする必要はなく、具体Adapterの選択・注入はCompositionの責務である。現行`app.ts`／`main.ts`にはこの接続がない。

Context固有Resolverの配置例は[`src/group-management/presentation/graphql/group-management-resolvers.ts`](../../apps/api/src/group-management/presentation/graphql/group-management-resolvers.ts)である。そこでInputをApplicationのCommandへ変換し、ResultをGraphQL Outputへ変換する。PresentationはDomainを参照できないため、Value Objectの生成はApplicationの組立関数（`use-case-inputs.ts`）に置く。`src/presentation/graphql/resolvers.ts`はそれらを集約する共通入口とし、業務RuleやRepository呼出しの組立を持たせない。

許可する主なローカルImportを、既存の[Architecture Test](../../apps/api/src/architecture-dependencies.spec.ts)に対応させる。同一Context内の依存が基本であり、別Contextの内部Moduleを直接Importしない。

| 参照元 | 許可する参照先 |
| --- | --- |
| Context Domain | 同Context Domain、shared Domain |
| Context Application | 同Context Application／Domain、shared Domain／Application |
| Context Presentation | 同Context Presentation／Application、共通GraphQLの生成型・`authenticated-operation.ts`（`AuthenticatedOperation`と`GraphQLContext`の型）・`session-bound-operation.ts`（専用leaseの入口`SessionBoundOperation`の型。[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §13、#337）・`public-graphql-error.ts`（公開Error）。共有認証を直接参照しない（credential handleはApplicationの組立関数へそのまま渡し、中身を開かない） |
| Context Infrastructure | 同Context Infrastructure／Application／Domain、shared Application／Infrastructure |
| shared Domain / Application / Infrastructure | Domainはshared Domainのみ、Applicationはshared Applicationのみ、Infrastructureはshared Application／Infrastructureのみ |
| 共通GraphQL | 共通GraphQL、各Context Presentation、`shared/application/authentication`（型・Port、credential handleを作る`SessionCredential`）。handleを開く`openSessionCredential`は呼ばない。共有Infrastructure、認証HTTP Presentation、Context Application／Domain／Infrastructureを直接参照しない |
| 認証HTTP | 同じ認証HTTP Presentationと`shared/application/authentication`だけ。具体SDK/pg/cryptoと業務Contextへ依存しない |
| `dev/` | 専用開発Composition。分類済みProduction Moduleと開発Moduleを組み立て、Testへの参照を禁止する。ProductionからのImportも禁止する |
| `app.ts` / `main.ts` / `http-server-lifecycle.ts` | 分類済みのProduction Moduleを組み立てる入口。ProductionからTest/開発Moduleへの参照禁止は適用される |

外部Moduleの許可は上段のLayer RuleとArchitecture Testに従う。特にGoogle SDKは指定Verifierの本体参照だけ、共有基盤からの`pg`本体は認証postgres配下だけを許可する。接続PeerのIP解析用`node:net`はHTTP共有Rate Adapterの正確なPathだけに追加許可する。生成型を参照できることは、共通Resolver実装への逆依存を許可する意味ではない。

### 公開段階・不整合の確認と更新契機

現行[SDL](../../apps/api/schema.graphql)、[Resolver](../../apps/api/src/presentation/graphql/resolvers.ts)、[Operation catalog](../api/graphql-contracts.md)を照合すると、公開GraphQL Operationは`Query.apiStatus`、`Query.myGroups`、`Mutation.createGroup`（#312）、`Query.myRecipientCode`、`Mutation.issueRecipientCode`、`Mutation.revokeRecipientCode`（#335）、`Mutation.createInvitationFromRecipientCode`、`Query.myPendingInvitations`、`Mutation.acceptInvitation`（#337。`Query.myGroups`の`version`も#337）、`Query.group`、`Mutation.cancelInvitation`（#360）である。`apiStatus`以外は認証付きで、能力を注入したCompositionだけで実行できる。Group Managementの作成・一覧は#314以降に開発Composition（`dev:auth`）だけが注入し、招待コード3操作と#337の招待3 fieldは、#338以降に同じ開発Compositionだけが注入する。#360の2 fieldも、#361以降に同じ開発Compositionだけが注入する。通常mainでは照合先のOriginがないので、MutationとOrigin付きのRequestは実行前の403（`REQUEST_REJECTED`）、OriginのないQueryは`SERVICE_UNAVAILABLE`で封鎖される。Group／支出／精算の内部Domain、Group Applicationや保存Adapter、共有認証の存在だけでは、公開業務機能の完成や本人性・認可の本番接続を意味しない。

Architecture Testは、Productionと独立した開発CompositionのTypeScript配置分類と静的なImport／Export／require／dynamic importを解析し、Layer逆転・Context横断・解決不能参照・ProductionからTestへの依存・解析不能な動的Import・限定した外部依存の違反を検出する。Test ModuleとGraphQL生成Module自体はProduction走査から除外する。2026-10-19の配置整理時は1 File／82件passであり、#218ではHTTP/開発/限定IP解析の拒否例を追加し、1 File／85件を検証する。この結果は責務の意味的妥当性、業務Rule、全Layerの完成、実際のDI／公開経路、認証安全性・本番運用の保証ではない。

配置・依存の照合では、実在するContext／shared／共通入口が既存Ruleに収まり、Architecture Testにも違反がないため、Code移動・新Layer・境界変更は不要と判断した。一方、従来の「Expense Recording／SettlementのContext Directoryを今後追加する」という説明は既存Domainと不一致だったため、上段のRuleと本表を同期した。共通GraphQLとContext固有Presentationの区別もここで補足した。既存の[#63](https://github.com/takeshi-arihori/kakei_app/issues/63)（再配置）、[#107](https://github.com/takeshi-arihori/kakei_app/issues/107)（全量Review）、[#142](https://github.com/takeshi-arihori/kakei_app/issues/142)（Operation Trace）を再実施しない。

残る公開接続は既存の[#202](https://github.com/takeshi-arihori/kakei_app/issues/202)（認証・Group招待）、[#218](https://github.com/takeshi-arihori/kakei_app/issues/218)（認証HTTP）、[#219](https://github.com/takeshi-arihori/kakei_app/issues/219)（Google画面）、[#92](https://github.com/takeshi-arihori/kakei_app/issues/92)（公開契約）等へTraceする。具体Port・保存契約や本番Provider／業務HTTP接続の未決Decisionは[設計Gate](../product/design-gates.md)に従い、[#12](https://github.com/takeshi-arihori/kakei_app/issues/12)のAPI方式／Runtime比較も採用済みとはしない。#217の復旧MAC移行の旧Findingと修正・検証結果は同Taskで追跡する。配置説明の整備を理由に重複Issueや無関係なProduction修正を増やさない。新しい配置不整合や別の修正候補が見つかった場合は、根拠・既存Taskとの重複・必要Decisionを別Planningで確認する。

Context／Layer／共有基盤の追加・移動・責務変更、Resolver／Use Case／Adapterのwiring、公開Operationの追加・削除を行うTaskは、同じ差分で本節の実在／予定Path、実装状況、確認基準Commit、API入口の参照を同期する。文書統合直前にも最新developと再照合する。公開Operationは[Operation catalog](../api/graphql-contracts.md)も同時更新し、未決事項を実装済みへ昇格させない。

## Domain・Applicationの配置

概念をEntity、Value Object、Aggregate、Domain Serviceへ分類する基準は[domain-design.md](domain-design.md)に従う。Directory名からDomain Modelを逆算しない。

- Aggregate RootはAggregateの外部入口となり、不変条件を守る追加責務を持つEntityとして扱う。RepositoryはRootを通してAggregateを保存・復元する。
- Aggregate Rootは`src/<context>/domain/<aggregate-root>.ts`の1 Moduleとして扱い、`entities/`へ同一Typeを重複配置しない。
- 独立したIdentityとLifecycleを持つ新規または個別Refactor対象のChild Entityは`src/<context>/domain/entities/`へ置く。
- 値で比較し、生成時に妥当性を保証する新規または個別Refactor対象のImmutableなValue Objectは`src/<context>/domain/value-objects/`へ置く。
- 既存Moduleは、この配置ルールを理由に別Taskなしで移動しない。
- Domain Service、Domain Event、不変条件固有Typeは凝集度に応じて`domain/`直下または責務を限定したSubdirectoryへ置き、分類目的だけの空Directoryを作らない。
- Use CaseはApplication Layerへ置く。新規または個別Refactor対象の業務操作の入口は`src/<context>/application/use-cases/`を基本とする。
- 既存のApplication Serviceは専用Refactor Taskまで維持する。Port、Policy、Coordinatorは名前と責務を明確にし、独立した変更理由または利用者を持つ場合に分割する。

## Event・永続化

Event Sourcing、CQRS、Projection、Outboxの採否と適用範囲は[domain-design.md](domain-design.md)およびAccepted ADRを正本とする。未確定DecisionをDirectory、Schema、Event、Repositoryの存在によって採用済みと解釈しない。

- Event Sourcingを採用したAggregateでは`decide`と`evolve`／`apply`を分離し、Aggregate内でI/O、現在時刻取得、乱数生成を行わない。
- Domain Event、Stored Event、Integration Event、Audit Log、Outbox Messageを同一型にしない。
- Event Storeを採用する場合は`expectedVersion`で競合を検出し、Accepted ADRが要求するAtomicityを守る。
- 技術的Snapshotを業務上のSnapshot Revisionと混同しない。

## テスト

テスト全体の正本は[testing.md](testing.md)とする。Backendでは特に次を確認する。

- Domain RuleはDB、Hono、GraphQLを使わないUnit Testから始める。
- 採用済みのRepository、Migration、Event Store、Projection、Outbox、冪等性は実PostgreSQLまたは合意した分離環境でIntegration Testする。
- GraphQLでは認証、認可、Validation、Error契約、Pagination、Depth／Complexity、N+1、Schema差分を確認する。
- Critical BranchのCoverage目標は[testing.md](testing.md)に従う。

### #218の認証HTTP接続基準

基点develop `bc7ab5b9c4a3b794e255f8ce05dcd5f42135de1c`に対し、#218は前述のHTTP Adapter/共有Rateと専用開発Compositionを追加する。Webの同一Origin転送は`apps/web/app/auth/[...path]/route.ts`がdevelopmentだけで固定loopbackへ行い、Productionでは503を返す。通常API main、業務GraphQL、業務認可、本番Providerを有効化しない。Taskの最終検証・4専門Review・PR結果はIssue #218を参照する。

## 招待コード保存の採用設計（未実装）

[Task #233の設計](../security/invitation-code-lifecycle.md)は共有認証技術によるコードRecord所有、GMによるInvitation/operation所有、専用本人性leaseとGMのquery限定Scope参加を定める。既存withSession/GroupRepositoryを順番に呼んでも原子性は成立しない。

これは2026-10-27にOwnerが承認した[詳細設計ADR](../adr/invitation-code-lifecycle-and-protected-storage.md)であり、実装済みのLayer/保存形式を変更するものではない。承認同期のdevelop統合と個別Ready後、共有認証からGMへのimport、GMから認証TableへのSQL依存、Applicationへのpg/crypto露出を加えずに実装する。公開HTTP/OpenAPI/GraphQL/Composition接続とProduction有効化は別Gate。


### #243の内部Composition確認基準

develop `fc64e0aa887ef7dcaa45ea5b9e1362b78a54a31e`を基点とする#243差分（2026-11-01）で、上表の内部共通commit Factory、認証postgresの実消費Writer/共有終端CAS、消費Audit用Migration11を追加した。`src/recipient-invitation-runtime.ts`の正確なPathだけを共通Compositionとして分類し、Context/共有Moduleからの逆参照は許可しない。通常app/main/Dev・公開GraphQL/HTTP・本番Providerは接続しない。Entity関連やDomain/公開契約の追加ではなく、具体Capabilityと清掃/Restore/公開Gateを維持する。

### #316のGraphQL入口確認基準

Epic Branch `epic/303-group-create-list`（基点`bf356c31c9c1250f628c5bd025dcddffb67178c1`）を基点とする#316差分（2026-11-20）で、共通`src/presentation/graphql/`に入口Module 3件（`graphql-request-body.ts`、`graphql-document-limits.ts`、`graphql-entry.ts`）を追加し、`app.ts`は`/graphql`の全Methodをこの入口へ渡すようにした。依存表は変えず、共通GraphQLは認証HTTPを参照しない。公開Operationは引き続き`Query.apiStatus`だけで、認証lease・Origin・CSRF・公開Error写像（#317）、Context Resolverの接続、Production有効化は別Taskである。Decisionは[GraphQL入口制限ADR](../adr/graphql-entry-hardening.md)。

### #317の業務GraphQL境界確認基準

#316のBranch `feat/316-graphql-entry-limits`（Head `47195e0b4906d1c4de800f09088569b9d2e9110e`）を基点とするStacked差分（2026-11-20）で、共通`src/presentation/graphql/`に`graphql-request-identity.ts`、`authenticated-operation.ts`、`public-graphql-error.ts`を追加し、#316の`graphql-entry.ts`へ本人性の前提（`X-Kakei-Request`・`Sec-Fetch-Site`・Origin・Session Cookie選択）、Mutationの実行前条件（一致Origin・CSRF形式）、公開Error 8種・mask・requestIdを組み込んだ。Yogaへ渡すRequestには元のHeaderを引き継がない。依存表は、共通GraphQL→`shared/application/authentication`（型・Port）と、Context Presentation→`authenticated-operation.ts`・`public-graphql-error.ts`を許可するよう変えた。`createApp`は`graphql`能力を受け取るが、通常mainと開発Compositionはまだ注入しない。公開Operationは引き続き`Query.apiStatus`だけで、業務field（#312）、開発Compositionへの接続とPool分離（#314）、Webの転送RouteとServer Component fetch（#315）、Production有効化は別Taskである。Decisionは[業務GraphQLの認証境界ADR](../adr/business-graphql-authentication-boundary.md)。

### #312のGroup Management GraphQL確認基準

Epic Branch `epic/303-group-create-list`（基点`5eb5f83`、#309取込後`e686c65`）を基点とする#312差分（2026-11-21）で、SDLへ`Query.myGroups`・`Mutation.createGroup`と関連型を追加し、`src/group-management/presentation/graphql/`（Resolver、入出力変換、公開Error写像）とApplicationの`use-case-inputs.ts`を新設した。共通`schema.ts`は`createGraphQLSchema`、`resolvers.ts`は`createResolvers`としてContext Resolverを集約し、`createApp`は`groupManagement`のUse Caseを任意で受ける。依存表は変えない。Fakeの認証能力とUse Caseで`/graphql`入口を通した契約を検証し、実DBの読取（#310）、開発Compositionへの注入とPool分離（#314）、Web（#315）、Production有効化は別Taskである。Decisionは[Group一覧ADR](../adr/group-create-and-my-group-list-contract.md)と[業務GraphQLの認証境界ADR](../adr/business-graphql-authentication-boundary.md)。

### #314の開発Composition確認基準

Epic Branch `epic/303-group-create-list`（基点`6b80986`）を基点とする#314差分（2026-11-23）で、開発Composition（`dev/`）だけに次を加えた。`src/**`は変えない。

- 開発用Group鍵Providerへ、Actor単位Group索引の鍵Port（`group-actor-membership-index/v1`、Context単位の独立HMAC、現行世代のみ）。Group単位HMACの許可Listは変えない。
- 認証Poolと別の業務Pool（max 4、接続待機1秒、Lock 2秒、Statement 4秒、別application_name）。lease内で業務接続を取得できなかったOperationは、本人性Serviceの包みで認証leaseをrollbackする（[開発Composition ADR](../adr/development-composition-group-management.md) Decision 3）。
- `createApp`への業務GraphQL能力と`createGroup`・`listMyGroups`の注入。Migration 0001〜0004・0012と認証5〜7、同じguard TransactionでのGM非空検査・locator鍵状態の初期化、lease喪失・closeでの鍵破棄と両Poolの`end`。

Architecture Testは新Moduleが通常main・`app.ts`・内部Compositionから到達しないことを検査する。実PostgreSQL 17でログイン→作成→一覧→再送→他Actor非開示、Lock timeout、非空・表不在の拒否、lease喪失を検証する。Web（#315）とProduction有効化は別Taskである。

### #335の招待コードGraphQL確認基準

develop `9e578e3`（#333取込後）を基点とする#335差分（2026-12-13）で、SDLへ`Query.myRecipientCode`・`Mutation.issueRecipientCode`・`Mutation.revokeRecipientCode`と関連型を追加し、共通`src/presentation/graphql/`に`session-bound-operation.ts`と`recipient-code-resolvers.ts`を新設した。`AuthenticatedOperation`は予約する招待操作を任意で受け、本人性能力の`rate`で予約する。`createApp`は`recipientCodes`を任意で受ける。依存表は変えず（Context Presentationからの`SessionBoundOperation`参照は#337）、Architecture Testの許可も変えない。Fakeの能力で`/graphql`入口を通した契約を検証し、開発Compositionへの接続とHTTP経由の実PG（#338）、GMの一覧・受諾・コード入力のfield（#337）、Web（#339〜#341）、Production有効化は別Taskである。Decisionは[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md)。

### #337の招待GraphQL確認基準

develop `eaab1dd`（#335取込後）を基点とする#337差分（2026-12-14）で、SDLへ`Mutation.createInvitationFromRecipientCode`・`Query.myPendingInvitations`・`Mutation.acceptInvitation`と関連型、`MyGroupSummary.version`を追加した。Group Management Presentationの既存3 Module（Resolver、入出力変換、公開Error写像）へ3 fieldを足し、Applicationの`use-case-inputs.ts`へ組立、`registered-recipient-invitation-service.ts`へ確定本文の読取、一覧の読取Port・Use Case・`my-group-list-reader.ts`へ版を足した。コード入力は`GraphQLContext`の`sessionBound`（#335の専用lease入口）を使い、一覧・受諾は`AuthenticatedOperation`の予約（#335）を使う。依存表とArchitecture Testは、ADR §13のとおりContext Presentation→`session-bound-operation.ts`（`SessionBoundOperation`の型）を許可し、共有認証（`session-credential.ts`・`recipient-code-input.ts`等）と#335の`recipient-code-resolvers.ts`への直接参照は拒否のままにした。GM Presentationは専用leaseの入口を`GraphQLContext`の`sessionBound`から使い、このModuleからは公開Error写像（`group-public-error.ts`）が共通の結果の型`SessionBoundRejection`だけを`import type`する（コード入力の業務拒否の型を、Use Caseの結果から共通の結果を除いて導くため）。`createApp`の`groupManagement`は任意の`recipientInvitations`を受ける。Fakeの能力とUse Caseで`/graphql`入口を通した契約を、実PG 17で一覧の版を検証した。開発Compositionへの接続とHTTP経由の実PG（#338）、Web（#339〜#341）、Production有効化は別Taskである。Decisionは[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md)。

### #338の開発Composition招待接続確認基準

develop `e075f7f`（#337取込後）を基点とする#338差分（2026-12-15）で、開発Composition（`dev/`）へ招待の7操作を接続した。`src/**`のProduction Codeの変更は、通常認証Storeのoption（`recipientCodePurposes: 'coexist'`）とコード2用途を無視して受理する鍵状態reader、JSDocだけである（ほかに`src/**`ではArchitecture Testの追加・変更、Test名、READMEを更新した）。

- 開発用鍵Providerへ、認証のコード検索・コードAudit・codeIdごとの状態MAC（`allocate`）と招待Rate鍵、GMの宛先索引・再送proof・Group別の招待Auditを、用途ごとに独立した使い捨て鍵として加えた。
- 開発DBのMigrationへ認証8・9・11・14とGM 0010・0013を加え、同じguard Transactionでコード2用途とproof世代を初期化し、非空検査を招待の表と招待Rateの表へ広げた。
- 招待Rate専用の3本目のPool（max 2、接続待機1秒、Lock 1秒・Statement 2秒・Transaction 3秒）で、取得順を認証→Rate→業務にした。招待Rate表を1分ごとに清掃し、固定Code`INVITATION_RATE_CLEANUP_UNAVAILABLE`だけを通知する。
- コード3操作とコード入力は、lease喪失後にDBを開かない包みで渡す。lease喪失・closeでは受付停止→全鍵破棄→3本のPoolの`end`。

Architecture Testは、招待Runtimeへ`dev/main.ts`からだけ到達すること、通常Storeのoptionを指定するのが開発Runtimeだけであること、開発入口から認証・招待コードのRestoreへ到達しないことを検査する。実PostgreSQL 17で、`/graphql`経由のV20のJourney（発行→状態→Ownerの入力→宛先の一覧→受諾→`myGroups`）、V19のHTTP部分（CSRF・Origin・GET・入口の上限・形式違反・Logの秘密値・Rate超過・存在の列挙と処理時間の記録）、Rate障害、清掃、lease喪失、起動・Migrationの拒否を検証する。Web（#339〜#341）、Owner向けの概要・取消の開発接続（#361）、Production有効化は別Taskである。Decisionは[招待の開発Composition ADR](../adr/development-composition-recipient-invitation.md)。

### #360のGroup概要・招待取消GraphQL確認基準

develop `c68e9d3`（#359取込後）を基点とする#360差分（2026-12-24）で、SDLへ`Query.group`・`Mutation.cancelInvitation`と関連型を追加した。Group Management Presentationの既存3 Module（Resolver、入出力変換、公開Error写像）へ2 fieldを、Applicationの`use-case-inputs.ts`へ組立を足した。Use Case・Adapter・共通GraphQL・依存表・Architecture Testの許可は変えていない。`createApp`の`groupManagement`は任意の`ownerInvitations`を受ける。Fakeの能力とUse Caseで`/graphql`入口を通した契約を検証した。開発Compositionへの接続とHTTP経由の実PG（#361）、Web（#362）、Production有効化は別Taskである。Decisionは[Group概要と招待取消のADR](../adr/group-overview-and-owner-invitation-cancel-contract.md)。

### #361のGroup概要・招待取消の開発接続確認基準

develop `b63b28e`（#360・#370取込後）を基点とする#361差分（2026-12-25）で、開発Composition（`dev/`）へGroup概要と招待取消を1組で接続した。取消は公開経路専用の`OwnerInvitationCancellationService`で、内部Commandの`GroupCommandService.cancelInvitation`は接続しない。用途鍵・Migration・Pool・保守能力は足さず、`src/**`の変更はJSDocとREADMEだけである。

実PostgreSQL 17で`/graphql`を通し、概要の版での取消、成功再送、取消後の宛先の一覧・受諾・宛先索引、存在非開示（非在籍者には復号せず`NOT_FOUND`、`CONFLICT`は在籍者だけ）、入力・CSRF・Originの拒否、業務Lockの待機超過、概要の索引不整合の通知、lease喪失を検証する。Web（#362）、Production有効化は別Taskである。Decisionは[Group概要と招待取消のADR](../adr/group-overview-and-owner-invitation-cancel-contract.md)と[招待の開発Composition ADR](../adr/development-composition-recipient-invitation.md) Decision 6。
