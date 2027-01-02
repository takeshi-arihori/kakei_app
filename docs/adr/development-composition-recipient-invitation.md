# 使い捨て開発Compositionへの招待コードと招待保存の接続

- Status: Accepted（設計と開発Compositionへの接続。実装は#338。通常main・Production有効化は別Gate）
- Owner: Project Owner（takeshi-arihori）
- 承認日: 2026-12-15
- Decision Check: 方針変更あり（既存のAccepted Decisionを、使い捨て開発Compositionに限って変更・追補する）
- 承認記録: [Issue #338](https://github.com/takeshi-arihori/kakei_app/issues/338#issuecomment-7735354909)（Owner会話承認。論点1〜7をすべて推奨案どおり採用し、PRは分割しない案Aを選択。親Agentによる会話証跡の転記であり、Owner本人のGitHub操作は主張しない）
- Amends:
  - [使い捨て開発CompositionへのGroup Managementと開発用Group鍵の追加](development-composition-group-management.md)（#307 Decision 1の許可Listと「含めないもの」、Decision 2のMigrationの範囲と非空検査、Decision 3のPoolと取得順）
  - [招待コード保守の鍵inventory・ticket・Actor削除参加](recipient-code-maintenance-key-inventory.md)（#244 D6の通常Store reader、Consequencesの「コード機能を通常main/Dev/Productionへwireしない」のうちDev）
  - [招待コードのLifecycle・保護保存・原子的消費](invitation-code-lifecycle-and-protected-storage.md)（#233 Decision 7と詳細設計R5の24時間除去の適用範囲）
  - [Restoreの全Context整合証跡と招待コード参加の契約](restore-consistency-evidence-and-recipient-code-participation.md)（#278 副論点Aの失効条件の「Dev」）
- Amended By: [使い捨て開発Compositionへの支出の登録と一覧の接続](development-composition-expense-recording.md)（#389、2026-12-25。Decision 3のMigrationへ0015を加え、非空検査を支出の表へ広げる。Decision 6の条件のうち、支出の用途鍵とMigrationの追加は、このADRでなく同ADRで定める）、[精算の申請と承認](settlement-request-and-approval.md)（#451、2027-01-02。Decision 3のMigrationと非空検査、Decision 6の後続の注入に、精算を足す）
- Supplements:
  - [認証HTTP・共有Rate limit・使い捨て開発Composition](authentication-http-and-development-boundary.md)（#218 Decision 7の使い捨てProviderに、コードと招待Rateの用途を加える）
  - [招待コードと本人宛てInvitationの公開契約](recipient-invitation-public-contract.md)（#246 §10の開発Compositionへの接続と、ImplementationのうちT7（#338）の行）
- Related: Epic [#202](https://github.com/takeshi-arihori/kakei_app/issues/202)、[#335](https://github.com/takeshi-arihori/kakei_app/issues/335)、[#337](https://github.com/takeshi-arihori/kakei_app/issues/337)、後続の[#339](https://github.com/takeshi-arihori/kakei_app/issues/339)〜[#341](https://github.com/takeshi-arihori/kakei_app/issues/341)、[#361](https://github.com/takeshi-arihori/kakei_app/issues/361)

## Context

招待の7操作（コードの発行・状態・取消、Ownerのコード入力、本人Pending一覧、受諾）は、#335・#337でFakeの能力による契約までを検証した。どのCompositionも実能力を注入しないので、`/graphql`経由では全操作が`SERVICE_UNAVAILABLE`になる。#246 §10と#233 R5のwiring Gateは、「#338が初めて実能力を開発Compositionだけに接続し、同じPRで実PGのHTTP経由のV19・V20と`security-reviewer`のpassを得る」順で満たすと定めている。

開発Composition（`dev:auth`）へ接続するには、既存のAccepted Decisionとの間に次のGapがある。

- 開発用鍵Providerに、コード・招待Rate・宛先索引・再送proof・招待Auditの鍵がない（#307 Decision 1は招待のproof鍵・招待Audit鍵を明示的に除外していた）。
- 開発DBに招待の表と鍵状態がない（#307 Decision 2は0010と認証8・9・11を含めなかった）。
- **Conflict**: コード用途（`recipient-code-lookup`・`recipient-code-state-mac`）を開発DBで初期化すると、通常認証Storeが止まる（#244 D6「通常認証Storeのreaderはコードpurposeで止まったままにする。緩めない」）。初期化しなければ、コードの専用leaseが止まる。
- 招待Rateは、leaseが接続を保持したまま予約するので、leaseと別のPoolを要する（#246 §7は取得順を「認証→Rate→業務」とする）。開発Compositionは認証Pool・業務Poolの2本で、#307 Decision 3の取得順は「認証→業務」だった。
- 招待Rate表の清掃の定期実行がない（#246 Implementationで#338の担当）。
- #233 Decision 7（R5）の「24時間以内にコード行と全Record MAC鍵世代を清掃する」は、開発に保守能力がないので満たせない。
- #278 副論点Aは、v6 Backupの整合証跡の免除を「コード機能が未接続の間だけ」とし、「コード機能を通常のmain／Dev／Productionへ接続するTaskのReady条件」に、v6をallowlistから外すか証跡を必須にすることを置く。#338はDevへの接続なので、この条件に当たる。

## Decision

### 1. 開発用鍵Providerの用途の追加（#307 Decision 1・#218 Decision 7）

Data Ownerごとに、既存の開発用鍵Providerを広げる。用途ごとに独立したOS乱数（256-bit）の鍵とし、世代は各Providerのprocess固有`keyVersion`を共有する。許可List外の用途は拒否し、`dispose`で全Materialを0埋めして以後は拒否する。

| Provider | 追加する用途 | 鍵の単位 |
| --- | --- | --- |
| 認証（`dev/authentication-development-keys.ts`） | コード検索HMAC（lookup）、コードAudit | scope `authentication`の1鍵 |
| 認証 | コード状態MAC（`allocate`） | codeIdごとに新しい鍵。同じ(codeId, keyVersion)の再要求は、同じ束縛Actorと期限なら`created:false`、違えば`unavailable` |
| 認証 | 招待Rate HMAC | HTTP Rate鍵と別のMaterial（#246 §7） |
| GM（`dev/group-management-development-keys.ts`） | 宛先索引 `group-invitation-recipient-index/v1` | Context単位 |
| GM | 再送proof | Context単位。起動時に設定した`group_recipient_code_proof_key_state`の世代だけを`available`にする |
| GM | 招待Audit | Groupごとに初回の`readCurrent`で生成する |

- `allocate`は束縛Actorを保持するが、開発ではActor封鎖（#244 D5）を使わない（Actor削除を接続しないので、封鎖の要求がない）。
- 認証とGMの鍵Scopeを1 Moduleに混ぜない（#307の却下理由と同じ）。

### 2. 通常認証Storeとコード用途の共存（#244 D6）

- 通常認証Storeの生成時にCompositionが明示するoption（`recipientCodePurposes: 'coexist'`）を置く。指定したStoreだけが、鍵状態の読取でコード2用途を無視して受理する（既存の清掃・削除Adapterと同じ扱い）。
- 既定（option省略）は今のまま、コード用途があると止まる。未知の用途は、optionを指定しても止まる。`quarantined`・`restoring`・`uninitialized`は、optionの有無にかかわらず止まる。
- optionを指定できるのは`apps/api/dev/`の開発Runtimeだけとする。`architecture-dependencies.spec.ts`が、`src/**`・`dev/**`の非Test Moduleのうち開発Runtime以外の指定を拒否する。
- 通常Storeの5操作（`begin`・`readAttempt`・`complete`・`withSession`・`revoke`）はコードRecordを読み書きしない（logoutではコードを失効させない。#233 Decision 2）ので、コード用途を無視しても欠ける責務はない。

### 3. Migration・起動時初期化・非空検査（#307 Decision 2）

- 開発DBへ、版の順に、認証5〜9・11・14とGM 0001〜0004・0010・0012・0013を適用する。
- 起動時、認証の初期化と同じguard Transactionで、`key_generation`へ`recipient-code-lookup`・`recipient-code-state-mac`（認証鍵のprocess世代）を足す。`group_recipient_code_proof_key_state`が未初期化（`NULL`）であることを確かめ、GM鍵のprocess世代を設定する。`deletion-ledger-mac`は初期化しない。
- 招待Rateのpolicy行は、guard Transactionのcommit後に、HTTP Rateと同じく`initialize()`で作る。
- 非空検査に、`authentication.recipient_code`、`group_recipient_invitation_audit_record`、`group_invitation_recipient_index`、`authentication_http.invitation_rate_policy`・`invitation_rate_window`を加える。proofの鍵状態が初期化済みのDBでも起動を拒否する。
- 一度起動した開発DB（#314の構成を含む）は、Migrationの前に明示resetする。Groupがあると0013が中断し、Runnerが未適用の版をまとめてrollbackするので、Migrationは`AUTH_DEVELOPMENT_MIGRATION_FAILED`だけを出して失敗する。

### 4. 招待Rateの接続（#307 Decision 3）

- 招待Rate専用の3本目のPoolを、同じ使い捨てDBへ作る（`application_name` `kakei-invitation-rate-disposable-development`）。取得順は「認証→Rate→業務」に固定し、Rateや業務から認証leaseを開かない。予約は短いTransactionでcommitしてから業務へ進む。
- Pool: max 2、接続待機1秒、query上限3秒。Rate AdapterのTransaction上限は、Lock 1秒・Statement 2秒・Transaction 3秒。どれも認証leaseを保持したまま待つ時間なので、認証Poolのquery上限（5秒）の内側に収める。
- namespaceはHTTP Rateと同じ`localhost-disposable-development`とする。表・policy行・鍵はHTTP Rateと別である。
- 招待Rate表を1分ごとに清掃する（期限切れの行を500行ずつ、最大20 Batch）。障害と、期限から24時間以上遅れた行の観測（遅延）は、固定Code `INVITATION_RATE_CLEANUP_UNAVAILABLE`だけを通知する（HTTP Rateの`AUTH_HTTP_RATE_CLEANUP_UNAVAILABLE`と区別する）。
- lease喪失・closeでは、受付停止→認証・GMの全鍵を破棄→3本のPoolの`end`の順にする。

### 5. 招待コードの清掃・Actor削除・Restore（#233 Decision 7・R5の適用範囲）

- 開発Compositionは、コードの清掃（期限・終端から24時間以内のコード行と全Record MAC鍵世代の除去）、Actor削除への参加、Restoreを接続しない。
- 期限切れのコード行とcodeIdごとの状態MAC鍵は、processの終了またはlease喪失まで残り、そのときに全鍵を破棄する。次の起動には明示resetが要る。
- #233 Decision 7（R5）の24時間以内の除去は、使い捨て開発Compositionでは主張しない。鍵の数は発行のRate（Actor別3回／分、全体60回／分）で上限があり、1時間でも最大3,600鍵にとどまる。
- 保守のPort（ticket、closure、列挙、封鎖。#244 D1〜D5）を開発用Providerへ実装しない。保守の読取・guardを開発へwireしないことは、既存のArchitecture Testで維持する。

### 6. 後続の注入とこのADRの範囲

- このADRの許可は、用途鍵・Migration・Pool・保守能力の単位で定める。
- 許可済みの用途・Migration・Poolだけを使うUse Caseを後から開発Compositionへ注入する場合（#361のGroup概要・Owner取消など）は、このADRの範囲内とする。新しいADRは要らないが、各Taskで`security-reviewer`のpassを必須にする。
- 新しい用途鍵・Migration・Pool・保守能力を足す場合は、このADRを更新し、Security評価を行う。

### 7. #278 副論点A（v6免除の失効条件）

- #278 副論点Aの失効条件の「Dev」を、Backup・Restoreを持つ構成に限る。使い捨て開発Composition（Backup・Restore Service・Ledgerを持たない、鍵を永続化せず終了で破棄する、非空DBで起動を拒否する）へのコード機能の接続は、免除の失効条件に当たらない。
- 通常main・Productionへコード機能を接続するTaskのReady条件（v6をallowlistから外す、または証跡を必須にする）は今のまま残す。Restoreの契約・共通定数（`authenticationRestoreSchemaVersions`）・Restore Testは変えない。
- 理由: #278が防ぐ事態（v6 Backupを、整合証跡なしにコード機能のある環境へ復旧する）は、開発ではBackup・Restoreがなく、鍵が使い捨てで復号できないので起こらない。
- 前提を機械的に保つため、`dev/main.ts`・`dev/migrate.ts`から、認証Restore Service、Restore制御、コードのRestore破棄、PGの認証Restore Adapter・コードRestore Adapter、Restoreの公開組立へ到達しないことを`architecture-dependencies.spec.ts`で検査する。

## 実装の具体化（Decision Checkの範囲。Owner Decisionではない）

1. lease喪失の扱いを新しい能力にも広げる。コード3操作（`issue`・`revoke`・`inspect`）とコード入力（`create`）は、喪失後はDBを開かず`unavailable`を返し、喪失前に始めた操作の結果も返さない包みで渡す。一覧・受諾は既存の`business.guard`を通る。
2. 招待コードの専用lease（認証Pool）のTransaction上限は、Lock 2秒・Statement 4秒・Transaction 8秒とする。Lock・Statementは1 queryごとの上限で、認証Poolのquery上限（5秒）の内側にする。Transactionは発行・入力の全queryを合わせた上限（PG17の`transaction_timeout`）で、1 queryの上限とは別に打ち切る。
3. 本人Pending一覧の索引不整合は、固定Code `PENDING_INVITATION_LIST_INTEGRITY_ALERT`とRandom Group IDだけを出す。コードの内部障害は、固定Code `RECIPIENT_INVITATION_UNAVAILABLE`だけを出す。コード原値・入力値・Cookie・Session秘密値・SQLは出さない。
4. 開発Serverは`recipientCodes`も`createApp`へ渡す。`dev/main.ts`は変えない。
5. Architecture Test: 招待Runtime（`recipient-invitation-runtime.ts`）へは、`main.ts`・`app.ts`・`dev/migrate.ts`から到達せず、`dev/main.ts`からだけ到達する。コード保守の読取が`dev/`からも到達しないこと、`dev/`からTest fixtureへのImport禁止は維持する。
6. IDの生成（`nextInvitationId`、ParticipantId）はServerのCSPRNG UUIDv4、Clockは`Date.now`とする。
7. Migrationの失敗は、今の`AUTH_DEVELOPMENT_MIGRATION_FAILED`だけを出す（0013の中断理由やSQLを出さない）。

## Alternatives

| 論点 | 案 | 評価 |
| --- | --- | --- |
| 1 | 招待専用の新しい開発用鍵Module（認証・GMの両方の招待用途を1つに） | 不採用。認証とGMの鍵Scopeが混ざる（#307の却下理由と同じ）。破棄の経路が3系統になる |
| 1 | コード状態MACを全コードで1鍵にする | 不採用。#233・#244の「codeIdごとに独立した鍵、全世代closure」に反する |
| 2 | 通常Storeが常にコード2用途を無視する（optionなし） | 不採用。全Compositionの既定が変わり、D6を広く変える。コードを扱える構成かどうかを区別できなくなる |
| 2 | 開発でコード用途を初期化せず、一覧・受諾だけを接続する | 不採用。Pending招待を作れないので、V20のJourneyとwiring Gateを満たせない。#339〜#341が進められない |
| 2 | コード用の鍵状態を別の表・別DBに分ける | 不採用。専用leaseが認証Sessionと同じTransactionで鍵状態をLockする設計（#239〜#243）を作り直すことになる |
| 3 | 環境変数などで「招待あり」の開発構成を選べるようにする | 不採用。開発構成が2つになり、両方の検証が要る。#218 Decision 8（環境変数だけで入口を切り替えない）の趣旨に近い懸念がある |
| 4 | 業務Poolを招待Rateにも使う | 不採用。共有認証の表（`authentication_http`）をGMの業務Poolで触り、所有が混ざる |
| 4 | 認証PoolをRateにも使う | 不採用。leaseが認証接続を保持したまま同じPoolを待つので、Pool枯渇でdeadlockし得る |
| 5 | 開発でもコード清掃を定期実行する | 不採用。保守用の読取・Port・guardを開発へwireすることになり、#244 D1〜D5の開発用Provider実装が要る。範囲が数倍になる |
| 6 | 開発Compositionへ注入するUse Caseを増やすたびに、このADRを更新する | 不採用。#361が別のADRとOwner承認を待ち、#362・#340・#341がさらに遅れる。注入はTaskごとの`security-reviewer`で担保する |
| 7 | #338で`authenticationRestoreSchemaVersions`からv6を外すか、証跡必須の最小版を6へ下げる | 不採用。Restore Service・PG `isolate`・Ledgerの共通定数とRestore Testを変え、GM側の証跡Providerが実在するまで現行のRestoreが開通できなくなる。開発の接続に本番Restoreの契約変更が混ざる |
| 7 | v6の扱いを別Taskで先に決め、#338はそれまでReadyにしない | 不採用。後続がさらに遅れ、別Taskでも同じ判断が要る |
| 分割 | 部品（鍵Provider・Storeのoption）と接続の2つのPRに分ける、または操作群ごとに縦に分ける | 不採用。wiring Gateが、接続とHTTP経由の実PGのV19・V20、`security-reviewer`のpassを同じPRに求める |

## Consequences

- `dev:auth`で、ログインした本人が7操作と既存の`createGroup`・`myGroups`を、実PG・使い捨て鍵で`/graphql`から実行できる。Webの`test:auth:e2e`も同じ開発Runtimeを使うので、後続（#339〜#341、#361、#362）が使える。
- 通常main・Production buildは今のまま封鎖される。ADR #55のComposition Gateと、通常main・Productionへコード機能を接続する条件（#278 副論点Aを含む）は緩めない。
- 一度起動した開発DBは、#338の後の最初の起動の前に明示resetが要る。
- 残Risk:
  - 開発環境では、コード行と鍵が24時間を超えて残り得る（Decision 5）。使い捨てDataに限る。長時間動かすと、memoryと表が単調に増える。
  - 通常Storeのoption（Decision 2）は`src/`に入る。開発以外で指定すると、コード保守の接続がないままコードを使える構成になり得る。Architecture Testで指定箇所を開発Runtimeに限る。
  - 処理時間差は計測して記録するだけで、均一性は保証しない（#246 8A）。
  - 開発用Providerの成功は、実Providerの耐久性・線形化・Backup・IAMの証拠にならない（#218、#244 Consequences）。
  - Decision 7は「開発にBackup・Restoreがなく、鍵が使い捨て」であることを前提にする。
  - 3本のPoolのtimeoutの組合せが、負荷時に`SERVICE_UNAVAILABLE`を増やし得る（開発に限る）。

## ImplementationとGate

- #338: Decision 1〜7と実装の具体化の全部。開発用鍵ProviderのUnit Test、通常Storeのoptionの停止契約（実PG）、開発Runtimeの実PG Suite（#218・#314）の更新、HTTP経由の実PG Suite（V19のHTTP部分・V20、Rate、清掃、lease喪失、起動・Migration）、Architecture Test、Runbookと関連文書の同期。`security-reviewer`の対象とする。
- #361: Decision 6の範囲で、Group概要とOwner取消を開発Compositionへ注入する（#358〜#360のMerge後）。

## Rollback / Review Trigger

次の変更を行う場合は、このADRを更新し、Security評価を行う。

- 開発用鍵Providerへの用途の追加、開発DBへのMigrationの追加、Poolの追加、保守能力（清掃・Actor削除・Restore）の開発への接続
- 開発Dataや開発鍵の永続化
- 開発へのBackup・Restoreの接続（Decision 7の前提が壊れる）
- 通常Storeのoptionを開発Runtime以外で指定する要求（Production有効化は別のDecision）
- 招待Rateの数値やPoolの上限の変更
- Production接続

## Owner Decision

2026-12-15、Ownerは#338の論点1〜7をすべて推奨案どおり（1A〜7A）会話で採用し、PRを分割しない案Aを選んだ。設計の独立評価（`work-planning-evaluator`）は系列1の4回目でpassした。これは親Agentによる会話証跡の転記であり、Owner本人のGitHub操作は主張しない。承認証跡は#338のCommentにある。
