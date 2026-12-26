# Mermaid図

このDirectoryにはRepositoryでReviewする正式な設計図と、`tables/`にDBのテーブル図を置く。図の正本形式、Project Ownerのdraw.io入力との境界、承認手順は[図の管理ルール](../engineering/diagram-governance.md)に従う。

## 図一覧

- [共有割り勘の論理Context境界](shared-expense-contexts.mermaid.md): ADR #24で採用した3 Context。条件C1は充足済み。Context間契約の未決部分は残る。
- [Group Management locator v2の保存関係](group-management-locator-storage.mermaid.md): ADR #55／#73／#85とv2 Migrationに従うFKとkey-stateの境界。

## テーブル図

- [全テーブル](tables/kakei-app-tables.drawio): 「認証系」「Group Management」「Expense Recording」の3ページ。Migration 0001〜0015を反映した閲覧用の図で、正本は[認証](../../apps/api/migrations/authentication/)、[Group Management](../../apps/api/migrations/group-management/)、[Expense Recording](../../apps/api/migrations/expense-recording/)のSQL。GitHubでは描画されないので、draw.ioのアプリで開く。

## Template

新しい図は`<kebab-case-name>.mermaid.md`として作成する。

````markdown
# Diagram Title

- Status: Confirmed
- Source of Truth: Repository Mermaid
- Related: GitHub IssueまたはADRのURL
- Last Confirmed: YYYY-MM-DD

```mermaid
flowchart LR
    A[Confirmed concept] --> B[Confirmed outcome]
```
````

`Confirmed`だけを図へ含める。`Proposed`と`Open Question`は関連Issueへ記録し、Project Ownerが採用を承認した後に更新する。
