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
- `src/<context>/infrastructure`: PostgreSQLへの保存・読取など、ApplicationのPortを満たす具体Adapterを実装する。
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
- DomainからHono、GraphQL、`pg`、Cloud SDKをImportしない。
- ApplicationはPortへ依存し、Infrastructureが内向きにPortを実装する。
- Resolverへ業務Rule、Repository呼出しの組立、個別の例外変換を散在させない。
- Group Management固有のPresentationを共通`src/presentation/graphql`へ置かない。
- Expense Recording／SettlementのDomainは実装済みである。未実装のApplication／Presentation／Infrastructureは、Accepted済みの個別Taskで必要になったときに追加する。
- `architecture-dependencies.spec.ts`でLayer逆転、Context横断、解決不能、ProductionからTestへの依存を検出する。

## Context別4層と共通入口の実装状況

確認基準: develop [`7c67ca8`](https://github.com/takeshi-arihori/kakei_app/commit/7c67ca8e462c5da1761bfab24aded4e6608177ee)（2026-12-25確認、以下の全表に適用）。Pathは特記しない限り`apps/api/`からの相対Pathである。これは配置と内部実装の確認であり、各機能の完了判定ではない。変更の経緯は各IssueとPR、契約はADRと各ModuleのREADMEで確認する。

4層は責務と依存方向を表す。4つのDirectoryが揃っていることや、Domain／Adapterが存在することを公開Use Caseの完成条件にしない。次の「実装済み」は記載した内部部品の存在を指す。「未実装」のPathは設計上の予定であり、現時点では存在しない。利用開始前に空Directoryを作らない。

### 業務Contextの4層

| Context | Layer | 実在Path・主要Code、または予定Path | 実装状況と責務 |
| --- | --- | --- | --- |
| Group Management | Domain | [`src/group-management/domain/`](../../apps/api/src/group-management/domain)、[`group.ts`](../../apps/api/src/group-management/domain/group.ts)、[`group-value-objects.ts`](../../apps/api/src/group-management/domain/group-value-objects.ts) | 実装済み。Group RootとParticipant／Invitation、Owner・参加・終了等の不変条件と値を所有する。 |
| Group Management | Application | [`src/group-management/application/`](../../apps/api/src/group-management/application)、[`group-command-service.ts`](../../apps/api/src/group-management/application/group-command-service.ts)、[`group-repository.ts`](../../apps/api/src/group-management/application/group-repository.ts)、[`group-close-coordinator.ts`](../../apps/api/src/group-management/application/group-close-coordinator.ts)、[`use-case-inputs.ts`](../../apps/api/src/group-management/application/use-case-inputs.ts)、[`use-cases/`](../../apps/api/src/group-management/application/use-cases) | 実装済み。内部Command、認可Policy・再送・終了調整・保持期限削除とPortを所有する。公開経路のUse Caseは、Group作成、[自分のGroup一覧](../adr/group-create-and-my-group-list-contract.md)、[招待のコード入力・本人Pending一覧・受諾](../adr/recipient-invitation-public-contract.md)、[Group概要とOwnerによる招待取消](../adr/group-overview-and-owner-invitation-cancel-contract.md)。`use-case-inputs.ts`は、Domainを参照できないPresentationのためにprimitiveからCommandとQueryを組み立てる。内部Commandの`acceptInvitation`と`cancelInvitation`は公開経路へ接続せず、公開経路は索引で事前認可する専用Use Caseを使う。支出の登録と参照のための在籍の判断（[ADR](../adr/expense-registration-consistency-and-protection.md)）、支出の訂正・取消と1件の詳細のための在籍とOwnerの判断（#426）、精算の操作と参照のための在籍とOwnerの判断（#454）も所有する。各Use Caseの契約と検証は[Application README](../../apps/api/src/group-management/application/README.md)に従う。 |
| Group Management | Infrastructure | [`src/group-management/infrastructure/postgres/`](../../apps/api/src/group-management/infrastructure/postgres)、[`group-repository.ts`](../../apps/api/src/group-management/infrastructure/postgres/group-repository.ts)、[`group-management-retention-adapter.ts`](../../apps/api/src/group-management/infrastructure/postgres/group-management-retention-adapter.ts) | 実装済み。ApplicationのPortをPostgreSQL保存・読取・原子的更新・削除へ適合する。standaloneの保存と、認証Scopeのquery限定能力による参加保存は、同じ保存kernelを使う。[Actor単位のGroup索引](../adr/group-actor-membership-index.md)と[招待の宛先索引](../adr/recipient-invitation-public-contract.md)は、State Writerが全保存経路で保守する。2つの一覧のAdapterは索引で候補を列挙し（索引は認可の根拠にせず、Applicationが再認可する）、概要・受諾・取消のAdapterは索引で事前認可する。支出と精算（#454）のための在籍確認のAdapter（[ADR](../adr/expense-registration-consistency-and-protection.md)）は、呼出し側のTransactionのquery限定能力を借り、Transactionを所有しない。どれもLock後に索引を再確認し、固定版を復号する。詳細と検証は[保存README](../../apps/api/src/group-management/infrastructure/postgres/README.md)に従う。一覧・概要・受諾・取消のAdapterは開発Compositionだけが接続し、Production公開経路は未接続。支出用の在籍確認のAdapterは、開発Compositionだけが支出のUse Caseへ接続する（登録用と一覧用は#389、訂正・取消用と詳細用は#433）。精算用は未接続。 |
| Group Management | Presentation | [`src/group-management/presentation/graphql/`](../../apps/api/src/group-management/presentation/graphql)、[`group-management-resolvers.ts`](../../apps/api/src/group-management/presentation/graphql/group-management-resolvers.ts)、[`group-graphql-mapping.ts`](../../apps/api/src/group-management/presentation/graphql/group-graphql-mapping.ts)、[`group-public-error.ts`](../../apps/api/src/group-management/presentation/graphql/group-public-error.ts) | 実装済み。Group Managementの7 field（`createGroup`、`myGroups`、`createInvitationFromRecipientCode`、`myPendingInvitations`、`acceptInvitation`、`group`、`cancelInvitation`）のResolver、ID・期待版の形式検査、Input／Output変換、業務Errorから公開Errorへの写像。本人性・CSRF・招待Rateの予約は共通GraphQLの`AuthenticatedOperation`（コード入力は`GraphQLContext`経由の`SessionBoundOperation`と専用lease）に委ねる。Use CaseはCompositionが`createApp`の`groupManagement`へ注入する。招待の3 fieldは任意の`recipientInvitations`、概要と取消は任意の`ownerInvitations`の1組で受け、未注入のfieldはどのleaseも開かず`SERVICE_UNAVAILABLE`で封鎖する。すべてを注入するのは開発Compositionだけで、通常mainは未注入。詳細は[Presentation README](../../apps/api/src/group-management/presentation/graphql/README.md)に従う。 |
| Expense Recording | Domain | [`src/expense-recording/domain/`](../../apps/api/src/expense-recording/domain)、[`group-expense.ts`](../../apps/api/src/expense-recording/domain/group-expense.ts)、[`receipt.ts`](../../apps/api/src/expense-recording/domain/receipt.ts)、[`category.ts`](../../apps/api/src/expense-recording/domain/category.ts) | 実装済み。Group Expense／Receipt／Category Root、整数配賦、Bundle・訂正・不変履歴、[精算前の手入力支出の訂正と取消](../domain/manual-expense-pre-settlement-revision-contract.md)（#425）、[精算の状態と履歴](../domain/expense-settlement-state-contract.md)（#453）等の内部Rule。Domainへ渡すfactsは実本人性・現在認可・実保存の証拠ではない。 |
| Expense Recording | Application | [`src/expense-recording/application/`](../../apps/api/src/expense-recording/application)、[`register-manual-expense.ts`](../../apps/api/src/expense-recording/application/use-cases/register-manual-expense.ts)、[`expense-registration-store.ts`](../../apps/api/src/expense-recording/application/expense-registration-store.ts)、[`expense-registration-membership-port.ts`](../../apps/api/src/expense-recording/application/expense-registration-membership-port.ts)、[`list-group-expenses.ts`](../../apps/api/src/expense-recording/application/use-cases/list-group-expenses.ts)、[`group-expense-list-read-port.ts`](../../apps/api/src/expense-recording/application/group-expense-list-read-port.ts)、[`expense-viewing-membership-port.ts`](../../apps/api/src/expense-recording/application/expense-viewing-membership-port.ts)、[`get-group-expense.ts`](../../apps/api/src/expense-recording/application/use-cases/get-group-expense.ts)、[`change-manual-expense.ts`](../../apps/api/src/expense-recording/application/use-cases/change-manual-expense.ts)、[`expense-change-store.ts`](../../apps/api/src/expense-recording/application/expense-change-store.ts)、[`expense-change-membership-port.ts`](../../apps/api/src/expense-recording/application/expense-change-membership-port.ts) | 手入力支出の登録・一覧・1件の詳細と、精算前の訂正・取消を実装済み。登録は、入力検査、再送・在籍・参加者の判定順と、保存・在籍確認のPortを所有する（[ADR](../adr/expense-registration-consistency-and-protection.md)）。Transactionのquery能力は型引数のまま中身を開かず在籍確認へ渡す。在籍確認のPortはGroup ManagementのAdapterが満たす。保存のPortは同じContextのInfrastructureが満たす。一覧は、Groupの支出を登録の新しい順に20件ずつ返し、閲覧の可否を`after`の照合より先に確かめる（[ADR](../adr/manual-expense-public-contract.md) §4・§5）。読取のPortは同じContextのInfrastructureが、参照用の在籍確認のPortはGroup ManagementのAdapterが満たす。一覧の各項目は状態と訂正の有無も持つ。訂正・取消（#427）は、再送・在籍・支出の行・資格・版の判定順と、保存・変更用の在籍確認のPortを所有する（[ADR](../adr/manual-expense-correction-and-cancellation.md) §5）。操作者が登録者か現在のOwnerかは、在籍確認の事実と保存した登録者からDomainが判定する。保存のPortは同じContextのInfrastructureが満たす（#430）。1件の詳細（#431）は、一覧と同じ対象者へ、現在の内容、版の昇順の履歴、閲覧者が訂正・取消できるかを返す。登録者と操作者の安定識別子は返さない。閲覧できない場合とGroupにない支出を区別しない（同ADR §6）。どのUse CaseもGraphQLのResolverが呼び、開発Compositionだけが組み立てる（登録と一覧は#389、訂正・取消と詳細は#433）。Receipt等は後続Task。 |
| Expense Recording | Infrastructure | [`src/expense-recording/infrastructure/`](../../apps/api/src/expense-recording/infrastructure)、[`expense-operation-digest.ts`](../../apps/api/src/expense-recording/infrastructure/expense-operation-digest.ts)、[`expense-record-protection.ts`](../../apps/api/src/expense-recording/infrastructure/expense-record-protection.ts)、[`postgres-expense-registration-store.ts`](../../apps/api/src/expense-recording/infrastructure/postgres/postgres-expense-registration-store.ts)、[`postgres-expense-change-store.ts`](../../apps/api/src/expense-recording/infrastructure/postgres/postgres-expense-change-store.ts)、[`expense-write-transaction.ts`](../../apps/api/src/expense-recording/infrastructure/postgres/expense-write-transaction.ts)、[`postgres-group-expense-list-reader.ts`](../../apps/api/src/expense-recording/infrastructure/postgres/postgres-group-expense-list-reader.ts)、[`postgres-group-expense-detail-reader.ts`](../../apps/api/src/expense-recording/infrastructure/postgres/postgres-group-expense-detail-reader.ts)、[Migration](../../apps/api/migrations/expense-recording/README.md) | 一部実装。支出と再送照合の保存Schema（1つの支出に複数の操作を記録できるMigration 0016は#429。適用するのは開発Compositionだけで、#433）、精算に選べる支出を復号せずに探すための平文1項目と索引（Migration 0017、#455）、登録と、精算前の訂正・取消（#429）の再送照合用Digestの正規入力と鍵のPort、支出1行の暗号化と復号（登録だけの支出はschema版1、精算前に訂正・取消した支出は履歴ごとschema版2〔#428〕、精算の出来事を1件でも持つ支出はschema版3〔#455〕）、登録を保存するAdapter、訂正・取消を保存するAdapter（#430）、一覧と1件の詳細（#431）の読取Adapterがある。どのAdapterもTransactionを所有し、在籍確認へは`SELECT`だけを通すquery能力を貸す。保存は、支出とlocatorを同じcommitで確定し、同じ操作の同時実行をlocatorの主キーで1件に確定させる。訂正・取消は、Groupの行、支出の行の順に固定し、直前の版の一致を条件に同じ行を置き換える。鍵は発行せず、支出や成功記録があるのに未発行なら障害にする。読取は、復号をcommitの後に行い、1件でも読めなければ全体を失敗にして必ず通知する。一覧と詳細は、閲覧を確かめてから支出を読むTransactionの扱いを`expense-viewing-transaction.ts`で共有する。Lock timeout等の値はPoolを作るCompositionが決める。接続するのは開発Compositionだけである（登録と一覧は#389、訂正・取消の保存と1件の詳細の読取は#433）。鍵Providerは使い捨ての開発用だけがある（#389）。 |
| Expense Recording | Presentation | [`src/expense-recording/presentation/graphql/`](../../apps/api/src/expense-recording/presentation/graphql)、[`expense-recording-resolvers.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-recording-resolvers.ts)、[`expense-public-error.ts`](../../apps/api/src/expense-recording/presentation/graphql/expense-public-error.ts) | 支出の登録`registerExpense`と一覧`groupExpenses`（#388）、訂正`correctExpense`・取消`cancelExpense`・1件の詳細`groupExpense`（#432）を実装済み。Actorは認証leaseからだけ取り、入力検査と認可はUse Caseに任せる。Application Errorから公開Errorへの写像は1か所に置く。`createApp`の`expenseRecording`へ注入し、未注入なら認証leaseを開かず封鎖する。訂正・取消・詳細は任意の1組（`revisions`）とする。注入するのは開発Compositionだけである（登録と一覧は#389、`revisions`は#433）。 |
| Settlement | Domain | [`src/settlement/domain/`](../../apps/api/src/settlement/domain)、[`settlement-case.ts`](../../apps/api/src/settlement/domain/settlement-case.ts)、[`entities/`](../../apps/api/src/settlement/domain/entities)、[`value-objects/`](../../apps/api/src/settlement/domain/value-objects)、[`payment-instruction-derivation.ts`](../../apps/api/src/settlement/domain/payment-instruction-derivation.ts) | 実装済み。Settlement Case Root、不変Snapshot Revision、支払Attempt・取消要求、残高・支払指示導出等の内部Rule。Snapshotは支出ごとの発生日・内容・版を持ち、支出100件・合計2,147,483,647円までに限る（#452）。公開Use Caseや実保存は含まない。 |
| Settlement | Application | 予定: `src/settlement/application/`（未作成） | 未実装。Source選択・実認可・予約と精算の原子的更新等を調整するUse Caseは後続Task。 |
| Settlement | Infrastructure | 予定: `src/settlement/infrastructure/`（未作成） | 未実装。具体Portと保存・競合等の契約を確認して追加する。 |
| Settlement | Presentation | 予定: `src/settlement/presentation/graphql/`（未作成） | 未実装。Context固有Resolverと入出力変換の配置先。 |

予定Pathは配置規約を示すもので、個別TaskのReadyや未決契約の採用を意味しない。残る具体Port、実認可、保存・運用等のDecision／実装境界は[設計Gate](../product/design-gates.md)と各Taskで確認する。

### shared・共通GraphQL・Composition入口

`shared`は第4の業務Contextではない。共有Domainの意味と、共有Application／Infrastructureの技術責務を分ける。共通GraphQL入口は`shared/presentation`へ移さない。

| 実在Path・主要Code | 責務と現在の接続状況 |
| --- | --- |
| [`src/shared/domain/money.ts`](../../apps/api/src/shared/domain/money.ts) | 複数Contextで使うJPY金額のValue Object。業務Context固有のRuleを集める場所ではない。 |
| [`src/shared/application/`](../../apps/api/src/shared/application)、[`authentication/google-authentication-service.ts`](../../apps/api/src/shared/application/authentication/google-authentication-service.ts)、[`authentication/authentication-ports.ts`](../../apps/api/src/shared/application/authentication/authentication-ports.ts) | 用途別Digest・Google検証契約、ログイン試行／Actor／Sessionの内部技術Use CaseとPort。HTTP／Cookie・Group Roleとは分離する。認証HTTP Adapterから呼ばれ、専用開発入口だけが実Storeへ接続する。通常mainの本番接続は未有効。 |
| [`src/shared/application/authentication/`](../../apps/api/src/shared/application/authentication)の[`authentication-retention-policy.ts`](../../apps/api/src/shared/application/authentication/authentication-retention-policy.ts)、[`authentication-cleanup-service.ts`](../../apps/api/src/shared/application/authentication/authentication-cleanup-service.ts)、[`authentication-deletion-service.ts`](../../apps/api/src/shared/application/authentication/authentication-deletion-service.ts)、[`authentication-restore-service.ts`](../../apps/api/src/shared/application/authentication/authentication-restore-service.ts) | 認証の期限Policy・清掃・削除再開・Restore Coordinatorと証跡Port。Schedulerや退会受付を実装済みとしない。 |
| [`src/shared/infrastructure/protected-record/`](../../apps/api/src/shared/infrastructure/protected-record)、[`authentication/google-id-token-verifier.ts`](../../apps/api/src/shared/infrastructure/authentication/google-id-token-verifier.ts)、[`authentication/`](../../apps/api/src/shared/infrastructure/authentication) | 保存用暗号Wrapper、Google公式SDK Adapter、認証専用Codec／Digest／Ledger検証。業務Modelや認可、具体Cloud Providerの所有先ではない。 |
| [`src/shared/infrastructure/authentication/postgres/`](../../apps/api/src/shared/infrastructure/authentication/postgres)、[`postgres-authentication-store.ts`](../../apps/api/src/shared/infrastructure/authentication/postgres/postgres-authentication-store.ts)、[`postgres-authentication-cleanup.ts`](../../apps/api/src/shared/infrastructure/authentication/postgres/postgres-authentication-cleanup.ts)、[`postgres-authentication-deletion.ts`](../../apps/api/src/shared/infrastructure/authentication/postgres/postgres-authentication-deletion.ts)、[`postgres-authentication-restore.ts`](../../apps/api/src/shared/infrastructure/authentication/postgres/postgres-authentication-restore.ts) | 認証Store・同Transaction Audit・Scope lease、および保守用のLock／CAS／隔離移行Adapter。開発Compositionだけが、認証Store、招待コードの専用lease、招待Rateを接続し、コード2用途と併存するoption（`recipientCodePurposes: 'coexist'`）を指定する。本番Providerは未接続。[Store README](../../apps/api/src/shared/infrastructure/authentication/postgres/README.md)を参照。 |
| [`src/presentation/graphql/schema.ts`](../../apps/api/src/presentation/graphql/schema.ts)、[`generated/resolvers.ts`](../../apps/api/src/presentation/graphql/generated/resolvers.ts)、[`resolvers.ts`](../../apps/api/src/presentation/graphql/resolvers.ts) | SDL読込・Schema組立（`createGraphQLSchema`）、生成型、Transport全体のResolver集約の入口。`Query.apiStatus`と、Group Management Presentationの7 field、Expense Recording Presentationの5 field、共有認証の招待コード3操作（下の行）を集約する。Context Resolverへ渡すUse Caseと招待コードの能力は`createApp`から受け取る。 |
| [`src/presentation/graphql/recipient-code-resolvers.ts`](../../apps/api/src/presentation/graphql/recipient-code-resolvers.ts)、[`session-bound-operation.ts`](../../apps/api/src/presentation/graphql/session-bound-operation.ts) | 共有認証が所有する招待コード3操作（`myRecipientCode`・`issueRecipientCode`・`revokeRecipientCode`。[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §1〜§3）。`SessionBoundOperation`がSession CookieとCSRF Token（Mutationだけ）から不透明なcredential handleを作って専用lease（`RecipientCodeSessionPort`）へ渡し、共通の結果（`unauthenticated`・`csrf-rejected`・`rate-limited`・`unavailable`）を公開Errorへ写像する。`AuthenticatedOperation`の入れ子にしない。Resolverは`codeId`の形式検査（leaseより前）と、操作固有の結果の写像だけを行う。CSRF照合・予約・本人性は専用leaseが行う。能力はCompositionが`createApp`の`recipientCodes`へ注入し、未注入なら専用leaseを呼ばず`SERVICE_UNAVAILABLE`で封鎖する。注入するのは開発Compositionだけで、通常mainは未注入。 |
| [`src/presentation/graphql/graphql-entry.ts`](../../apps/api/src/presentation/graphql/graphql-entry.ts)、[`graphql-request-body.ts`](../../apps/api/src/presentation/graphql/graphql-request-body.ts)、[`graphql-document-limits.ts`](../../apps/api/src/presentation/graphql/graphql-document-limits.ts) | `/graphql`の入口制限（[ADR](../adr/graphql-entry-hardening.md)）。POST＋JSONのBody検査、parse・検証・上限・Operation選択・変数の実行前検査、Yoga設定、固定の`INVALID_REQUEST`とno-store。認証HTTPのBody読取は依存表上参照できないため、同じ値の読取をここに置く。本人性の前提（下の行）もこの入口から呼ぶ。 |
| [`src/presentation/graphql/graphql-request-identity.ts`](../../apps/api/src/presentation/graphql/graphql-request-identity.ts)、[`authenticated-operation.ts`](../../apps/api/src/presentation/graphql/authenticated-operation.ts)、[`public-graphql-error.ts`](../../apps/api/src/presentation/graphql/public-graphql-error.ts) | 業務GraphQLの本人性境界（[ADR](../adr/business-graphql-authentication-boundary.md)）。Request前提（`X-Kakei-Request`・`Sec-Fetch-Site`・Origin）と固定名Session Cookie選択、Mutationの実行前条件（Origin必須・CSRF形式）、Operation単位の認証lease（`activity`）内でのCSRF照合と業務実行、公開Error 9種・mask・requestIdを所有する。招待の一覧・受諾のように予約を指定した業務は、lease内のCSRF照合の直後・業務の前に招待Rateを1回予約し、超過・予約障害では業務を実行せず認証leaseをrollbackする（Rateは認証と別のPoolを使う能力の`rate`、未注入なら`SERVICE_UNAVAILABLE`）。Context Presentationは`AuthenticatedOperation`の型（`GraphQLContext`を含む）、`SessionBoundOperation`の型と公開Errorだけを参照する。`AuthenticatedOperation`を使う業務fieldはGroup Managementの6 fieldとExpense Recordingの5 fieldで、作成・一覧とGroup概要・招待取消（[ADR](../adr/group-overview-and-owner-invitation-cancel-contract.md) 5A）、支出の登録・一覧（[ADR](../adr/manual-expense-public-contract.md) §5）、支出の訂正・取消・詳細（[ADR](../adr/manual-expense-correction-and-cancellation.md) §9）は予約せず、本人Pending一覧（`pending-invitation-list`）と受諾（`invitation-accept`）は予約する。 |
| [`src/app.ts`](../../apps/api/src/app.ts) | Honoで`/health`を提供し、`/graphql`の全Methodを共通GraphQL入口へ渡す。4認証HTTP経路と業務GraphQLの本人性は注入能力へ委譲し、不在なら認証HTTPは503、認証付きGraphQL fieldは`SERVICE_UNAVAILABLE`、Origin付きGraphQL Requestは403で封鎖する。`groupManagement`（GraphQLで公開するGroup ManagementのUse Case。招待の公開経路は任意の`recipientInvitations`の1組、Group概要と招待取消は任意の`ownerInvitations`の1組）、`expenseRecording`（支出の登録と一覧のUse Case。訂正・取消・詳細は任意の`revisions`の1組）、`recipientCodes`（招待コード3操作の能力）を任意で受け取り、Schemaへ渡す。業務Use Case/Repositoryは組み立てない。 |
| [`src/main.ts`](../../apps/api/src/main.ts)、[`http-server-lifecycle.ts`](../../apps/api/src/http-server-lifecycle.ts) | `createApp`をNode HTTP Serverへ渡す起動入口と、待受Host・Portの検査、期限付きの停止処理。値と終了Codeは[API README](../../apps/api/README.md#起動設定と終了)を参照する。具体業務／認証Adapterを生成・注入していない。 |
| [`src/recipient-invitation-runtime.ts`](../../apps/api/src/recipient-invitation-runtime.ts) | 招待コードの消費と招待の保存を結ぶ内部Composition専用Factory。実認証lease/コード消費/GM Application/参加保存/両Auditを同registryへ束縛する。通常main・`app.ts`・`dev/migrate.ts`から未参照で、開発Composition（`dev/`）だけが組み立てて`/graphql`へ接続する。公開するのは内部Use Caseだけで、接続/registry/証跡issuerは返さない。Context・共有Moduleからこの入口を参照しない。 |
| [`src/presentation/http/authentication/`](../../apps/api/src/presentation/http/authentication) | 共有認証のHTTP境界。Origin/JSON/Cookie/公開Errorを所有し、認証Application/HTTP Portだけを使う。GraphQLへ認証Mutationを追加しない。例外は招待コードの発行・取消だけで、ログイン・ログアウト等の4認証APIはGraphQLへ移さない（[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §12・§13）。 |
| [`dev/`](../../apps/api/dev)、[`authentication-development-runtime.ts`](../../apps/api/dev/authentication-development-runtime.ts) | localhost限定の使い捨て開発Composition。実SDK/pg Store/共有Rateを組み、専用DB・単一process lease・非空拒否を適用する。業務GraphQLの本人性能力と、認証Poolと別の業務Pool（[`development-business-pool.ts`](../../apps/api/dev/development-business-pool.ts)）上のGroup Management（[`group-management-development-composition.ts`](../../apps/api/dev/group-management-development-composition.ts)、[使い捨てGroup鍵](../../apps/api/dev/group-management-development-keys.ts)）を注入する（[開発Composition ADR](../adr/development-composition-group-management.md)）。同じ業務Poolで、支出の登録・一覧・訂正・取消・詳細（[`expense-recording-development-composition.ts`](../../apps/api/dev/expense-recording-development-composition.ts)、[使い捨ての支出の鍵](../../apps/api/dev/expense-recording-development-keys.ts)）も注入する（[支出の開発Composition ADR](../adr/development-composition-expense-recording.md)、#389・#433）。招待コード・招待Rate・宛先索引・再送proof・招待Auditの使い捨て鍵と、招待Rate専用Pool（[`recipient-invitation-development-composition.ts`](../../apps/api/dev/recipient-invitation-development-composition.ts)）を組み、招待コード3操作と招待の3 field（コード入力・本人Pending一覧・受諾）を注入する（[招待の開発Composition ADR](../adr/development-composition-recipient-invitation.md)）。Group概要と公開経路専用の招待取消は、同ADR Decision 6の範囲として、既存の用途鍵と業務Poolだけで注入する。Production build/通常mainから除外する。Webの同一Origin転送（[`/auth/*`](../../apps/web/app/auth/[...path]/route.ts)、[`/graphql`](../../apps/web/app/graphql/route.ts)）も、developmentだけで固定loopbackの開発APIへ接続し、それ以外では503を返す。起動条件は[Runbook](../operations/authentication-local-development.md)に従う。 |

認証の清掃・削除・Restoreの契約は[保守仕様](../security/authentication-maintenance.md)に従う。[本番Capability](../operations/authentication-retention-restore.md)と本番公開接続は別Gateである。

### PortとResolverの依存例

[`GroupCommandService`](../../apps/api/src/group-management/application/group-command-service.ts)はコンストラクタでApplicationの[`GroupRepository`](../../apps/api/src/group-management/application/group-repository.ts)を受け、`load`／`findOperation`／`commit`を通じてDomainのGroupと期待版・再送結果を扱う。[`PostgresGroupRepository`](../../apps/api/src/group-management/infrastructure/postgres/group-repository.ts)がそのInterfaceを`implements`し、具体SQL・Transaction・暗号化保存を担う。PortがApplicationにあることは4層への違反ではない。ApplicationがPostgreSQL実装をImportする必要はなく、具体Adapterの選択・注入はCompositionの責務である。現行`app.ts`／`main.ts`にはこの接続がない。

Context固有Resolverの配置例は[`src/group-management/presentation/graphql/group-management-resolvers.ts`](../../apps/api/src/group-management/presentation/graphql/group-management-resolvers.ts)である。そこでInputをApplicationのCommandへ変換し、ResultをGraphQL Outputへ変換する。PresentationはDomainを参照できないため、Value Objectの生成はApplicationの組立関数（`use-case-inputs.ts`）に置く。`src/presentation/graphql/resolvers.ts`はそれらを集約する共通入口とし、業務RuleやRepository呼出しの組立を持たせない。

許可する主なローカルImportを、既存の[Architecture Test](../../apps/api/src/architecture-dependencies.spec.ts)に対応させる。同一Context内の依存が基本であり、別Contextの内部Moduleを直接Importしない。

| 参照元 | 許可する参照先 |
| --- | --- |
| Context Domain | 同Context Domain、shared Domain |
| Context Application | 同Context Application／Domain、shared Domain／Application |
| Context Presentation | 同Context Presentation／Application、共通GraphQLの生成型・`authenticated-operation.ts`（`AuthenticatedOperation`と`GraphQLContext`の型）・`session-bound-operation.ts`（専用leaseの入口`SessionBoundOperation`の型。[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md) §13）・`public-graphql-error.ts`（公開Error）。共有認証を直接参照しない（credential handleはApplicationの組立関数へそのまま渡し、中身を開かない） |
| Context Infrastructure | 同Context Infrastructure／Application／Domain、shared Application／Infrastructure |
| shared Domain / Application / Infrastructure | Domainはshared Domainのみ、Applicationはshared Applicationのみ、Infrastructureはshared Application／Infrastructureのみ |
| 共通GraphQL | 共通GraphQL、各Context Presentation、`shared/application/authentication`（型・Port、credential handleを作る`SessionCredential`）。handleを開く`openSessionCredential`は呼ばない。共有Infrastructure、認証HTTP Presentation、Context Application／Domain／Infrastructureを直接参照しない |
| 認証HTTP | 同じ認証HTTP Presentationと`shared/application/authentication`だけ。具体SDK/pg/cryptoと業務Contextへ依存しない |
| `dev/` | 専用開発Composition。分類済みProduction Moduleと開発Moduleを組み立て、Testへの参照を禁止する。ProductionからのImportも禁止する |
| `app.ts` / `main.ts` / `http-server-lifecycle.ts` | 分類済みのProduction Moduleを組み立てる入口。ProductionからTest/開発Moduleへの参照禁止は適用される |

外部Moduleの許可は上段のLayer RuleとArchitecture Testに従う。特にGoogle SDKは指定Verifierの本体参照だけ、共有基盤からの`pg`本体は認証postgres配下だけを許可する。接続PeerのIP解析用`node:net`はHTTP共有Rate Adapterの正確なPathだけに追加許可する。生成型を参照できることは、共通Resolver実装への逆依存を許可する意味ではない。

### 公開段階・不整合の確認と更新契機

現行[SDL](../../apps/api/schema.graphql)の公開GraphQL Operationは次の16件である。契約は[Operation catalog](../api/graphql-contracts.md)に従う。

| Operation | 能力を注入する構成 |
| --- | --- |
| `Query.apiStatus` | 不要（認証なしの状態確認） |
| `Query.myGroups`、`Query.group`、`Query.myRecipientCode`、`Query.myPendingInvitations`、`Mutation.createGroup`、`Mutation.issueRecipientCode`、`Mutation.revokeRecipientCode`、`Mutation.createInvitationFromRecipientCode`、`Mutation.acceptInvitation`、`Mutation.cancelInvitation`、`Mutation.registerExpense`、`Query.groupExpenses`、`Mutation.correctExpense`、`Mutation.cancelExpense`、`Query.groupExpense` | 開発Composition（`dev:auth`）だけ |

`apiStatus`以外は認証付きで、能力を注入したCompositionだけで実行できる。通常mainでは照合先のOriginがないので、MutationとOrigin付きのRequestは実行前の403（`REQUEST_REJECTED`）、OriginのないQueryは`SERVICE_UNAVAILABLE`で封鎖される。Group／支出／精算の内部Domain、Group Applicationや保存Adapter、共有認証の存在だけでは、公開業務機能の完成や本人性・認可の本番接続を意味しない。

Architecture Testは、Productionと独立した開発CompositionのTypeScript配置分類と静的なImport／Export／require／dynamic importを解析し、Layer逆転・Context横断・解決不能参照・ProductionからTestへの依存・解析不能な動的Import・限定した外部依存の違反を検出する。Test ModuleとGraphQL生成Module自体はProduction走査から除外する。この結果は責務の意味的妥当性、業務Rule、全Layerの完成、実際のDI／公開経路、認証安全性・本番運用の保証ではない。

具体Port・保存契約や本番Provider／業務HTTP接続の未決Decisionは[設計Gate](../product/design-gates.md)に従う。新しい配置不整合や別の修正候補が見つかった場合は、根拠・既存Taskとの重複・必要Decisionを別Planningで確認する。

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

## 招待コードの保存と消費

[設計契約](../security/invitation-code-lifecycle.md)と[詳細設計ADR](../adr/invitation-code-lifecycle-and-protected-storage.md)に従い、共有認証がコードRecord、GMがInvitationとoperationを所有する。両者は、専用本人性leaseへGMがquery限定で参加し、1つのcommitで確定する。`withSession`と`GroupRepository`を順番に呼んでも原子性は成立しない。

共有認証からGMへのimport、GMから認証TableへのSQL依存、Applicationへの`pg`／crypto露出を加えない。公開GraphQLの契約は[招待の公開契約ADR](../adr/recipient-invitation-public-contract.md)、開発環境への接続は[招待の開発Composition ADR](../adr/development-composition-recipient-invitation.md)に従う。清掃・Restoreの接続、本番Provider、Production有効化は別Gateである。
