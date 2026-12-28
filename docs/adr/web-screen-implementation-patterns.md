# Webの画面実装パターンと共通化の時機

- Status: Accepted
- Owner: Project Owner（takeshi-arihori）
- 承認日: 2026-11-29（論点1〜6）、2026-11-30（結果不明の間のCancel）
- Decision Check: 方針変更あり（Webの画面実装パターンを新しく定める）
- 承認記録: [Issue #342の2026-11-29 Comment](https://github.com/takeshi-arihori/kakei_app/issues/342#issuecomment-7264776348)（Owner会話承認「推奨案をすべて採用する」、論点1A〜6A）、[同2026-11-30 Comment](https://github.com/takeshi-arihori/kakei_app/issues/342#issuecomment-7264776642)（Owner会話承認、結果不明の間のCancelの扱い）。親Agentによる会話証跡の転記であり、Owner本人のGitHub操作は主張しない。D3 Planning Reviewは[pass](https://github.com/takeshi-arihori/kakei_app/issues/342#issuecomment-7264776925)
- 関係: Supplements [Group Commandの本人性・認可・再試行](group-management-command-authorization.md)（#36）、[業務GraphQLの認証・CSRF・公開Errorの境界](business-graphql-authentication-boundary.md)（#304）§1・§4・§5、[Group作成と自分のGroup一覧の公開契約](group-create-and-my-group-list-contract.md)（#305）§1・§5。これらの契約は変えず、Webの画面側でどう守るかを定める。#304 §3のOrigin・Header・CSRFと、[認証HTTP境界](../security/authentication-http-boundary.md)の`/auth/session`の契約も変えない
- Amended By: [手入力支出の登録と一覧の公開契約](manual-expense-public-contract.md)（#380。規約4: 支出の登録では、結果不明の間にCancelを出さない〔2026-12-25〕。結果不明の間は、未認証でもログイン画面へ移さず画面に留まる〔2026-12-28、#391〕）
- 実装: [#343](https://github.com/takeshi-arihori/kakei_app/issues/343)（[フロントエンドの責務](../engineering/frontend.md)へパターンと共通化の時機を定める。このADRを同梱する）
- 参照: [Group概要の読取とOwnerによる招待の確認・取消の公開契約](group-overview-and-owner-invitation-cancel-contract.md)（#331、2026-12-13）は§14で、このADRのReview Trigger「2つ目のMutationを実装するとき」を招待取消（#362）について見直し、規約4をそのまま適用して規約を変えないと結論した。規約5（Form Model）の適合は、Ownerのコード入力dialog（#340）の着手時に確かめる

## Context

- Webの画面実装パターンが`frontend.md`に書かれていない。認証（`apps/web/src/features/authentication/`）とGroups（`apps/web/src/features/groups/`、`apps/web/app/groups/`）の2 Featureには、実装から自然にできたパターンがある。画面を持たないControllerを`useSyncExternalStore`で購読し、表示だけのViewへ状態を渡し、組立役が本物の`fetch`・乱数・Routerを渡す形である。
- 組立役の置き場所が揃っていない。Groupsは`apps/web/app/groups/create-group-section.tsx`で組み立て、認証は`apps/web/src/features/authentication/authentication-panel.tsx`の中で組み立てている。
- 次のFeature（Expense記録、精算）でそれぞれ作り直すと、Mutationの冪等性、二重送信防止、Error分類の扱いがFeatureごとにばらつく。
- 冪等Mutationを実装しているのはGroup作成だけである。認証は`/auth/*`のHTTP 4APIで、流れが違う。GraphQL応答の読取りとServer間送信は、Groups Featureの中だけで使っている。
- 関係する現行Rule・Decision:
  - `frontend.md`: 「`app/`: Route、Layout、Server Component、画面組立」「Page固有UIは早期に抽象化せず、2箇所以上の実利用から共通化を判断する」「複数Featureで意味と変更理由が同じUI・基盤だけを`shared`へ置く」「Atomic DesignはDesign Systemの思考方法に限定し、アプリ全体のFolder Architectureへ使わない」「Network Error: 入力保持、同一Key再送、Cancel」
  - #36: 入力を変えて送り直すなら新しいoperationId、結果不明は同じoperationで照合する。
  - #304: §1 結果不明は同じoperationIdの再送で収束させる。§3 Origin・Header・CSRF。§4 MutationはBrowserから同一Originの`/graphql`へ送り、Server Actionsを使わない。§5 業務GraphQLの未認証はHTTP 200＋`AUTHENTICATION_REQUIRED`。
  - 認証HTTP境界: `/auth/session`の未認証はHTTP 401＋`AUTHENTICATION_REQUIRED`。
  - #305: §1 Group作成の入力・再送・結果。§5 画面のRoute。Consequencesの残Risk: 結果不明のまま再読込したときのGroupの重複作成を、一覧で確認できるので許容する。
- Atomic Designの規定はRepositoryの最初のCommitからあり、理由の記録がない。

## Decision

### 1. 定める場所

`frontend.md`に「画面実装のパターン」の節を設け、決定はこのAccepted ADRとして残す。このADRは`frontend.md`を変えるTask（#343）のPRへ同梱し、ADRだけのPRは作らない。

### 2. 操作状態の持ち方

- 画面を持たないController＋`useSyncExternalStore`＋表示だけのView＋組立役を標準にする。
- 新しいControllerは、状態遷移を純関数`transition(state, event) → state`と薄いStoreに分ける。理由: Reactなしで状態遷移をTestでき、依存を差し替えられる。
- 適用範囲は新しいFeatureと新しいControllerとする。既存の認証ControllerとGroup作成Controllerの状態遷移は書き直さない。状態遷移を持たない購読部分の共通化は[#344](https://github.com/takeshi-arihori/kakei_app/issues/344)で扱う。

### 3. 組立役の置き場所

- 組立役はRoute側の`app/`配下に置く。理由: `frontend.md`の「`app/`: 画面組立」に合う。
- 既存の認証Panel（`apps/web/src/features/authentication/authentication-panel.tsx`）の組立は、次に変更する機会に`app/`へ移す。そのとき[Googleログイン画面の契約](../security/google-authentication-ui.md)（`features/authentication`が局所ControllerとClient Viewを所有する）を同期する。

### 4. 冪等Mutationの規約

- 操作IDは1回の意図ごとに作り、memoryだけで持つ。成功と確定Errorで捨てる。
- 結果不明なら同じIDで再送する。結果不明の間は入力を固定し、同じIDの再送で結果を確定させてから編集を受け付ける。
- 結果不明の間に利用者がCancelを選んだら、意図の放棄として操作IDを捨て、入力は残したまま編集できるようにする。そのとき「すでに作成されている可能性がある」と表示し、一覧での確認を促す。重複作成のRiskは、#305がConsequencesの残Riskとして再読込で許容したものと同じとして受け入れる。
- 結果が確定した後に入力が変われば新しいIDにする。
- 送信中と移動中は送らない。
- 未認証（業務GraphQLのHTTP 200＋`AUTHENTICATION_REQUIRED`、または`/auth/session`のHTTP 401＋`AUTHENTICATION_REQUIRED`）ならログイン画面へ移し、戻り先は付けない。
- 共通部品は2つ目のMutationを実装するときに抽出する。

### 5. Form Model

- 入力値・Touched・項目ごとのErrorはControllerが持つ。
- 検証は`features/<feature>/schemas/`の純関数にする。
- Server Error codeから入力項目への対応表はFeatureに置き、対応が分からないErrorは要約に出す。
- Form Libraryは使わない。

### 6. Atomic Design

アプリ全体のFolder構成に使わない規定を維持し、理由を`frontend.md`へ書き足す。Design Systemの中（`shared/ui/primitives`・`composites`）で段階を分けることは妨げない。元の規定に理由の記録はなく、同じ節の他のRuleとの関係から次の理由を採る。

- アプリ全体を部品の大きさでDirectoryに分けると、1つのFeatureの変更が複数のDirectoryに散らばる。
- 何をどの段階にするかの判断が人によってぶれる。
- 業務固有の部品（例: Split Allocationの入力）がどの段階にも当てはまらない。
- 共通化を早めやすく、「Page固有UIは早期に抽象化しない」と逆に働く。

## Alternatives

| 論点 | 不採用案 | 理由 |
| --- | --- | --- |
| 1 | ADRなしでdocsだけを変える | [Definition of Ready](../engineering/scrum-working-agreement.md)の「方針変更あり・不明ならOwnerがAcceptedにしたADRへ追跡できること」を満たさない |
| 2 | Reactの`useReducer`・`useActionState`に寄せる | Reactなしで状態遷移をTestできなくなる。`useActionState`はServer Actionsと混同しやすい（#304 §4） |
| 2 | 外部の状態管理Libraryを使う | 依存追加が要り、扱うのは局所状態だけなので不要 |
| 3 | 組立役を`features/`の中に置く | `frontend.md`のFolder責務と食い違う |
| 4 | 今すぐ冪等Mutationの共通部品を作る | 実利用が1つで、`frontend.md`の共通化Ruleに反する |
| 4 | 結果不明の後の入力変更を許し、旧IDで照合してから新IDにする | Controllerの状態が増える |
| 4 | 結果不明の間はCancelを置かない | `frontend.md`のCancelの記述と食い違う |
| 5 | Form Libraryを使う | 依存追加が要る。今の規模では不要 |
| 6 | 規定を削除する | Decision 6に挙げた問題が残る |

## Consequences

- `frontend.md`に「画面実装のパターン」の節ができ、次のFeatureの実装者は、操作状態の置き場所、組立、冪等Mutation、Form、共通化の時機を同じ文書で決められる。
- GraphQL応答の読取りとServer間送信を`shared/graphql`へ移すかは、業務GraphQLを使う2つ目のFeatureを実装するときに、`frontend.md`の共通化Ruleで判断する。
- 既存の認証ControllerとGroup作成Controllerは、状態遷移を純関数に分けないまま残る。認証Panelの組立も、次に変更する機会まで`features/`の中に残る。
- 規約4・5は、次のFeature（Expense記録など）を実装するまで、実際の画面では確かめられない。

残Risk:

- 結果不明の間にCancelすると、すでに作成されていた場合に同じ意図の作成が重複しうる。#305が再読込で許容したRiskと同じとして受け入れ、一覧で確認できることを前提にする。

## Implementation

- #343: `frontend.md`に「画面実装のパターン」の節（Decision 2〜5と共通化の時機）を追加し、Atomic Designの規定に理由を書き足す。Folder図の`apps/web/src/app/`を実際の配置`apps/web/app/`に合わせる（根拠: [MVP Webの入口と共通App shell](../product/mvp-web-app-shell.md)、#150）。このADRを[ADR一覧](README.md)へ載せる。
- Codeは変更しない。

## Review Trigger

- Expense記録など2つ目のMutationを実装するとき。または規約4・5が実際の画面で成り立たないと分かったとき。
- 特に、結果不明の間のCancelで受け入れる重複作成のRiskは、Group作成を前提にしている。金額を記録するMutationでは重複の影響が大きいので、そのMutationを実装するときにこのRiskを受け入れるかを改めて判断する。
