# 未確定・未移行Gate

GitHubへの管理先変更は、業務設計の承認や旧情報の全件移行を意味しない。根拠が不足する機能TaskはProjectのBlocked=Yesとし、Issueに不足、影響、解消条件を記録する。Notionへアクセスして補わない。

## 採用済み方針と残る設計Gate

[ADR #24](../adr/shared-expense-domain-boundaries.md)は2026-09-06に案Aを条件付きAcceptedとした。3 Context（Group Management、Expense Recording、Settlement）、MVP Modular Monolith、State model＋必要な不変業務履歴、Command／Query責務分離を採用する。全面Event Sourcingと別Store／非同期Projectionは初期採用しない。

- Group Managementの最初のData Owner、Aggregate、Repository Port、内部Command認可は後続ADR #35／#36で条件付きAcceptedとなった。Group終了のContext間Portは[ADR #73](../adr/group-close-consistency-and-retention-boundary.md)でAcceptedとなった。[ADR #152](../adr/expense-settlement-consistency-boundary.md)でER個別Group Expense Root、Settlement Case Rootと不変Revision、予約／精算更新の同期原子的commitを2026-10-01に採用した。[ADR #170](../adr/receipt-category-consistency-boundary.md)で2026-10-02にER Receipt Root／個別Category Rootと1Bundle・対応Expense登録の原子性を採用した。手入力支出の登録と参照の具体Port／lock順／冪等キー・結果、保護する項目、Context間認可は、[支出登録の整合性と保護保存のADR](../adr/expense-registration-consistency-and-protection.md)で2026-12-25に採用した。その訂正・取消の分は、[精算前の手入力支出の訂正と取消のADR](../adr/manual-expense-correction-and-cancellation.md)で2026-12-29に採用した。精算の申請・承認・却下・取り下げの分は、[精算の申請と承認のADR](../adr/settlement-request-and-approval.md)で2027-01-02に採用した。支払・取消・再申請、Receipt、close fenceの具体Port／lock順／冪等キー・結果、保護Record kind／Schema、Context間認可は未決または未実装。
- Invitation lifecycleと再参加Participant寿命はADR #52でAcceptedとなった。Invitation／冪等記録の保存保護、Retention、BackupのDecisionはADR #55でAccepted済みであり、S1〜S3と#42／#94〜#97で段階的に実装・検証する。[ADR #203](../adr/google-login-and-registered-recipient-invitation.md)でGoogle Provider・招待相手の事前登録・コード共有方式を採用した。Persistence、本人性の実接続・Session・コードLifecycle／保存、Context間認可、Projectionの未決部分は必要な後続Decisionを経て確定する。
- 条件C1は2026-09-20に充足した。[保護・保持Decision](../adr/snapshot-revision-security-and-retention.md)のOwner Accepted、[正式Security Review pass](https://github.com/takeshi-arihori/kakei_app/issues/55#issuecomment-5748185586)、[PR #70](https://github.com/takeshi-arihori/kakei_app/pull/70)のdevelop統合（merge commit `d0546e46c614d4c081bb2adfd59da27cce9f70af`）を証拠とする。
- C1充足だけではPersistence TaskをReadyにしない。S0〜S3、[ADR #85](../adr/group-operation-locator-and-group-id-contract.md)と[ADR #102](../adr/close-intent-id-retention-boundary.md)のRepository同期、#86のApplication／Domain契約整合、#42のv2 Migration／PostgreSQL CIはDoneである。CloseIntent registryのDB強制一意性はGroup存続中と削除後1年のcleanup commitまでとし、期限後はCSPRNG UUIDv4の実用上一意性へ移る。読取・再送 #94は#42完了後の個別Ready評価を通過した。状態writer #95、公開commit #96、固定版認可lock #97は各依存完了後に個別Ready評価する。最新StatusはGitHub Projectを正本とする。実Context fence／Receipt配送、Key Provider、Audit Store、Retention／Backup Gateが揃うまで本番へwireしない。

[設計比較](../domain/shared-expense-design-boundaries.md)に残る候補を一括採用しない。条件に依存しない3 Contextの可視化や設計調査は、別TaskのReady評価を経て進められる。既存のHono／Next.js責務分離、JPY整数、機密平文禁止は維持する。

## 今回の移行範囲

現在の[業務モデル](current-model.md)は公開済みRepositoryの引き継ぎ記録を、取得済みの現行Scope/業務Ruleと照合して整理した。架空のActor・金額例を維持し、古い個人識別用の呼称、旧参照先、解消済み事項を未確定とする記述を除いた。業務判断の追加はしていない。

旧情報の分類は129対象中、公開可28・要編集77・非公開0・除外24・未分類0。取得不能だった非現行Source4件を別途除外すると133対象、除外28。必要な現行非公開情報は検出していない。この分類は全件移行や今後の公開を自動承認するものではない。

| 未移行範囲                                  | 現在の扱い・再開条件                                                                                                                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 旧Project/Epic/Taskの全履歴・Relations      | 全件移行はしない。次に選択する成果をGitHub Issueへ明示し、依存とOwner承認を確認する                                                                                         |
| 旧ADR本文（14/20の関係要約以外）            | 現行不変条件を維持。詳細に依存する変更はGitHub上でADRを整えてOwner承認を得る                                                                                                |
| 旧UX、画面、API、Security、運用仕様の詳細   | current-modelと既存公開Repoだけで確定しない。対象Taskに必要な仕様をGitHubへ整理し、未決Decisionを分離する                                                                   |
| 要編集77件の旧本文・メタデータ              | 公開へ生コピーしない。今回の一般運用文書とは区別する                                                                                                                        |
| 既存draw.ioのメタデータ・一部割合例の不整合 | Ownerの検討用入力として保持し、正本や新仕様の根拠にしない。AIは変更または自動変換せず、採用が明示された内容だけを関連IssueまたはADRと`docs/diagrams/*.mermaid.md`へ反映する |
| 旧Source404の4件                            | 非現行の監査上の欠損。復元済みと主張しない。新しいDecisionの根拠にしない                                                                                                    |

旧管理先の再構築待ちというDC-003/005は、今回のGitHub入口・Field検証で管理先の部分を置き換える。旧Taskの依存や業務上の未決をまとめて解消したことにはしない。

## 認証Lifecycleの追補（2026-10-11）

[認証ADR](../adr/google-login-actor-session.md)はOwner会話承認により、初回Googleログインでの内部Actor登録、Browser／nonce／CSRFへ束縛した5分の一回限り試行、Server保存型Session（最長7日・無操作24時間）、現在SessionのLogout、同一OriginのCookie方式、認証用Dataの保持方針をAcceptedとした。これは上段に記録したADR #203時点の未決事項の部分解消である。

[内部Lifecycle契約](../security/google-authentication-lifecycle.md)は共有Application／Portの最初の実装境界を定める。設計承認・Fake境界のUnit成功はDB・公開認証・Google画面の完成ではない。認証用Envelope／鍵Namespace／Nonce・Rotation、Identity一意性の実保存、durable Audit／Rate limit、認証Dataの清掃・退会と未完了責務・Backup Restore、HTTP Origin／CSRF／Cookie／Proxy、開発CompositionとProduction有効化は、[後続作業](../security/google-login-session-proposal.md)の個別設計・Ready評価・独立Security Reviewを要する。既存ADR #55の業務Data用Production Gateを緩和しない。

## 公開前Gate

公開対象ごとに機械検査と手動Reviewを行う。Secret、PII、実在金融情報、内部Security情報、未分類・要編集の内容を公開しない。必要な現行非公開情報が新たに見つかった場合はOwnerへPrivate保管先を確認する。新規仕様を一般論から捏造しない。

## Group Management初回境界

[設計分析](../domain/group-management-first-boundary.md)、[整合性境界Decision](../adr/group-management-consistency-boundary.md)、[認可Decision](../adr/group-management-command-authorization.md)、[招待・再参加Decision](../adr/group-invitation-and-rejoin.md)、[Group終了Decision](../adr/group-close-consistency-and-retention-boundary.md)、[CloseIntentId保持Decision](../adr/close-intent-id-retention-boundary.md)、[operation locator／Group ID Decision](../adr/group-operation-locator-and-group-id-contract.md)へ具体化した。S0〜S3、#86、#42はDone。#94は読取Adapterとして個別Ready評価を通過し、#95〜#97は依存順に個別Ready評価する。#96はADR #102 Repository同期後に個別Ready評価する。Google Provider・登録済み宛先へのコード共有招待は[ADR #203](../adr/google-login-and-registered-recipient-invitation.md)で選択済みである。本人性の実接続・Session・コードLifecycle／保存、実Context fence／Receipt配送は未決または未実装であり、Production Key Provider／Audit Store／Retention Checkpoint／Backup／Deployment Gateも未実装である。


## A2認証保存設計の追補（2026-10-11）

PR #211はdevelopへ統合済みであり、認証Application／Store Portだけが実装済みである。[A2 ADR](../adr/authentication-protected-storage.md)と[詳細仕様](../security/authentication-protected-storage.md)は2026-10-11のOwner会話承認「はい。」と独立Security Review passによりAccepted。認証専用Schema、Envelope／用途別Digest、鍵更新中のActor一意性、同Transaction Audit、期限後清掃、復旧時全Session破棄・削除Identity復活防止を定める案である。Owner承認・独立Security Review・A2統合後、Schema → 暗号部品 → Store → 清掃／復旧境界 → HTTP → Google画面の順に個別Ready評価する。Production Provider／退会業務／Proxy／Rate limit／外部Checkpoint・Witness等のGateを残し、A2や画面完成から本番利用可能と判断しない。

A2は[正式Task #213](https://github.com/takeshi-arihori/kakei_app/issues/213)、詳細Decisionは[ADR #212](https://github.com/takeshi-arihori/kakei_app/issues/212)。後続は[Schema #214](https://github.com/takeshi-arihori/kakei_app/issues/214) → [暗号部品 #215](https://github.com/takeshi-arihori/kakei_app/issues/215) → [Store #216](https://github.com/takeshi-arihori/kakei_app/issues/216) → [清掃／復旧 #217](https://github.com/takeshi-arihori/kakei_app/issues/217) → [API #218](https://github.com/takeshi-arihori/kakei_app/issues/218) → [画面 #219](https://github.com/takeshi-arihori/kakei_app/issues/219)。Owner承認・Security pass・先行mergeと各Taskの未決設計を解消してから個別Ready評価する。


## Googleログイン・登録済み宛先招待の解決範囲（2026-10-08）

[ADR #203](../adr/google-login-and-registered-recipient-invitation.md)のOwner承認対象はGoogleのみのsocial login、招待相手の事前登録、宛先本人が表示・共有する一回限りのコードを現在Ownerが入力し本人がアプリ内で受諾する経路だけである。アプリの招待メール配送は採用しない。コードは宛先指定のための手段であり、既存Invitationの本人束縛・7日期限・枠予約なし・受諾時再検証・新Participant・共通原子的commit／再送を変更しない。

[Task #204](https://github.com/takeshi-arihori/kakei_app/issues/204)のAccepted記録は[PR #205](https://github.com/takeshi-arihori/kakei_app/pull/205)でdevelopへ統合済み。[Task #207](https://github.com/takeshi-arihori/kakei_app/issues/207)は承認済み固定版SDKでGoogle IDトークン検証Port／Adapterだけを実装する（[技術契約](../security/google-id-token-verification.md)）。署名・issuer・Server設定audience・厳格なUTC期限・Server期待nonceを検証し、最小外部識別子だけを返す。ログイン試行nonceの発行／原子的消費・Actor対応・Session、コードの期限／再発行／取消・保護保存・原子消費、公開API／CSRF／CORS／Error・画面は後続設計・実装Gateである。nonce一致を再送防止やCSRF完成とは解釈しない。コード自体の期限をInvitationの7日から推測しない。各Taskを個別Ready評価し、ADR #55のKey Provider／Audit／Retention／Backup／Production接続Gateを維持する。

## 支出・精算の純Domain実装境界

[ADR #152](../adr/expense-settlement-consistency-boundary.md)の承認に基づき、[Task #154](https://github.com/takeshi-arihori/kakei_app/issues/154)は手入力支出の登録時固定factsと整数配賦の内部Domainを個別Ready評価した。現在GroupのActive／Actor本人性／Closing fenceは後続Applicationの責務であり、factoryを公開登録Use Caseとして使わない。Case／Port／Persistence／公開APIの後続Taskは具体契約とSecurity・運用Gateを別に満たす。本ADRはReceipt／Categoryや本番認証の採用、本番Protectionの有効化を意味しない。

## 手入力支出の登録と一覧の公開契約（2026-12-25）

[Epic #380](https://github.com/takeshi-arihori/kakei_app/issues/380)の[ADR](../adr/manual-expense-public-contract.md)は2026-12-25のOwner会話承認によりAcceptedである。手入力支出の登録と一覧の公開契約、任意の内容、参加者の表示、閲覧範囲と並び、公開Error、画面の配置を決めた。実装は#381〜#391で行い、公開は開発Compositionに限る。保存、Context間の在籍確認、再送の照合の方式は、[支出登録の整合性と保護保存のADR](../adr/expense-registration-consistency-and-protection.md)で決めた。次のGateは残る。

- 精算前の手入力支出の訂正・取消の権限と対象は、2026-12-29に[精算前の手入力支出の訂正と取消のADR](../adr/manual-expense-correction-and-cancellation.md)で決めた。残るGateは次の節に書く。
- 精算の申請から取り下げまでの支出の固定と解放は、2027-01-02に[精算の申請と承認のADR](../adr/settlement-request-and-approval.md)で決めた。Receipt由来の支出の保存、Expense Recordingのclose fenceとDeletion Portは未決である。close fenceは、Group終了を公開する前に決める。
- 再送照合用の鍵は1世代だけを扱い、版の切替えはfail-closedとする。RotationはProduction Gateで決める。
- 参加者の表示名、退出した本人による支出の参照は、このEpicの対象外とする。
- 支出の登録と一覧のSecurity auditとRate limitは、Production Security GateとProduction Gateで必ず再評価する。

## 精算前の手入力支出の訂正と取消（2026-12-29）

[Epic #424](https://github.com/takeshi-arihori/kakei_app/issues/424)の[精算前の手入力支出の訂正と取消のADR](../adr/manual-expense-correction-and-cancellation.md)は2026-12-29のOwner会話承認によりAcceptedである。操作できる人、直せる項目、履歴、競合と再送、公開契約、保存の方式を決めた。実装は#425〜#436で行い、公開は開発Compositionに限る。次のGateは残る。

- **精算を公開する前の必須条件**: 訂正と取消へ、同じTransactionで精算中かを確かめる条件を足す。条件と、取り下げで未精算に戻った後の扱いは、2027-01-02に[精算の申請と承認のADR](../adr/settlement-request-and-approval.md)で決めた。Domainの条件は#453で足し（[契約](../domain/expense-settlement-state-contract.md)）、保存形式は#455で足した。残りの実装（#456）が済むまでは、保存済みの支出をすべて精算前とみなす。
- 取り消した支出を、Group終了の判定、月次集計、CSVでどう扱うかは未決である。それぞれを公開する前に決める。
- 訂正・取消・詳細のSecurity auditとRate limitは、Production Gateで必ず再評価する。

## 精算の申請と承認（2027-01-02）

[Epic #451](https://github.com/takeshi-arihori/kakei_app/issues/451)の[精算の申請と承認のADR](../adr/settlement-request-and-approval.md)は2027-01-02のOwner会話承認によりAcceptedである。支出の選択、承認・却下・取り下げ、見える範囲、件数と回数の上限、確定の手順、保存、公開契約を決めた。実装は#452〜#469で行い、公開は開発Compositionに限る。次のGateは残る。

- **退出を公開する前の必須条件**: 退出した人・再参加した人の精算の参照と承認を決める。関係者が4人を超える場合の送金案の計算時間も、そのとき確かめる。
- 支払の記録、却下後に同じ精算を直して再申請すること、支払開始前の取消は未決である。それまで、全員が承認した精算は終わらせられず、対象の支出も固定されたままになる。
- 精算のclose fenceとDeletion Portは未決である。Group終了を公開する前に決める。
- **Productionで有効にする前の必須条件**: 精算の参照と操作のSecurity audit（今回は付けない）と、Rate limitを決める。


## Receipt／Category境界の部分解決（2026-10-02）

[ADR #170](../adr/receipt-category-consistency-boundary.md)の承認対象はERのReceipt Root、System標準／Group専用を区別する個別Category Root、1Bundleと対応Expenseの共通原子的commitの3点だけである。System共有標準をGroup専用／Suggestionの削除へ巻き込まず、全Item割当・全Expense登録前の月次非包含を維持する。名称重複・正規化、Suggestion所有／保存、個別編集の影響範囲、確定後画像閲覧、具体Port／認可／再送／保護保存／運用／Projectionは未決または未実装Gateとして残る。純Domain Taskも個別Ready評価を行い、公開Use Caseの完成とは扱わない。


## Receipt Bundle編集・Snapshot固定の解決範囲（2026-10-02）

[ADR #179](../adr/receipt-bundle-edit-and-snapshot-lock.md)はUploaderだけのBundle操作、初Snapshot選択前の所属／payer／割合変更、選択後の永久固定、各既存Expense ID・Participant facts・履歴の維持、Rejected後のItem金額／Adjustment／Category訂正維持をAcceptedとする。初回Pair共通commit、段階登録、成功Pair保持、全Item／全Expense登録前の集計除外はADR #170を維持する。

[Task #179](https://github.com/takeshi-arihori/kakei_app/issues/179)の本文承認・文書同期後、Bundle純Domain Taskを個別Planning／Ready評価する。複数Pair編集の実保存atomicity、Snapshot選択との競合裁定、durable初選択lock、同判断点の版／実認可／Group fence、operation-result replay、実月次Projectionは後続Gateのままであり、この承認では実装済みにならない。Category／明細訂正のOwner権限、他Field、手入力Expense、画像閲覧、Suggestion、本番Protection／RetentionのGateを拡張しない。


## Bundle初回登録の純Domain trace（2026-10-03）

[Task #182](https://github.com/takeshi-arihori/kakei_app/issues/182)の[初回登録契約](../domain/receipt-bundle-registration-contract.md)とDomain Testは、Confirmed Itemの非空・一意割当、調整後合計と初回Expense対応、Uploader／版確認、不変履歴、段階登録と全割当完了の内部事実を扱う。実Group所属／本人性、共通atomic commit、durable再送結果、月次Projection、Bundle編集とSnapshot lock、Rejected後訂正の実装はこのSliceに含めない。Accepted Decisionを変更せず、公開API／画面Readyを引き上げない。

## Bundle初Snapshot選択と永久編集Policyの純Domain trace（2026-10-03）

[Task #184](https://github.com/takeshi-arihori/kakei_app/issues/184)の[初選択・永久編集lock契約](../domain/receipt-bundle-snapshot-lock-contract.md)は、Receiptが初回Pairを維持してSource初選択の参照・Actor・UTCを不変値として記録し、以後のItem所属／payer／割合の編集可否を永久に拒否する内部Policyを扱う。Rejected／Withdrawn／Cancelledでも解除しない。Sourceの選択ActorにUploader一致を要求せず、編集PolicyだけをUploader専用とする。実Sourceの初選択確認・選択資格、実編集Command、保存atomicity／CAS／durable lock／再送、本人性／Group fence、Rejected後Item訂正、Projection／API／画面は後続Gateのまま。Accepted Decisionと公開Ready状態を変更しない。

## Bundle payer／Split変更の純Domain trace（2026-10-03）

[Task #186](https://github.com/takeshi-arihori/kakei_app/issues/186)の[payer／Split変更契約](../domain/receipt-bundle-split-change-contract.md)は、Receiptの共通編集Policyを通過した内部factsと対応Expenseの値整合を確認し、同ID・同登録Participant集合／joinOrder・額・購入日・Source・初回事実を維持してpayer／割合／整数負担を変更する。不変履歴とamount訂正履歴を相互に保持し、初選択後はfacts取得を永久拒否する。DTOは認可capabilityではなく、実Source currentness・初選択と編集の原子裁定・Receipt読取版fence＋Expense CAS、本人性／Group fence、durable lock／再送、実Item移動／Rejected後Item訂正、保存／Projection／API／画面は後続Gate。Accepted Decisionと公開Ready状態を変更しない。

## Bundle Item移動の純Domain trace（2026-10-03）

[Task #188](https://github.com/takeshi-arihori/kakei_app/issues/188)の[Item移動・Expense額反映契約](../domain/receipt-bundle-item-movement-contract.md)は、両Bundleの共通永久Policy・一意所属・非空を守り、Item調整値と同Pairを維持して所属を移す。Callerが前後Receipt factsを両Expenseへ束縛し、現在payer／割合・登録集合／joinOrder・初回事実・既存履歴を維持して額・整数負担を再計算する。0円移動でも両履歴を追加する。DTOは認可capabilityではなく、実Source／本人性・Group fence、初選択との同時裁定、Receiptと両Expenseの共通atomic commit／CAS／durable再送、Rejected後Item訂正、保護保存／Projection／API／画面は後続Gate。Accepted Decisionと公開Readyを変更しない。

## 登録済みItem Category訂正の純Domain trace（2026-10-05）

[Task #190](https://github.com/takeshi-arihori/kakei_app/issues/190)の[Category訂正契約](../domain/receipt-item-category-correction-contract.md)は、Uploaderまたは現在Group Ownerが登録済みConfirmed Item一件のCategoryだけを訂正し、同ID・金融値・Bundle対応・初選択・旧Snapshot・全履歴を保持する。対象Itemに対応するExpenseが未選択なら編集可能、初選択後は同判断点の関連CaseがRejectedの場合だけ許可する。他Bundleの状態を対象へ流用せず、所属／payer／割合の永久固定を解除しない。同Categoryでも条件を検証したsameRoot no-op。実Category Active／Group適合・Source現在版／本人性・Closing、訂正と初選択／再申請の保存裁定・CAS／再送、金額／Adjustment訂正、月次Projection／公開API／画面は後続Gate。Accepted Decisionと公開Readyを変更しない。


## 登録済みItem原額訂正とExpense反映の純Domain trace（2026-10-06）

[Task #192](https://github.com/takeshi-arihori/kakei_app/issues/192)の[原額訂正・財務反映契約](../domain/receipt-item-amount-correction-contract.md)は、Uploaderまたは現在Group Ownerが登録済みItem一件の原額を理由付き訂正し、既存Adjustment再配賦で影響する全Bundleの未選択／Rejected条件を検証する。各既存Expense ID・登録集合／payer／割合・初回事実・全履歴と旧精算Revisionを維持して額・負担へ反映する。Bundle永久lockを解除しない。Adjustment自体の編集、Draft／一般編集、実Source・認可／Group fence、全影響Root共通保存／CAS／再送、保護保存／Projection／API／画面は後続Gate。純Domain成功を実保存や公開Readyの証拠にしない。

## 既存Adjustment金額訂正の実装trace（2026-10-06）

[Task #194](https://github.com/takeshi-arihori/kakei_app/issues/194)の[Adjustment金額訂正契約](../domain/receipt-adjustment-amount-correction-contract.md)は、既存一件の額訂正と全再配賦、影響する登録Bundleの未選択／Rejected条件、同Expense IDの額・負担・不変履歴を純Domainで扱う。原額・Category・Pair／初選択永久lock・現在payer／割合・旧精算Snapshot・全既存履歴を維持する。既存の原額／割合／Item移動／手入力訂正も新Adjustment履歴を保持する。追加／削除・種別／適用先変更、Draft／一般編集、実Source・認可／Group fence・原子的保存／再送／保護保存、Projection／API／画面は後続Gate。Accepted本文・承認履歴・公開Ready状態を変更しない。

## Receipt Draft編集の純Domain trace（2026-10-07）

[Task #200](https://github.com/takeshi-arihori/kakei_app/issues/200)の[Draft編集契約](../domain/receipt-draft-edit-contract.md)は、Uploaderだけが確定前の購入日・宣言合計・Item／Adjustment候補を置換し、同Receipt ID・Uploader・Draftと不変前後履歴を維持する。内容・順序が変わる場合だけ版を進め、全条件を満たす同値操作と閲覧で編集時刻を増やさない。未完成候補を自動確定せず、最新期待版の明示確認と既存Validation・全編集履歴を維持する。実本人性・Group／Category Source、保存CAS／再送／保護保存、Draft30日の期限・削除実行、OCR／画像、公開API／画面／Projection、Confirmed／未割当一般編集・Adjustment構造訂正は後続Gate。Accepted本文・承認履歴・公開Ready状態を変更しない。

2026-10-11 Owner会話承認「はい。」によりA2詳細保存設計をAcceptedへ同期した。独立Security Reviewはpass済み。PR #220のdevelop統合、先行Task mergeと個別Ready評価は引き続き必要で、#214〜#219は一括Readyにしない。PRのReady化／Merge・Production有効化は本承認に含まない。

## A4c認証保守の実装境界

#217は[保守仕様](../security/authentication-maintenance.md)の期限清掃、削除Intent Saga、最新Ledger証跡検証、Restore隔離／全Credential破棄／新epoch／Identity鍵・Alias移行を内部PortとPostgreSQL Adapterで実装する。具体外部Providerの耐久性・独立Failure domain・IAM、物理Backup真正性、Traffic／Writer fence、Scheduler／監視配信は[Runbookの本番Capability](../operations/authentication-retention-restore.md)に残す。HTTP／Rate limit／Origin／CSRF／Cookie／Proxyは#218、Googleログイン画面・実API E2Eは#219の個別Ready評価後に実装する。退会受付・未完了責務・Group過去参照保持のDecisionを変更せず、本番へwireしない。

## 認証HTTP・localhost接続の具体化（2026-10-22）

[Task #218](https://github.com/takeshi-arihori/kakei_app/issues/218)は[HTTP ADR](../adr/authentication-http-and-development-boundary.md)と[HTTP契約](../security/authentication-http-boundary.md)へ、4API/同一Origin/Cookie/CSRF/公開Error/共有Rate/使い捨て開発のDecisionを固定した。Owner初回承認とLogin再開始409の追補を保持し、実装後の新規4専門Reviewを経てDraft PRへ進める。通常mainでは認証能力を有効化せず、開発の単一lease/非空拒否/実CSPRNGを永続Providerの実証へ読み替えない。実Google Browser/UIは#219、Production Provider/Proxy/TLS/Backup/退会/監視は既存Gateを維持する。


## A6認証画面の接続範囲

Issue #219は[UI契約](../security/google-authentication-ui.md)に従い、localhostのGoogle buttonとA5相対4API、状態確認/logout/取消/期限/結果不明/別Tab復帰を接続する。CIのGoogle外部境界（GIS応答/公開鍵取得）の合成は2026-10-25 Owner承認。実SDK署名と実API/PG/Cookieを使うE2E、実Googleの手動、4専門Reviewは別Evidence。通常main/Production、永続鍵、退会/Backup/Ingress/監視、招待/Group画面のGateを解除しない。

2026-10-25の追加Owner承認により、[Cookie共存ADR](../adr/authentication-cookie-coexistence.md)は非認証Cookie値を解釈せず無視する範囲だけHTTP ADRを部分変更する。認証Cookie/Origin/CSRF/署名/TTL/Rate/Production Gateは維持する。実Google再確認と独立Securityを含む4専門Reviewは別Evidenceを必要とする。

## 招待コード詳細設計のOwner承認（2026-10-27）

[設計Task #233](https://github.com/takeshi-arihori/kakei_app/issues/233)の[ADR](../adr/invitation-code-lifecycle-and-protected-storage.md)と[詳細設計](../security/invitation-code-lifecycle.md)は2026-10-27のOwner明示回答「はいお願いします。」によりAcceptedである。10分TTL、一Actor一つ、本人取消/再発行、不可逆検索値とRecord MAC、コード消費/Invitation作成の共通Transaction、コード清掃とRestore時全破棄を採用する。Proposal PR #234はdevelopへ統合済みで、この追補はOwner承認のStatus同期を行う。

既存Invitationの7日/本人受諾/人数/版とADR #55/#212のGateを維持する。特に認証の既存withSessionへ宛先Actorを後付けlockせず、専用leaseとGMの同Scope参加を設計する。コードのAPI/UI・実Schema/暗号/Store/清掃/Restoreは未実装、#233と後続のReady/Doneは承認同期のdevelop統合後に個別評価し、各TaskのReady前に実装を始めない。

## 招待コードと本人宛てInvitationの公開契約（2026-11-28）

[Issue #246](https://github.com/takeshi-arihori/kakei_app/issues/246)の[ADR](../adr/recipient-invitation-public-contract.md)は2026-11-28のOwner会話承認によりAcceptedである。招待コードの発行・状態・取消、Ownerのコード入力、本人Pending一覧、受諾の7操作を`POST /graphql`で公開する契約、公開Errorの写像、宛先索引による一覧と受諾の事前認可、照合番号、招待操作のRate（`RATE_LIMITED`、保存先S1）、Browser境界を決めた。前節で残した公開API・Schema・Rate・Pending一覧のread policyは、このADRで解消する。前節の「未実装」のうち、Schema・暗号・Store・清掃・Restoreの内部実装はMerge済みである（[認証保存README](../../apps/api/src/shared/infrastructure/authentication/postgres/README.md)）。

実装は[#330](https://github.com/takeshi-arihori/kakei_app/issues/330)〜[#341](https://github.com/takeshi-arihori/kakei_app/issues/341)へ分割し、依存はADRのImplementation節を正本とする。公開API（#335・#337）と画面（#339〜#341）は実装済みで、開発Compositionだけに接続する（#338）。次のGateは残る。

- 通常mainは招待の能力を注入せず封鎖する。内部PortのHTTP接続は、開発Compositionだけに接続する#338でHTTP経由の実PG検証（V19・V20）と独立Security passを得るまで行わない。#338が足す#307・#218の開発鍵Providerの追補ADRは、[招待の開発Composition ADR](../adr/development-composition-recipient-invitation.md)として2026-12-15に承認された（通常main・Productionへの接続は引き続き別Gate）。
- Ownerが自分のGroupの招待を確認・取消する公開契約は、[#331](https://github.com/takeshi-arihori/kakei_app/issues/331)の[ADR](../adr/group-overview-and-owner-invitation-cancel-contract.md)（2026-12-13 Accepted）が決めた。Group概要（`group(groupId)`）にOwner向けPending招待一覧を置き、公開経路専用の`cancelInvitation`で取り消す。実装は[#358](https://github.com/takeshi-arihori/kakei_app/issues/358)〜[#362](https://github.com/takeshi-arihori/kakei_app/issues/362)で、依存はそのADRのImplementation節を正本とする。#358〜#362のMergeはProduction有効化の前に必須とする。Webのコード入力dialog（#340）は、Group概要画面（#362）の後に着手する。
- 本人Pending一覧のSecurity audit、Rateの数値と全体予算、処理時間差、ProductionのPeer抽出・Proxy・Ingress、Restore後のGM側Pendingと宛先索引の整合は、Production Security GateとProduction Gateに残る。
- 既存Invitationの7日・本人受諾・枠予約なし、既存4認証APIとそのRate store、ADR #55／#212のGateは変えない。
