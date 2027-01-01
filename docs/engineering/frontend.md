# フロントエンドの責務

## 境界

Frontendは業務を「表示・入力・操作」する境界であり、業務判断の正本ではない。

Frontendが担当する:

- Route、Layout、Navigation、Server Component、画面組立
- GraphQL Query／Mutationの実行と生成型の利用
- Form入力、即時Feedback、表示用Formatting、局所UI状態
- Loading、Empty、Error、Conflict、Successの表現
- Responsive、Accessibility、Keyboard、Focus、Browser履歴
- Mutationの二重操作防止と、通信失敗時の同一Idempotency Key再送

Frontendが担当しない:

- Domain Invariant、認可の最終判断、DB Access
- Split Allocation、Participant Balance、Payment Instruction、月次Category集計の正本計算
- SessionやTokenの独自保存・発行
- DBの行型、Backend Aggregate、Backend Domain Serviceの共有
- GraphQL Response型の手書き

Client側で同じRuleを入力支援として計算する場合も、Server側を正本とし、結果不一致を扱えるUIにする。

## Folder責務

```text
apps/web/
  app/                         Route、Layout、Server Component、画面組立
  src/
    features/
      groups/                  components、graphql、hooks、schemas
      expenses/
      settlements/
      receipts/
    shared/
      ui/
        primitives/            Button、Input、Dialog
        composites/            MoneyInput、MemberSelector
      graphql/
      lib/
```

Routeは`apps/web/app/`に置く（[MVP Webの入口と共通App shell](../product/mvp-web-app-shell.md)）。Feature名は責務例であり、TaskのBounded ContextやAggregateを先に確定するものではない。

- Domain固有UIとOperationは該当Featureへ置く。
- 複数Featureで意味と変更理由が同じUI・基盤だけを`shared`へ置く。
- Atomic DesignはDesign Systemの思考方法に限定し、アプリ全体のFolder Architectureへ使わない。Design Systemの中（`shared/ui/primitives`・`composites`）で段階を分けることは妨げない。アプリ全体に使わない理由は次のとおり。
  - アプリ全体を部品の大きさでDirectoryに分けると、1つのFeatureの変更が複数のDirectoryに散らばる。
  - 何をどの段階にするかの判断が人によってぶれる。
  - 業務固有の部品（例: Split Allocationの入力）がどの段階にも当てはまらない。
  - 共通化を早めやすく、「Page固有UIは早期に抽象化しない」と逆に働く。
- Page固有UIは早期に抽象化せず、2箇所以上の実利用から共通化を判断する。

## サーバー／クライアントコンポーネント

