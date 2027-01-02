# 共有割り勘の論理Context境界

- Status: Confirmed（採用済み3 Contextの範囲のみ）
- Source of Truth: [共有割り勘の設計境界と永続化方針](../adr/shared-expense-domain-boundaries.md#decision)（Accepted、条件C1は充足済み）
- Related: [Task #31](https://github.com/takeshi-arihori/kakei_app/issues/31)、[ADR #24](https://github.com/takeshi-arihori/kakei_app/issues/24)、[Group終了ADR #73](../adr/group-close-consistency-and-retention-boundary.md)、[支出・精算ADR #152](../adr/expense-settlement-consistency-boundary.md)、[支出登録の整合性と保護保存のADR](../adr/expense-registration-consistency-and-protection.md)、[精算前の手入力支出の訂正と取消のADR](../adr/manual-expense-correction-and-cancellation.md)、[精算の申請と承認のADR](../adr/settlement-request-and-approval.md)
- Last Confirmed: 2027-01-02（精算の申請から取り下げまでのContext間Portを追跡。図の3 Context構造は変更なし）

## 図の目的と読み方

ADR #24のDecision 1で採用した3つの論理的なBounded Contextを示す。外枠は共有割り勘アプリの論理的な範囲を表す。内側の3つの箱は、それぞれ独立したContextであり、処理順序や物理的な配置を表さない。

```mermaid
flowchart LR
    subgraph shared_expense["Shared expense: logical context boundaries"]
        group_management["Group Management"]
        expense_recording["Expense Recording"]
        settlement["Settlement"]
    end
```

Group終了についてはADR #73で、Group ManagementがClose Intentを所有し、Expense Recording／Settlementが自Contextの原子的fenceとversion付きReceiptを所有する公開契約をAcceptedした。この図は論理境界だけを表すため、その処理順序や配送方向を矢印として追加しない。手入力支出の登録と参照については、Expense Recordingが在籍確認のPortを定義し、Group Managementが応える契約を[支出登録の整合性と保護保存のADR](../adr/expense-registration-consistency-and-protection.md)でAcceptedした。訂正・取消と詳細の在籍確認も同じ向きで、[精算前の手入力支出の訂正と取消のADR](../adr/manual-expense-correction-and-cancellation.md)でAcceptedした。精算の申請から取り下げまでは、SettlementがPortを定義し、Group Managementが在籍確認に、Expense Recordingが支出の固定と解放に応える契約を[精算の申請と承認のADR](../adr/settlement-request-and-approval.md)でAcceptedした。いずれも矢印では表さない。それ以外のContext間方向、公開契約、依存関係は未決であり、接続契約まで確定したContext Mapは後続の設計対象とする。

## 採用方針との対応

| 表現 | 根拠と意味 |
| --- | --- |
| Group Management、Expense Recording、Settlementの3つの箱 | ADR #24 Decision 1の論理境界。この図は、ADR #35で条件付きAcceptedとなったGroup ManagementのData Owner／Group Aggregateを含め、個別配置を表さない |
| Shared expenseの外枠 | [現行Product Scope](../product/current-model.md)の共有割り勘アプリ。DeploymentやDatabaseの境界ではない |
| 物理配置を描かない | ADR #24 Decision 2はMVPでModular Monolithを許容する。3 Contextは3 Microserviceの採用を意味しない |

## 未決事項と実装Gate

ADR #35／#36のGroup Management初回境界、ADR #73のGroup終了Portに加え、ADR #152でER個別Group Expense Root、Settlement Case Rootと不変Revision、予約／精算更新の同期原子的commitを採用した。この図は個別Rootやtransaction構造を描かず、文章のADRを正本とする。[ADR #170](../adr/receipt-category-consistency-boundary.md)でER Receipt Root／個別Category Rootと1Bundle・対応Expense登録原子性を採用した。手入力支出の登録と参照の具体Port／lock順／冪等契約は[支出登録の整合性と保護保存のADR](../adr/expense-registration-consistency-and-protection.md)で、精算前の訂正と取消の分は[精算前の手入力支出の訂正と取消のADR](../adr/manual-expense-correction-and-cancellation.md)で、精算の申請から取り下げまでの分は[精算の申請と承認のADR](../adr/settlement-request-and-approval.md)で採用した。支払・取消・再申請、Receipt、close fenceの具体Context間Port／lock順／冪等契約、Suggestion所有／保存、非同期Projectionは未決であり、この図で採用しない。Group ManagementのRepository Portは[ADR #35](../adr/group-management-consistency-boundary.md)、Group終了契約は[ADR #73](../adr/group-close-consistency-and-retention-boundary.md)を正本とする。

条件C1はOwner Accepted、独立Security Review pass、PR #70のdevelop統合により充足した。依存Persistence実装TaskはC1だけでReadyにせず、S0〜S3とTask固有Gateを満たすまでBacklog／Blocked Yesとする。詳細は[ADRの条件C1](../adr/shared-expense-domain-boundaries.md#承認条件-c1-snapshot-revisionの保護と保存)と[設計Gate](../product/design-gates.md)で追跡する。

文章のAccepted Decisionを図より優先する。[図の管理ルール](../engineering/diagram-governance.md)に従い、draw.ioを参照・変更・自動変換せず、Accepted ADRから作成した。
