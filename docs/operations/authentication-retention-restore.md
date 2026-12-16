# 認証Retention・削除・Restore Runbook

[保守契約](../security/authentication-maintenance.md)と[Accepted A2](../security/authentication-protected-storage.md) §8を運用へ写像する。#217はPort／Coordinator／DB Adapterと合成障害検証まで。本Runbookは実Provider、Scheduler、Operator CLI、監視配信、本番の開通機構が実装済みという証拠ではない。これらの具体運用値と権限を決める正式Taskを本番接続前にReady化する。

## 清掃と期限未達

1. 注入ClockのUTCと正常な鍵Stateを確認する。小Batch単位で清掃を呼び、期限前のRowを消さない。呼出し頻度／Batch／retry backoffは本番Taskで決める。
2. dueAtから24時間以内にRowと全DEK世代の破棄を終える。Auditは90日経過をdueAtとする。通常認証は期限時点で拒否する。
3. 固定operation／Codeと最古dueAt／deadlineの監視を収集する。Lock skipを期限遵守と数えず、overdue・Provider／SQL／Audit失敗・結果不明を通知する。通知にはToken、Cookie、Google本人性、直接Actor／scope ID、管理参照、自由文例外を含めない。
4. 既知overdueは鍵照会／破棄や削除disableより先に利用受付を封鎖し、後続障害時も封鎖を維持する。途中で期限を跨いだ失敗も再判定する。quarantineは利用受付を封鎖し、進行中leaseをdrainする。外部閉鎖の実体を確認できない場合も成功を返さない。DB quarantine中の保守清掃は再試行できるが、restoring中はRestore専用手順を使う。
5. 行削除後の鍵障害／commit応答喪失はdurable pending ticketと新Transaction 0-rowで再照合する。元ticket／operationを捨てて完了件数を増やさない。監視または破棄証跡を失った状態で通常受付へ戻さない。

## 削除の再試行

外部Prepared・Checkpoint／Witness → DB disabled／全Session revoked／同Intent／Auditの共通commit → scope inventory確定／Row除去 → 全世代Destroyed／closure＋0-row → 外部Complete／Witness → DB completeを確認する。ActorとGroup過去参照は保持する。利用者の受付認可・未完了業務判断は別機能であり、この内部Portを直接公開しない。

Preparedは取り消さない。障害後は同operationを最新Ledgerと全ticket版へ照合する。Completeが外部にあっても旧BackupのRowが復活していれば再削除する。片側Checkpointのみ、Witness遅延、DBだけのIntent、孤児ticket、参照／仮名世代不一致、必要旧鍵欠損、fork／stale headは隔離する。単なる「AlreadyDestroyed」や最新一世代だけを完了証拠にしない。

Providerの読取例外は管理票欠落と断定せず同operationで再照合する。正常応答でPrepared／Completeに対応する管理票の欠落・参照・期限・Identity scopeの不一致を確認した場合は、期限内でもDBを封鎖し固定Codeを通知する。封鎖確認後の通知障害で隔離状態を取り消さない。封鎖の成否が不明ならunavailableとし、隔離完了を主張しない。

Witness修復は真正な同headとFailure domainの運用証拠を確認する専用Operator手順で行い、forkを上書きしない。外部Prepared前の孤児ticketは自動受諾・取消せず、Providerに残るappend結果を独立証跡で裁定する。本実装に手動force-openや証跡skipの入口を設けない。

## Backup復旧の順序

