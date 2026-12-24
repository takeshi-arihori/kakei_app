# テーブル図をdraw.ioで管理する

- Status: Accepted
- Owner: Project Owner（takeshi-arihori）
- 承認日: 2026-12-24（Decision 1〜3）、2026-12-25（Decision 4）
- Decision Check: 方針変更あり（Accepted ADRの一部変更）
- 承認記録: [Issue #370](https://github.com/takeshi-arihori/kakei_app/issues/370#issuecomment-8037040159)（Owner会話承認。Decision 1〜3を採用）、[同Issue](https://github.com/takeshi-arihori/kakei_app/issues/370#issuecomment-8037170509)（Owner会話承認。Decision 4を採用）
- Amends: [Mermaid図をRepository正本とする](mermaid-diagram-source-of-truth.md)のうち、draw.ioの位置づけとAIによる変更の禁止を、テーブル図についてだけ変える。設計図の正本、文章を図より優先する規則、draw.ioとMermaidを自動同期しない規則は変えない

## Context

DBのテーブル全体を、draw.ioの図で見られるようにしたいというOwnerの要望がある。設計図とIssue内の図は、引き続きMermaidで管理する。

[Mermaid図をRepository正本とする](mermaid-diagram-source-of-truth.md)は、draw.ioをProject Ownerの検討用入力とし、AIはdraw.ioファイルを変更しないと定めていた。そのままでは、AIがテーブル図を作ることも更新することもできない。

テーブルの列と制約の正本は`apps/api/migrations/`のSQLである。Migration 0001〜0014は31テーブルを作るが、全体を一覧できる図はなかった。既存の[Group Management locator v2の保存関係](../diagrams/group-management-locator-storage.mermaid.md)は、設計の説明に必要な一部のテーブルと列に絞っている。

## Decision

1. DBのテーブル図だけを、draw.ioで管理する。AIも作成・更新できる。設計図（境界、状態遷移、Sequenceなど）とIssue内の図は、Mermaidのままとする。設計の説明に使う既存の`erDiagram`も残す。
2. テーブルの正本は`apps/api/migrations/`のSQLとする。テーブル図はSQLから起こした閲覧用の図で、食い違ったらSQLに合わせて図を直す。
3. 既存の`docs/modering/kakei_app.drawio`は、Ownerの検討用入力のままとする。AIは変更しない。
4. テーブル、列、型、NULL可否、主キー、外部キー、一意制約、一意Indexのいずれかを変えるMigrationのPRは、同じPRでテーブル図も更新する。

### 実装時の具体化

Decisionの範囲内で実装者が決めたもので、Ownerの個別の承認は得ていない。容易に戻せるので、変更に新しいADRは要らない。現行の内容は[図の管理ルール](../engineering/diagram-governance.md#テーブル図)に置く。

- 置き場所は`docs/diagrams/tables/<名前>.drawio`とする。
- 非圧縮のXMLで保存する。
- テーブル、列、型、NULL可否、主キー、外部キー、一意制約、一意Indexを載せる。

## Alternativesと理由

| 不採用案 | 理由 |
| --- | --- |
| 何も変えず、Ownerがテーブル図を描く | Migrationのたびに手作業が要り、図が古くなりやすい |
| Mermaidの`erDiagram`でテーブル図を作る | 31テーブルを1枚で見るときに配置を調整できず読みにくい。Ownerはdraw.ioを希望している |
| 設計図もすべてdraw.ioへ移す | 文章と一緒にReviewしにくい。Ownerも、設計はMermaidの継続を希望している |
| draw.ioのテーブル図を正本にする | SQLとの二重正本になる |

## Consequences・Implementation

- [図の管理ルール](../engineering/diagram-governance.md)、[現行モデル](../product/current-model.md)のDiagram Convention、[図一覧](../diagrams/README.md)、[開発ガイド](../engineering/README.md)を同期する。AIによるdraw.ioの変更を禁じるSkillなどの記述は、Ownerの検討用入力に対する規則だと分かるようにする。
- 最初のテーブル図として[kakei-app-tables.drawio](../diagrams/tables/kakei-app-tables.drawio)を追加する。
- SQLと図の一致はCIで検査しない。Decision 4の更新漏れはReviewで確認する。
- GitHubは`.drawio`を描画しない。見るにはdraw.ioのアプリが要る。
- 列名と型は公開済みのSQLと同じで、新しく公開する情報はない。

## Rollback

DataとMigrationには影響しない。元に戻す場合は、新しいADRで記録したうえで、テーブル図を削除し、ルールの記述を戻す。

## Review Trigger

- テーブル図の更新漏れが繰り返されたとき。自動生成か、CIでの一致検査を検討する。
- テーブル図をGitHub上で直接見る必要が出たとき。
