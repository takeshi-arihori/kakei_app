# 使い捨て開発Compositionへの支出の登録と一覧の接続

- Status: Accepted（開発Compositionへの接続。実装は#389。通常main・Production有効化は別Gate）
- Owner: Project Owner（takeshi-arihori）
- 承認日: 2026-12-25
- Decision Check: 方針変更あり（既存のAccepted Decisionを、使い捨て開発Compositionに限って変更する）
- 承認記録: [Issue #380](https://github.com/takeshi-arihori/kakei_app/issues/380#issuecomment-8050010123)（Owner会話承認。論点10と補足6）。親Agentによる会話証跡の転記であり、Owner本人のGitHub操作は主張しない
- Amends:
  - [使い捨て開発CompositionへのGroup Managementと開発用Group鍵の追加](development-composition-group-management.md)（#307 Decision 1の「含めないもの」のうち支出の鍵、Decision 2のMigrationの範囲と非空検査）
  - [使い捨て開発Compositionへの招待コードと招待保存の接続](development-composition-recipient-invitation.md)（#338 Decision 3のMigrationと非空検査、Decision 6の「このADRを更新する」条件）
- Amended By: [精算前の手入力支出の訂正と取消](manual-expense-correction-and-cancellation.md)（#424、2026-12-29。Decision 2: Migration 0016を足す。鍵の用途とPoolは増やさない）、[精算の申請と承認](settlement-request-and-approval.md)（#451、2027-01-02。Decision 1・2: 精算の鍵の用途2つとDEK、Migration 0017・0018とその非空検査を足す）
- Related: [支出登録の整合性と保護保存](expense-registration-consistency-and-protection.md)（ADR-1）、[手入力支出の登録と一覧の公開契約](manual-expense-public-contract.md)（ADR-2）、Epic [#380](https://github.com/takeshi-arihori/kakei_app/issues/380)、後続の[#390](https://github.com/takeshi-arihori/kakei_app/issues/390)・[#391](https://github.com/takeshi-arihori/kakei_app/issues/391)

## Context

支出の登録と一覧は、Use Case、保存、在籍確認、GraphQLまで実装したが、どのCompositionも組み立てていない。開発Composition（`dev:auth`）へ接続するには、既存のAccepted Decisionとの間に次のGapがある。

- #307 Decision 1は、開発用鍵の許可ListからExpenseの鍵を除いている。
- 開発DBに支出の表（Migration 0015）がなく、非空検査の対象にもない。
- #338 Decision 6は、新しい用途鍵やMigrationを足す場合にADRの更新とSecurity評価を求めている。

## Decision

### 1. 支出の開発用鍵Provider

- 認証・Group Managementとは別のModule（`apps/api/dev/expense-recording-development-keys.ts`）に置き、Materialを共有しない。
- 提供する能力は次の2つだけとし、許可していない用途とContextは拒否する。
  - 支出のDEK: `contextName='expense-recording'`、Groupごとに独立した鍵。
  - 再送照合のHMAC: `expense-operation-locator/v1`と`expense-operation-fingerprint/v1`。Groupごと、用途ごとに独立した鍵。版は`expense-operation-v1`だけ。
- 再送照合用の鍵は、最初の登録で発行する。照会と発行の間に他の処理を挟まず、同時に求められても1つに確定させる。
- 未発行は`null`、鍵の喪失（破棄後）は例外とし、取り違えない。未発行の答えは、不在のGroupと、支出をまだ登録していないGroupで変わらない。
- lease喪失と終了では、認証とGroupの鍵と同時に破棄する。

### 2. DBとPool

- 同じ使い捨ての`_auth_dev` DBへMigration 0015を加え、支出の2つの表も空でなければ起動を拒否する。
- 業務PoolはGroup Managementと共有し、上限も変えない。取得順は「認証→業務」のままとする。新しいPoolは作らない。

### 3. 接続の範囲

- 開発Compositionだけが、支出の登録と一覧を`createApp`へ注入する。通常mainとProductionへは接続しない。
- 今後、許可済みの用途・Migration・Poolだけを使う支出のUse Caseを足す場合は、このADRの範囲内とする（#338 Decision 6と同じ扱い）。各Taskで`security-reviewer`のpassを必須にする。

## 実装の具体化（Decision Checkの範囲。Owner Decisionではない）

1. 時間の上限は既存の業務Poolの値を使う。登録は、鍵の発行と暗号化の間も接続とGroupの行の共有Lockを持つ。ほかの処理が待つ時間はLock timeout（2秒）、Transactionが止まったまま占有する時間はTransaction内の無通信の上限（5秒）で終わる。
2. 鍵Providerに個別の期限を設けないのは、Process内だけで動き、外部I/Oを待たない開発用の鍵に限る。本番の鍵Providerの期限は、Production Gateで決める。
3. 障害は固定Codeだけで知らせる。支出の値、識別子、元の例外は出さない。例外は在籍の不整合で、対象を調べられるように、既存の通知と同じくRandomなGroup IDを添える（ADR-1 §1）。

| 固定Code | 意味 |
| --- | --- |
| `EXPENSE_REGISTRATION_UNAVAILABLE` | 登録の障害、または結果不明 |
| `EXPENSE_LIST_UNAVAILABLE` | 一覧の接続・SQL・在籍確認の障害 |
| `EXPENSE_RECORD_UNAVAILABLE` | 復号・検証できない支出がある |
| `EXPENSE_MEMBERSHIP_UNAVAILABLE` | 在籍確認の準備（Groupの鍵）の障害。保存・読取のAdapterの外で起きるので、Compositionが知らせる |
| `EXPENSE_MEMBERSHIP_INTEGRITY_ALERT`とGroup ID | 索引の行が残るのに、閲覧の対象者でない |

4. Group別DEKの割当て（Nonceの単調な割当て、上限、破棄）は、Group Managementの鍵と同じ処理を`dev/development-record-keys.ts`で共有する。Contextごとに別のInstanceを作り、Materialは共有しない。

## Alternatives

| 案 | 評価 |
| --- | --- |
| 支出の鍵をGroup Managementの鍵Providerへ足す | 不採用。Contextの鍵Scopeが混ざる（#307の却下理由と同じ） |
| 支出専用のPoolを作る | 不採用。登録と一覧は業務の短いTransactionで、Group Managementと同じ取得順に収まる。Poolを増やすと接続数と取得順の検証が増える |
| 再送照合用の鍵を起動時にまとめて作る | 不採用。Groupは起動後に増えるので、Group単位の鍵は最初の登録で発行する必要がある（ADR-1 §4） |

## Consequences

- `dev:auth`で、ログインした本人が支出を登録し、一覧で読める。後続の画面（#390・#391）が使える。
- 一度起動した開発DBは、従来どおり次の起動の前に明示resetが要る。
- 残Risk:
  - 開発用Providerの成功は、実Providerの耐久性・同時発行・期限の証拠にならない。永続する鍵とその期限は、Production Gateで決める。
  - 業務Poolを共有するので、支出の処理が混むとGroupの操作も`SERVICE_UNAVAILABLE`になりうる（開発に限る）。
  - 登録と一覧にRate limitはない（ADR-2 §5。Production Gateで決める）。

## Rollback / Review Trigger

次の変更を行う場合は、このADRを更新し、Security評価を行う。

- 支出の鍵の用途や鍵版の追加、Migrationの追加、Poolの追加や上限の変更
- 開発Dataや開発鍵の永続化
- 通常main・Productionへの接続

元へ戻す場合は、開発Compositionの注入を外す。Migration 0015は、使い捨てDBをresetして取り除く。

## Implementation

[#389](https://github.com/takeshi-arihori/kakei_app/issues/389)（このADRを同梱）: Decision 1〜3と実装の具体化の全部。HTTP経由の実PG17の検証は[`expense-recording-local-runtime.integration.spec.ts`](../../apps/api/test/expense-recording-local-runtime.integration.spec.ts)、鍵Providerは[`expense-recording-development-keys.spec.ts`](../../apps/api/dev/expense-recording-development-keys.spec.ts)、隔離は`architecture-dependencies.spec.ts`で確かめる。

[#433](https://github.com/takeshi-arihori/kakei_app/issues/433): 訂正・取消・詳細の接続（Decision 3の範囲内）とMigration 0016の適用（Amended By）。固定Codeへ`EXPENSE_CHANGE_UNAVAILABLE`（訂正・取消の障害、または結果不明）と`EXPENSE_DETAIL_UNAVAILABLE`（1件の詳細の障害）を足した。検証は同じ結合Test。
