# Expense RecordingのMigration

Expense Recordingの保存構造の正本。番号は、[Group Management](../group-management/README.md)と[認証](../authentication/README.md)を含む`app_schema_migrations`全体で1つの連番とし、同じRunnerで適用する。適用済みのSQLは変更せず、次の番号のMigrationで直す。

保護する項目と再送照合の契約は、ADR[支出登録の整合性と保護保存](../../../../docs/adr/expense-registration-consistency-and-protection.md)を正とする。

## Version 15: 支出と再送照合（#398）

[`0015_expense_recording_storage.sql`](0015_expense_recording_storage.sql)は次の2つの表を作る。Group Managementの表には依存せず、FKも張らない。

| 表 | 1行の意味 | 平文で持つもの |
| --- | --- | --- |
| `expense_aggregate_record` | 支出1件 | RandomなGroupと支出のID、版、暗号の技術項目、`created_at` |
| `expense_operation_locator` | 成功した登録操作1件 | RandomなGroupと支出のID、locatorとrequest fingerprintのDigest、鍵版 |

- 金額、発生日、内容、実支払者、参加者、割合、負担額、登録者、登録時刻は、`ciphertext`の中にだけ置く。
- `expense_id`は、Envelopeの論理Record IDを兼ねる。
- `created_at`は、並びと`after`の基準にだけ使う。公開する登録時刻は、暗号化した値から読む。
- `(group_id, locator_digest)`の主キーが、同じ操作の同時実行を1件に確定させる。
- `digest_key_version`は`expense-operation-v1`だけを受け付ける。Codeの`EXPENSE_OPERATION_DIGEST_KEY_VERSION`と同じ値である。別の版で保存すると旧版の記録を見落として重複登録になるため、鍵のRotationの契約が決まるまで広げない。
- 鍵を失ったGroupと、鍵を一度も発行していないGroupは、この表だけでは区別を保証できない。鍵のPortは、喪失を障害として返す契約で区別する。保存のAdapter（[`postgres-expense-registration-store.ts`](../../src/expense-recording/infrastructure/postgres/postgres-expense-registration-store.ts)）は、成功記録があるのに鍵が未発行と答えられた場合も障害にする。

使い捨て開発DBには、`db:auth-dev:migrate`が適用する（#389）。

## Rollback

[`0015_expense_recording_storage.down.sql`](0015_expense_recording_storage.down.sql)は、支出が1件もない開発・Test環境だけで使う。1件でもあれば、何も消さずに失敗する。Dataの適用後は、新しい番号のMigrationで前進修正する。