- Data Fetchと静的な画面組立はServer Componentを基本とする。
- 入力、Browser API、Event Handler、局所状態が必要な最小境界だけ`use client`にする。
- Client Component化をData Fetchの既定手段にしない。
- Server専用ModuleをClient Bundleへ到達させない。
- 業務GraphQLは、Server ComponentからはQueryだけをAPIへServer間で送る（受信RequestのSession Cookie 1つだけを転送し、`X-Kakei-Request: 1`を付け、Originを付けない、no-store）。MutationはBrowserから同一Originの`/graphql`転送経由で送り、`X-CSRF-Token`を付ける。Server Actionsを業務Mutationに使わない（[業務GraphQLの認証境界ADR](../adr/business-graphql-authentication-boundary.md)）。
- Next.jsのAPIやConventionは`node_modules/next/dist/docs/`の該当Versionを確認する。`next dev`が`AGENTS.md`へ管理Blockを書く機能（`agentRules`、`experimental.agentUpgrade`）は`next.config.ts`で無効にする。開発ルールの正本を外部Toolに書き換えさせないためで、更新の通知は[依存更新のBot PR](delivery-workflow.md#依存更新のbot-pr)で受け取る。

## 状態設計

状態を混在させない。

- Server State: GraphQLから取得した正本・Cache
- Form State: 入力、Touched、Validation、Submitting
- URL State: Filter、Sort、Page、選択状態のうち共有・復元すべきもの
- Local UI State: Dialog、Tab、展開状態など局所的なもの

一覧条件はURL Queryを正本とし、戻る・進む・共有URLで復元できるようにする。支出の詳細（#434）は、来た一覧の位置もURLに持ち、同じページへ戻す。

一覧とその1件を変える画面の間は、`next/link`ではなく`<a>`で画面全体を読み込み、bfcacheから復元されたら読み直す（支出の一覧・登録・詳細・訂正）。変更の後に、画面側のCacheに残った古い内容を見せないためである。詳細に留まる取消（#435）は、結果が出たら`router.refresh()`でServer Componentの取得をやり直し、画面側で内容を書き換えない。

Server確定前のOptimistic Stateは明確に区別し、Conflict時に最新状態と再入力導線を示す。

## フォーム・更新操作

最低限、次の状態を設計する。

- 初期状態／入力中
- Invalid: 項目直下とPage上部の要約
- Submitting: 二重操作防止
- Success: 完了内容と次のAction
- Conflict: 最新Versionと再確認
- Network Error: 入力保持、同一Key再送、Cancel

金額、`occurredOn`、Category、Participant、Split AllocationのClient Validationは即時Feedbackを目的とする。Server ErrorをField Errorへ安全に対応付け、未知Errorを握り潰さない。

## 画面実装のパターン

Clientで操作する画面は次の形で作る。決定と不採用案は[Webの画面実装パターンと共通化の時機ADR](../adr/web-screen-implementation-patterns.md)に記録している。

### 役割

| 役割 | 置き場所 | 責務 |
| --- | --- | --- |
| Controller | 該当Feature | 画面を持たず、操作状態を持つ。送信、Session確認、乱数、遷移等の依存は外から受け取る。Reactからは`useSyncExternalStore`で購読する |
| View | 該当Feature | 表示だけを行う。状態とCallbackだけを受け取る |
| 組立役 | `app/`配下 | 本物の`fetch`、乱数、Router等をControllerへ渡し、購読した状態とCallbackをViewへ渡す |

- 新しいControllerは、状態遷移を純関数`transition(state, event) → state`と、状態を保持して購読者へ通知する薄いStoreに分ける。Reactなしで状態遷移をTestでき、依存を差し替えられるようにするためである。
- 薄いStoreには`shared/lib/external-store.ts`の`ExternalStore`を使い、Controllerのprivate Fieldに置く。`ExternalStore`は`useSyncExternalStore`へ渡す`subscribe`・`getSnapshot`・`getServerSnapshot`と状態の置換・通知だけを受け持ち、状態遷移は持たない。既存の認証ControllerとGroup作成Controllerも、購読部分はこれを使う。
- この形は新しいFeatureと新しいControllerに適用する。既存の認証Controller（`apps/web/src/features/authentication/authentication-controller.ts`）とGroup作成Controller（`apps/web/src/features/groups/group-creation-controller.ts`）の状態遷移は書き直さない。

### 冪等Mutation

[Group Commandの本人性・認可・再試行](../adr/group-management-command-authorization.md)（#36）、[業務GraphQLの認証境界ADR](../adr/business-graphql-authentication-boundary.md) §1・§5、[Group作成と自分のGroup一覧の公開契約](../adr/group-create-and-my-group-list-contract.md) §1・§5、[認証HTTP境界](../security/authentication-http-boundary.md)を、画面側では次のように守る。

- 操作IDは1回の意図ごとに作り、memoryだけで持つ。
- 成功と確定Errorで操作IDを捨てる。
- 結果不明（`SERVICE_UNAVAILABLE`や通信断のように、成功したか分からない失敗）なら同じ操作IDで再送する。結果不明の間は入力を固定し、同じ操作IDの再送で結果を確定させてから編集を受け付ける。
- 結果不明の間に利用者がCancelを選んだら、意図の放棄として操作IDを捨て、入力は残したまま編集できるようにする。そのとき「すでに作成されている可能性がある」と表示し、一覧での確認を促す。このCancelで受け入れる重複作成のRiskは、Group作成を前提に、[Group作成と自分のGroup一覧の公開契約](../adr/group-create-and-my-group-list-contract.md)が再読込で許容したものと同じとしている。金額を記録するMutationでは、このRiskを受け入れるかを改めて判断する。
- 支出の登録（#391）は例外とする（[手入力支出の登録と一覧の公開契約](../adr/manual-expense-public-contract.md) §6）。決めた時点では重複した支出を消せなかったためで、取消（#435）ができた後もこの規約は変えない（[精算前の手入力支出の訂正と取消](../adr/manual-expense-correction-and-cancellation.md) §5）。結果不明の間はCancelを出さず、離れようとしたら警告し、未認証でもログイン画面へ移さない。送るたびに、画面を開いた本人のままかを確かめる。
- 支出の取消（#435）は、版の照合で二重に適用されないので、登録の例外ではなく上の規約に従う。結果不明の間のCancelは「やめて最新を確認する」とし、詳細を読み直して確かめられるようにする。
- 支出の訂正（#436）も取消と同じ規約に従う。競合したときと結果不明のままやめたときは、訂正の画面に留まって最新を読み直し、入力欄を最新の内容に入れ替える。送った内容は、最新と違う項目だけを読むだけの控えとして残し、古い入力を新しい版へそのまま送れないようにする。
- 結果が確定した後に入力が変われば、新しい操作IDにする。
- 送信中と移動中は送らない。
- 未認証なら`shared/lib/login-navigation.ts`の`openLoginDocument`でログイン画面へ全画面遷移し、戻り先は付けない。未認証は、業務GraphQLではHTTP 200＋`AUTHENTICATION_REQUIRED`、`/auth/session`ではHTTP 401＋`AUTHENTICATION_REQUIRED`で判定する。

### Form Model

- 入力値、Touched、項目ごとのErrorはControllerが持つ。
- ServerのHTMLに入力欄を出すFormは、Hydrationが終わるまで入力と送信を無効にする。それより前の入力はControllerへ届かず、画面に見えたまま送信内容から抜け、送信はBrowser既定の画面移動になるためである（例: 支出の登録）。支出の取消のように、確認を開くだけのボタンも、押して何も起きない間は無効にする。
- 検証は`features/<feature>/schemas/`の純関数にする。
- Server Error codeから入力項目への対応表はFeatureに置く。対応が分からないErrorは項目に割り当てず、Page上部の要約に出す。
- Form Libraryは使わない。

### 共通化の時機

[Folder責務](#folder責務)の共通化Ruleを、次の対象に当てはめる。

| 対象 | 今の利用 | 共通化する時機 |
| --- | --- | --- |
| 冪等Mutationの共通部品 | Group作成、招待取消、Ownerのコード入力、宛先本人の受諾、支出の登録・訂正・取消（#339の招待コードの発行・取消は`operationId`を持たないので数えない） | 2つ目のMutationになる#362で、操作IDの寿命だけを`shared/lib/operation-id.ts`の`OperationId`へ抽出した。いつ破棄するか、結果不明の間の入力の固定、表示と文言は、各Controllerが上の規約に従って決める |
| 業務GraphQLの応答の読取り・Browserからの同一Origin送信・Server間送信 | Groups、Invitations、Expenses | #339で`shared/graphql`の`business-graphql-response.ts`・`business-graphql-browser.ts`・`business-graphql-server.ts`へ移した。公開Error codeの分類表と成功時の`data`の検査は、各Featureが持つ |
| CSRF Tokenの取得からMutationの送信まで | 招待取消、Ownerのコード入力、宛先本人の受諾、支出の登録・訂正・取消 | GroupsとInvitationsの2つのFeatureで使う#341で、`features/authentication/session-mutation.ts`の`sendWithSession`へ移した。Mutationを送る前に止まった理由（未認証、Session確認の障害、上限超過）だけを共通にし、案内は各Controllerが決める |
| 招待の照合番号、modal `<dialog>`、画面の時刻表示 | GroupsとInvitations。時刻表示はExpensesの一覧（#390）と詳細（#434）、modal `<dialog>`は支出の取消（#435）でも使う | #341で`shared/lib/invitation-reference-number.ts`、`shared/ui/primitives`の`modal-dialog.tsx`・`time.tsx`へ移した。Focusの戻し先と確認の内容は、各Featureが持つ |

## アクセシビリティ・利用体験

- WCAG 2.2 AAを目標とする。
- Placeholderだけに依存せず、入力へ可視Labelを付ける。
- Focus順、Focus Ring、DialogのFocus Trapと復帰先を維持する。
- 色だけで収支、Warning、Errorを区別しない。
- 44px相当のTouch Target、200% Zoom、Reduced Motionを確認する。
- 破壊的操作は影響、復元可否、猶予、再認証要否を実行前に示す。
- Group Role、端数の割当先、Participant Balance、Payment Instructionの導出根拠を文字でも確認できるようにする。

## コンポーネントテスト

- PrimitiveとCompositeは主要な表示・Keyboard・Accessibilityを検証する。
- Domain WidgetはDefault、Loading、Empty、Error、Validation、Conflict、Mobileを必要に応じてStory化する。
- GraphQLはStorybookでMSW Mockし、実Backendや実Dataへ依存させない。
- Route全体の主要利用経路はPlaywright、Domain RuleはBackend Testで検証する。

## 参照元

- [ユーザージャーニー・ユースケース](../product/current-model.md)
- [03. UX・情報設計](../product/current-model.md)
- [ドメイン設計](../product/current-model.md)
- [未確定事項・Documentation Conflict](../product/design-gates.md)
