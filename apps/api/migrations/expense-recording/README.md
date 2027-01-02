# Expense RecordingのMigration

Expense Recordingの保存構造の正本。番号は、[Group Management](../group-management/README.md)と[認証](../authentication/README.md)を含む`app_schema_migrations`全体で1つの連番とし、同じRunnerで適用する。適用済みのSQLは変更せず、次の番号のMigrationで直す。

保護する項目と再送照合の契約は、ADR[支出登録の整合性と保護保存](../../../../docs/adr/expense-registration-consistency-and-protection.md)と、これを一部変える[精算前の手入力支出の訂正と取消](../../../../docs/adr/manual-expense-correction-and-cancellation.md)、[精算の申請と承認](../../../../docs/adr/settlement-request-and-approval.md)を正とする。

## Version 15: 支出と再送照合（#398）

[`0015_expense_recording_storage.sql`](0015_expense_recording_storage.sql)は次の2つの表を作る。Group Managementの表には依存せず、FKも張らない。

| 表 | 1行の意味 | 平文で持つもの |
| --- | --- | --- |
| `expense_aggregate_record` | 支出1件 | RandomなGroupと支出のID、版、暗号の技術項目、`created_at` |
| `expense_operation_locator` | 成功した操作1件。Version 15では登録だけで、支出1件に1行 | RandomなGroupと支出のID、locatorとrequest fingerprintのDigest、鍵版 |

- 金額、発生日、内容、実支払者、参加者、割合、負担額、登録者、登録時刻は、`ciphertext`の中にだけ置く。
- `expense_id`は、Envelopeの論理Record IDを兼ねる。
- `created_at`は、並びと`after`の基準にだけ使う。公開する登録時刻は、暗号化した値から読む。
- `(group_id, locator_digest)`の主キーが、同じ操作の同時実行を1件に確定させる。
- `digest_key_version`は`expense-operation-v1`だけを受け付ける。Codeの`EXPENSE_OPERATION_DIGEST_KEY_VERSION`と同じ値である。別の版で保存すると旧版の記録を見落として重複登録になるため、鍵のRotationの契約が決まるまで広げない。
- 鍵を失ったGroupと、鍵を一度も発行していないGroupは、この表だけでは区別を保証できない。鍵のPortは、喪失を障害として返す契約で区別する。保存のAdapter（[`postgres-expense-registration-store.ts`](../../src/expense-recording/infrastructure/postgres/postgres-expense-registration-store.ts)）は、成功記録があるのに鍵が未発行と答えられた場合も障害にする。

使い捨て開発DBには、`db:auth-dev:migrate`が適用する（#389）。

## Version 16: 1つの支出の複数の操作（#429）

[`0016_expense_operation_records.sql`](0016_expense_operation_records.sql)は、1つの支出に、登録と訂正・取消の成功記録を複数残せるようにする。

- `expense_operation_locator.expense_id`の一意制約を外す。同じ操作を1件に確定させる主キーと、支出への外部キーは変えない。
- 支出ごとの検索用に、`(group_id, expense_id)`の索引を足す。支出の削除に伴う成功記録の検索にも使う。
- 既存の行は書き換えず、平文の列も増やさない。ただし、支出ごとの行数から、変更の回数が分かる（ADRで受け入れた残Risk）。
- 訂正・取消のlocatorは、登録と同じ入力と鍵で作る。そのため、登録に使った`operationId`とも衝突する。fingerprintは、種別と支出IDを含めて登録と区別する（[`expense-operation-digest.ts`](../../src/expense-recording/infrastructure/expense-operation-digest.ts)）。

1つの支出に登録の記録が2件できることは、DBでは防がない。登録は新しい支出のIDで行と記録を一緒に保存し、訂正・取消のAdapter（[`postgres-expense-change-store.ts`](../../src/expense-recording/infrastructure/postgres/postgres-expense-change-store.ts)、#430）は、固定した行を直前の版の一致を条件に更新してから記録を足す。

使い捨て開発DBには、`db:auth-dev:migrate`が適用する（#433）。0015まで適用済みで支出が残るDBにも、行を変えずに適用できる。

## Version 17: 精算に選べるか（#455）

[`0017_expense_settlement_selectable.sql`](0017_expense_settlement_selectable.sql)は、選べる支出を復号せずに探すため、`expense_aggregate_record`へ平文の`settlement_selectable`と、選べる支出だけの索引`(group_id, created_at, expense_id)`を足す。

- 値は、支出のDomainが求めた「新しい精算の対象にできるか」だけを表す。精算中、精算済み、取消済み、50回の上限のどれで選べないかは分からない。
- 書き換えられた行は、復号した支出の状態との照合で見つけ、読まない。ただし、`false`に書き換えた行は、選べる支出だけを探す読取には現れない。その支出を一覧や詳細で読んだときに見つかる。
- 既定値は残さない。値を指定しない書込は失敗する。
- 精算の出来事を1件でも持つ支出は、Codeがschema版3で保存する。

登録だけの支出はすべて選べるので、`true`にして残す。取消済みの支出は平文から見分けられないため、変更済みの支出が1件でもあれば、何も変えずに失敗する。

使い捨て開発DBには、`db:auth-dev:migrate`が適用する。変更済みの支出がある開発DBは、適用の前に[明示reset](../../../../docs/operations/authentication-local-development.md)が要る。

## Rollback

新しい版から順に戻す（17 → 16 → 15）。

[`0017_expense_settlement_selectable.down.sql`](0017_expense_settlement_selectable.down.sql)は、schema版3の支出が1件でもあれば、何も変えずに失敗する。前のCodeが読めないためである。なければ、列と索引だけを消す。列の値は、暗号化した履歴から求め直せる。訂正・取消した支出が残っている場合、戻した後に0017をもう一度適用することはできない。

[`0016_expense_operation_records.down.sql`](0016_expense_operation_records.down.sql)は、操作を2件以上持つ支出が1つでもあれば、何も変えずに失敗する。一意制約へ戻すには記録を消す必要があり、消すと再送を見落とすためである。なければ、支出と成功記録を残したまま0015の制約へ戻す。訂正・取消を1件でも保存した後は、新しい番号のMigrationで前進修正する。

[`0015_expense_recording_storage.down.sql`](0015_expense_recording_storage.down.sql)は、支出が1件もない開発・Test環境だけで使う。1件でもあれば、何も消さずに失敗する。Dataの適用後は、新しい番号のMigrationで前進修正する。
