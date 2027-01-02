# 支出登録の整合性と保護保存

- Status: Accepted（登録の方式と保護境界。実装は#383〜#386・#398・#399。通常main・Production有効化は別Gate）
- Owner: Project Owner（takeshi-arihori）
- 承認日: 2026-12-25
- Decision Check: 方針変更あり（Context間の連携、保護保存する項目と鍵の用途を決め、既存のAccepted Decisionを一部変更・追補する）
- 承認記録: [Issue #380](https://github.com/takeshi-arihori/kakei_app/issues/380#issuecomment-8050010123)（Owner会話承認「すべて推奨案で承認」と、補足9件の「受け入れて保存」）。このADRは論点4〜6、論点8のうち参照用Portの対象者、補足3・4・5・8を扱う。親Agentによる会話証跡の転記であり、Owner本人のGitHub操作は主張しない。D3 Planning Reviewは上限に達した後、Ownerが残Findingを残Riskとして受け入れて保存した（[記録](https://github.com/takeshi-arihori/kakei_app/issues/380#issuecomment-8050010594)）
- Amends: [Snapshot Revisionの保護と保持境界](snapshot-revision-security-and-retention.md)（ADR #55 §1〜§3・§6）
- Amended By: [精算前の手入力支出の訂正と取消](manual-expense-correction-and-cancellation.md)（#424、2026-12-29。§1: 変更用と詳細用の在籍確認を足す。§3: 変更した支出のschema版2を足す。§5: 1つの支出に複数の操作を記録する）、[精算の申請と承認](settlement-request-and-approval.md)（#451、2027-01-02。§1: 支出の表の書込みを含む能力を、精算のTransactionの中で貸し借りする。§3: 平文へ、精算に選べるかを1項目足す）
- Supplements:
  - [支出・精算の集約と予約の原子的確定境界](expense-settlement-consistency-boundary.md)（#152。未決だった具体Port・冪等契約・保護Recordのうち、手入力支出の登録と参照の分）
  - [Group終了の整合性と保持期限境界](group-close-consistency-and-retention-boundary.md)（#73 §1。業務操作でのTransactionの貸し借り）
- Related: [手入力支出の登録と一覧の公開契約](manual-expense-public-contract.md)（利用者から見える契約）、[Group operation locatorとGroup IDの保存契約](group-operation-locator-and-group-id-contract.md)（#85。変更しない）
- 実装: [#384](https://github.com/takeshi-arihori/kakei_app/issues/384)（このADRを同梱。登録Use CaseとPort）、後続は[Implementation](#implementation)。Epic [#380](https://github.com/takeshi-arihori/kakei_app/issues/380)

## Context

- 支出はExpense Recording（以下ER）、Groupと在籍はGroup Management（以下GM）が所有する。登録してよいかはGMの事実で決まり、保存するのはERである。照会してから別のTransactionで保存すると、その間に退出やGroup終了の開始が成立しうる。
- Contextをまたぐ内部ModuleのImportは、Architecture Testが拒否する。
- ADR #55は保護する項目、鍵のContext、locatorをSettlementとGMについて定めたが、ERの分を定めていない。ADR #152は、具体Port、冪等契約、保護Recordを未決のまま残した。
- 応答を失ったClientが再試行しても、支出を重複させてはならない。登録した支出は、当面は利用者が消せない。

## Decision

### 1. 在籍確認のPortとTransactionの貸し借り

- 必要な事実はERが自分のPortとして定義し、GMが自分の表を読むAdapterで応える。型は共有せず、それぞれが宣言する。両者をつなぐのはCompositionだけとする。
- Transactionの開始と終了はERが所有する。ERは、開いたTransactionのquery限定の能力をGMへ貸す。能力にcommit、rollback、接続の解放を含めない。
- GMは借りた能力で、自分の表の`SELECT`（Lock句を含む）だけを行う。ERはGMの表に、GMはERの表に触れない。
- GMは次の順に確かめる。索引照会（missなら復号しない）→ Group行の`FOR SHARE` → 索引の再照合 → 復号 → Active確認。
- 在籍確認は、業務接続を取る前の準備（索引のdigestの計算など）と、Transactionの中での確認に分ける。確認は1つのTransactionで1回だけ呼ぶ。

| 用途 | 結果 | 内容 |
| --- | --- | --- |
| 登録 | `Confirmed` | 操作者がActiveなGroupのActive参加者である。Active参加者全員の`participantId`と`joinOrder`を返す |
| 登録 | `NotAvailable` | 索引のmiss、Lock後の索引の消滅、Active以外のGroup、操作者がActive参加者でない。理由は返さない |
| 参照 | `Confirmed` | 閲覧できるという事実だけ。対象者はGroup概要と同じ（Active参加者。Archivedは`ownerAtArchive`だけ）。参加者の情報は返さない |
| 参照 | `NotAvailable` | 閲覧できない。理由は返さない |

- 障害と版の不一致は結果にせず、例外とする。ERはTransaction全体をrollbackし、`SERVICE_UNAVAILABLE`にする。
- 不在のGroupは障害にしない。在籍確認の準備も再送の照合も例外にせず、再送は記録なし、在籍確認は`NotAvailable`として進める。鍵がないことなどを障害として返すと、Groupの有無が利用者に分かるためである。支出をまだ登録していないGroupも、再送は記録なしとする。
- 索引の行があるのに再認可が否なら、GMが`groupId`だけをAlertし、結果は`NotAvailable`にする。
- GMは再送を知らない。再送の照合はERだけが行う。

### 2. 登録の判定順

1. ERが入力を検査する。入力だけで決まる条件の違反は、ここで`INVALID_INPUT`にする。
2. ERがTransactionを開き、再送を照合する。成功記録があれば、同じ内容は保存済みの`expenseId`、違う内容は`OPERATION_MISMATCH`を返して終わる。現在の在籍は問わない。
3. ERが在籍確認を1回呼ぶ。
4. ERは、結果が`Confirmed`でも`NotAvailable`でも、再送をもう一度照合する。成功記録があれば2と同じ結果を返す。Lockを待つ間に同じ操作が確定した場合を拾うためである。
5. 成功記録がなければ、`NotAvailable`は`NOT_FOUND`にする。`Confirmed`なら、割合の対象を確認時点のActive参加者の全員と照合し、違えば`CONFLICT`にする。
6. 登録時刻を決め、Domainで支出を作り、保存してcommitする。

- `FOR SHARE`どうしは並行するので、同じ操作の同時実行は4をすり抜けうる。locatorの一意制約で1件だけを確定させる。負けた側はrollbackし、新しいTransactionで再送だけを照合する。
- 4の照合は、その時点までに他のTransactionがcommitした記録を読める分離levelで行う。
- 障害とcommitの結果不明は`SERVICE_UNAVAILABLE`とし、Serverは自動で再実行しない。Clientは同じ`operationId`で再試行する。

### 3. 保存と保護する項目

- ERは専用の表と鍵を持つ。鍵はGroup単位のDEKで、Envelopeの`contextName`は`expense-recording`とする。Envelopeの形式、AAD、鍵の使用回数の上限はADR #55 §3に従う。
- GMの表へのFKは張らない。ERの削除は、ADR #55 §7のDeletion Portで行う。その設計はProduction Gateに残す。

平文を許可する項目:

- Randomな`groupId`、`expenseId`、論理Record ID
- 集約の版、schema・鍵・Envelopeの版、algorithm
- Ciphertext、Nonce、Authentication Tag
- 技術Timestamp
- 用途別鍵で作ったoperation locatorのDigestとrequest fingerprint、その鍵の版

暗号化する項目:

- 金額、発生日、内容
- 実支払者、登録時の参加者（`participantId`と`joinOrder`）、割合、負担額
- 登録者、登録時刻

### 4. 登録時刻

- 登録時刻は、在籍確認と参加者の照合の後にServerのClockを1回読んで決める。Domainの支出には足さず、支出と一緒に保存する登録事実とする。
- 公開するのは、暗号化した値を復号したものだけとする。同じ時刻を平文の`created_at`にも置くが、並びと`after`の基準にだけ使い、業務の値として返さない。
- 一覧の参加者番号は、支出に保存した登録時の値から作る。参照用のPortからは受け取らない。

### 5. 再送の照合

- `operationId`はUUIDv4で、Clientが意図ごとに作る。
- locatorは、操作者と`operationId`からGroup単位の用途鍵で作るDigestとする。支出と同じcommitで保存し、Group内で一意にする。
- 許容するLinkabilityは、同じGroup・同じ操作者・同じ`operationId`の完全一致だけとする。Groupを横断した結び付けはできない。同じ内容の別の支出が結び付かないよう、fingerprintも操作ごとに変わる入力から作る。
- 内容は入力の文字列のまま比べる。割合の並び順と、内容の省略と`null`の違いは、同じ内容として扱う。
- 再送の結果は`expenseId`だけなので、暗号化した結果Recordは持たない。
- 再送照合用の鍵は1世代だけを扱う。知らない版、または版の切替えはfail-closedとし、照合も保存も行わない。照合を省いて保存すると、重複登録になるためである。Rotationの契約はProduction Gateで決める。

### 6. 変更・追補するAccepted Decision

| 対象 | 変更 |
| --- | --- |
| #55 §1 | 支出のData OwnerをERとし、Envelopeの`contextName`に`expense-recording`を足す（Amends） |
| #55 §2 | ERの平文を許可する項目と暗号化する項目を、§3のとおり足す（Amends） |
| #55 §3 | AADの`contextName`とrecord kindの許可値に、ERの分を足す。形式は変えない（Amends） |
| #55 §6 | ERのGroup単位のlocatorを足す。GMのlocatorは変えない（Amends） |
| #152 | 未決だった事項のうち、手入力支出の登録と参照の具体Port、Lock順、Transactionの範囲、冪等契約、保護Recordを決める（Supplements）。精算の予約の分は未決のまま残す |
| #73 §1 | 「他ContextのTable、Lock、Transactionを直接扱わない」は、終了処理のfenceの規定である。ここではGMは自分の表とLockだけを扱い、commitの権限を持たないので、Data Ownerの境界は変わらない（Supplements） |

- #85のGMのlocator契約は変えない。GMのlocatorは、Groupの作成前にも照合するのでContext単位の鍵を使う。ERの入力は必ず`groupId`を持つので、Group単位の鍵にする。

## Alternatives

| 論点 | 不採用案 | 理由 |
| --- | --- | --- |
| 在籍確認 | GMが自分のTransactionでLockを持ったままCallbackを呼び、ERが別の接続でcommitする | 1 Requestで業務接続を2本使う。GM側の接続が切れるとLockが先に外れうる |
| 在籍確認 | GMへ照会した後に、ERが単独で保存する | 照会と保存の間に、退出や終了の開始が成立しうる |
| 保存 | 発生日と金額を平文にする | DBで並べ替えと集計ができるが、ADR #55の最小平文に反する |
| locator | GMと同じContext単位の鍵にする | Groupを横断した同一性を作るが、ERには要らない。鍵の状態の管理も増える |
| 参加者の照合 | 入力にGroupの版を含める | 招待の作成など、支出に関係のない変更でも競合する |
| 参照用Port | 参加者の情報も返す | 支出に登録時の値があるので要らない。渡す情報が増える |

## Consequences

- 登録と、退出・Group終了の開始は、Groupの行のLockで順序が決まる。先に確定した登録は、確認時点の参加者で固定される。
- 1回の登録で使う業務接続は1本、commitは1回になる。精算でも同じ形を使える。
- 接続を持つ間にGroupの復号を行う。復号の鍵の処理が遅いと、接続とLockを長く占有する。

残Risk:

- ER側のclose fenceはない。Group終了を公開する前に必要になる。それまでは、Active確認とGroupの行のLockで順序を守る。
- ERのDeletion Port、再送照合用の鍵のRotation、鍵ProviderはProduction Gateに残る。
- `operationId`をClientが失うと、同じ支出が別の操作として登録されうる（[公開契約のADR](manual-expense-public-contract.md)で受け入れたRisk）。
- 平文の`created_at`から、Groupごとの登録の時刻と件数が分かる。

## Implementation

Taskと依存関係の一覧は、Epic [#380](https://github.com/takeshi-arihori/kakei_app/issues/380)を正本とする。このADRの内容と主なTaskの対応は次のとおり。

- §1: #384（登録用のPort）、#383（GM側）、#386（参照用）
- §2: #384（判定順）、#385（Transaction、一意制約、競合）
- §3・§4: #398（Schema）、#399（暗号境界）、#385（保存）、#386（読取）
- §5: #398（用途別Digest）、#384（内容の同一性）、#385（照合）

Lock、一意制約、commitの原子性は、FakeのPortを使うTestでは確かめられない。#383・#385・#386が実PostgreSQLで検証する。

## Review Trigger

- 精算の予約、支出の訂正・取消、Receipt由来の支出の保存を設計するとき
- ERのclose fenceまたはDeletion Portを設計するとき
- 再送照合用の鍵をRotationするとき
- 平文の項目、Digestの用途、在籍確認が返す情報を増やすとき
- 通常mainまたはProductionで有効にするとき