1. **DBを差し戻す前に**、DB外の所有run fenceでTraffic、新規認証、保守Writer、別Restoreを閉じる。進行中Writerをdrainし、拒否が実際に効くことを確認する。DBのactive flagやDB Backup内のfenceを信用しない。runの初回閉鎖は閉鎖UTCを外部制御側の時刻で同時にdurable記録し、再開や再閉鎖では上書きしない。閉鎖済みで記録がない場合は初回として起算し直さず、隔離を維持して原因を調査する。
2. 信頼済みcatalogから35日以内のBackupを選ぶ。物理BackupとManifest（取得UTC、schema版（6または11）、key-state版、epoch、checkpoint sequence／hash、v11は`recoveryPointId`）の真正性・対応をProviderで確認する。未来／35日超／欠損は拒否する。認証鍵、Nonce registry、Ledger、Witness、外部epoch制御をDB Backupと一緒に巻き戻さない。
3. 閉鎖下でBackupを復元し、同run IDでRestore Coordinatorを呼ぶ。key_state排他Lockでdrainし、初回はManifestと現DB版の完全一致を確認する。固定Manifest／runへ許可した隔離版をDB外へdurable登録してからrestoringへ移行し、再試行はその進行記録を照合する。最新Checkpoint／Witnessの署名・challenge・chain・MAC・Manifest所属を検証する。
4. 最初に、未完了Actor票をProvider所有の固定snapshot cursorで真の末尾まで全件照合する。1,000件超も打ち切らず、途中の集合／版変更・不正cursor・重複／欠落で隔離する。その後、最新の全Prepared／Completeを再適用する。DBだけのIntentを拒否し、削除Identity／Session／Alias、全鍵世代Destroyed、0-rowを確認する。削除済み鍵の復号失敗を理由に削除意思をskipしない。
5. 全Attempt／Sessionを期限に関係なく除去する。削除前のdurable scope登録、全世代破棄・0-rowを確認し、旧Cookieを拒否する。
6. 外部revision CASで新epochと現行全用途鍵世代を公開し、応答喪失時は同runの公開実体を読み直す。保持Identityの旧鍵Sealを永久停止し、独立新DEK／durable Nonce世代で再Sealする。Actor MAC、全required Alias、本人一意性と参照整合を再検証する。破損や重複はrollback／隔離する。
7. 最新削除headを再確認し、増分を適用する。移行fingerprintから計算した`evidenceDigest`（[ADR #278](../adr/restore-consistency-evidence-and-recipient-code-participation.md) 論点3の書式。下の「#282で実装済みの部分」）を持つ同run recovery checkpointをconditional appendしWitness一致を確認する。DB completion所有と現在fingerprintを再検証しactiveへCAS、最後に外部fence／epoch／revision／head CASで開通する。いずれか不一致なら閉鎖を維持する。
8. #218／#219接続後は、旧Cookieの実HTTP拒否、新規ログイン、清掃、監視配信まで確認する。現段階のEvidenceは内部Storeの旧Cookie拒否・新epochの新Attempt成立まで。

各段の中断後も同run／operationを保持して再試行する。発行済みepoch、burn済みNonce、破棄済み鍵を巻き戻さない。DB active直後・外部open前の中断では外側fenceを維持する。外部open応答喪失や開通後の監視失敗では、同runで直ちに外部を再閉鎖・検証し、DBも拒否状態にする。両方の封鎖が確認できた場合だけquarantined、一方でも不明ならunavailableとし、成功扱いしない。破壊的Down Migrationや古い鍵への戻しは使わない。

## 本番接続前の未実装Capability

| 必須Capability | 必要な実Evidence |
| --- | --- |
| 認証専用鍵／Nonce Provider、IAM、独立ランダム用途鍵 | DB外のdurable単調割当、後退検知、rollback burn、旧鍵Seal停止、新世代、全scope／burn世代inventoryとclosure |
| durable destruction ticket／proof／pending列挙 | Process再起動・応答喪失・部分破棄・inventory変更時の版束縛、固定snapshot全件列挙と所有cursor、別operation／scope証跡拒否 |
| 認証Ledger／Checkpoint／独立Witnessとattestation Verifier | append-only、linearizable latest、expected head CAS、fresh challenge、独立Failure domain、rollback／fork検知と復旧訓練 |
| DB外Restore fence／epoch publish／Traffic open | 所有run／revision CAS、初回閉鎖と閉鎖UTC（外部制御側の時刻源）のatomicなDB外durable記録とその取得、Manifestと隔離進行版のDB外durable記録、他Writer停止とdrain、別Restore拒否、DB巻戻しで開通しない実配置 |
| 信頼済みBackup catalog／Manifest | 物理Backupとの真正な対応、35日保持・削除、鍵と外部制御の別管理、定期復旧訓練 |
| Scheduler／監視／運用入口 | 頻度・Batch・retry・権限・Alert配信・24時間未達時の封鎖・最古overdueの継続監視 |
| 認証HTTP／画面・退会業務 | #218／#219の個別Ready、CSRF／Origin／Cookie／Rate limit／Proxy、未完了業務と過去参照の受付方針 |

合成Providerの成功をこれらの完了へ読み替えない。具体製品・配置・運用値は未承認のまま固定せず、後続Taskの設計・独立Security Review・実運用Evidenceが揃ってから本番Compositionへ接続する。

## 招待コード拡張の採用設計（未実装）

[Task #233の運用設計](invitation-code-retention-restore.md)は2026-10-27のOwner承認により詳細設計Accepted、実装は未実施である。実装時はコードRecord/全MAC鍵世代を清掃・Actor削除inventory・全コードRestore破棄へ追加し、新Schema/epochを理解しない旧Writer/Restoreをfenceする必要がある。既存の全Attempt/Session破棄だけでは十分にならない。

停止契約は実装済みで、`recipient-code-stop-contract.integration.spec.ts`が実PGで固定する（optionを指定した通常認証Storeの行は、同Suiteの#338のCaseが固定する）。

| 操作 | `active`／`rotating` | `quarantined` | `restoring`／`uninitialized` | コードpurposeあり | 未知purposeあり |
| --- | --- | --- | --- | --- | --- |
| 通常認証Store（既存Reader） | 受理 | 拒否 | 拒否 | 拒否 | 拒否 |
| 通常認証Store（Compositionがoption`recipientCodePurposes: 'coexist'`を指定。#338。指定できるのは使い捨て開発Compositionだけ） | 受理 | 拒否 | 拒否 | 無視して受理 | 拒否 |
| 既存の清掃Reader（#259） | 受理 | 受理 | 拒否 | 無視して受理 | 拒否 |
| 既存の削除Reader（#260） | 受理 | 受理 | 拒否 | 無視して受理し、有無だけを返す | 拒否 |
| コード発行・消費 | 受理 | 拒否 | 拒否 | 必須 | 拒否 |
| コード保守Reader（呼出元はコードの内部清掃とActor削除参加が共有するAdapterだけ） | 受理 | 受理 | 拒否 | 必須 | 拒否 |
| Restoreのコード破棄Reader（#284。呼出元はRestore専用のコード破棄Adapterだけ） | 拒否 | 拒否 | `restoring`だけ受理 | 無視して受理 | 拒否 |
| Restoreの既存Reader（削除再適用・Credential破棄・移行・開通） | 拒否 | 拒否 | `restoring`だけ受理 | 拒否 | 拒否 |

Restoreの2行は`authentication-maintenance.integration.spec.ts`の#284のCaseが実PGで固定する。

`quarantined`から`active`へ戻す更新はRestoreの`restoring`限定CASだけが持つ。これらは旧Writerを止める契約で、コードを除去する機能ではない。コードの清掃は[内部入口](invitation-code-retention-restore.md#259-コード清掃の小batchと封鎖)が持ち、Actor削除でのコード除去は[Actor削除の別入口](invitation-code-retention-restore.md#260-actor削除へのコード参加)が持つ。どちらも通常入口へはwireしない。既存の清掃Readerは#259、既存の削除Readerは#260でコードpurposeを無視して読むようにした（[ADR](../adr/recipient-code-maintenance-key-inventory.md)のD6）。削除Readerはコードpurposeの有無を返し、コード用途があるのにコード参加なしで構成した削除をPrepared前に止める。コードpurposeを初期化するのは使い捨て開発Composition（#338）だけで、コードの保守（清掃・Actor削除）とRestoreは開発へも接続しない（[招待の開発Composition ADR](../adr/development-composition-recipient-invitation.md)）。

現行Runbookがコードを既に扱うとは主張しない。GM Invitation/成功operationとの共通commitを片側SchemaのRestoreで巻き戻さず、全Context復旧点/Checkpoint整合を検証するまで開通しない。新たな本番Capabilityと実証は同設計のB4/Production Gateに残す。

[ADR #278](../adr/restore-consistency-evidence-and-recipient-code-participation.md)（2026-11-12 Accepted）は、このRunbookのBackup復旧を次のように拡張する。Manifestの受理版を`{6, 11}`のallowlistにし、v11では全Context共通の`recoveryPointId`と整合証跡を必須にする。公開世代へコード2用途を加える。`evidenceDigest`は認証のfingerprint digestに、コード破棄の検証結果と整合証跡を加えた値にする（Ledger／Witnessの書式は変えない）。上の「Backup復旧の順序」は、下の#282・#284・#285の実装で拡張済みである（本番Compositionは未接続）。

#282で実装済みの部分: Manifestは任意Field`recoveryPointId`（UUIDv4）を持ち、版11以上で必須、11未満では不在とする（v6でFieldありは拒否）。Restore Serviceは受理版のallowlist（#285で既定`{6, 11}`）と「証跡必須の最小版」（既定11）で証跡の要否を判定し、必要な構成では`isolate`の前にPortの注入、必須Context集合、`recoveryPointId`を確認する。証跡はP1（削除再適用の前）、P2（`migrateIdentity`の後、`evidenceDigest`の計算前）、P3（recovery appendの後、`activate`の前）で毎回新しいhandleを発行させて単回消費し、P1／P2／P3の`recoveryPointId`、Context集合、`consistencyDigest`が一致しなければ隔離する。P2はP1とLedger headの一致も要求し、headが進んでいれば隔離せず、上の手順4のActor票照合とP1から再試行する（Backupの復元と`isolate`はやり直さない。既存の最大3回）。`evidenceDigest`はv6でもADR #278 論点3の書式（要素2／3はpresence=0）に変わった。本番Compositionは未接続である。

#284で実装済みの部分: コード参加のService設定で、Restoreは全招待コードをrun所有のコードticket（`dueAt`は初回fence閉鎖UTC）で破棄し、全世代closureとコード表の0-rowを開通の前提に加える（[運用設計の#284](invitation-code-retention-restore.md#284-restoreへのコード参加)）。Restoreのコード破棄Readerはコード用途を無視して受理する。

#285で実装済みの部分: 受理版`{6, 11}`はRestore Serviceの既定、PG `isolate`、Ledger証跡の`latest`で共通の定数（`authenticationRestoreSchemaVersions`）を使い、7〜9と未知の版は隔離する。構成確認（ADR #278 論点6の表）は不可逆な操作の前に行う。Restore Serviceは、v6はコード不参加、v11はコード参加の構成だけを受理し、`isolate`へ自身のコード参加を渡す。PG `isolate`は、それが自身の`recipientCodes`と一致すること、Manifestの版、復旧DBのコード表（`to_regclass`）とコード2用途の世代の有無が一致することを、restoringへの更新と外部Controlへの隔離版の登録より前に確かめる。「コード機能の接続」は独立した設定値ではなく、Restore Serviceの`recipientCodes`とPG Adapterの`recipientCodes: true`から導出し、片方だけの構成は隔離する。参加時はRestoreの各操作がコード2用途を必須として受理し、公開世代もコード2用途を必須にする（不参加では従来どおりコード用途で止まる）。v11の実PG Restoreは、コード行のあるBackupの全破棄から開通までを合成の証跡・Provider・Controlで検証した。v6の免除はコード機能が未接続の間だけの暫定で、通常main／Dev／Productionへコード機能を接続するTaskが、v6をallowlistから外すか証跡必須の最小版を上げる（副論点A）。[招待の開発Composition ADR](../adr/development-composition-recipient-invitation.md) Decision 7（#338）により、この失効条件の「Dev」はBackup・Restoreを持つ構成に限る。Backup・Restore Service・Ledgerを持たない使い捨て開発Compositionへの接続は失効条件に当たらず、通常main・Productionへ接続するTaskの条件は変わらない。
