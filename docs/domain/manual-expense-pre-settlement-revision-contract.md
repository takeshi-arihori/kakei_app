# 精算前の手入力支出の訂正と取消の契約

[Task #425](https://github.com/takeshi-arihori/kakei_app/issues/425)は、[ADR 精算前の手入力支出の訂正と取消](../adr/manual-expense-correction-and-cancellation.md)の業務Ruleを`GroupExpense`へ反映する。未精算の支出の操作であり、精算から外れた支出を含む。精算の状態は[支出の精算の状態と履歴の契約](expense-settlement-state-contract.md)が、却下後の金額訂正は[手入力支出の履歴付き金額訂正と版](manual-expense-amount-correction-contract.md)が扱う。

## 所有と固定事実

`GroupExpense`が、現在の内容、`initialSnapshot`（登録時の内容）、版、状態、`preSettlementRevisions`（訂正と取消の履歴）を所有する。支出ID、Group、登録者、登録時の参加者と参加順は、訂正しても変わらない。状態は履歴から導き、最後の記録が取消なら`Cancelled`、それ以外は`Registered`とする。

## 契約とTest Trace

Testは`apps/api/src/expense-recording/domain/pre-settlement-expense-revision.spec.ts`。

| ID | 条件 | 主なTest |
| --- | --- | --- |
| PR-PRE-1 | Applicationが、本人性、在籍、Groupの状態、Ownerかどうかを同じ判断点で確かめ、手入力の支出であることを保証する。金額の下限（1円）と発生日の上限（今日）も確かめる | Domainの対象外（#426・#427・#430） |
| PR-PRE-2 | 操作者は、登録者（安定識別子の一致）または現在のOwner | PR-FAIL-1 |
| PR-PRE-3 | 理由は`null`、または「内容」と同じ条件の1〜50文字 | PR-FAIL-3 |
| PR-POST-1 | 訂正は全項目を置き換え、登録と同じ配賦で負担額を計算し直す | 全項目、1項目ずつ、並び替え、Owner、再参加した登録者 |
| PR-POST-2 | 取消は内容を変えず、状態を`Cancelled`にする | 登録者とOwner |
| PR-POST-3 | 成功ごとに版が1つ進み、種別・操作者・時刻・理由・前後の内容を持つ記録が1件増える | 訂正から取消までの履歴、書換え不可 |
| PR-INV-1 | 元のRoot、登録時の内容、以前の記録は変わらない | PR-POST-1・PR-POST-3、拒否時の不変 |
| PR-INV-2 | 既存の操作は、精算前の履歴を落とさない。混ざる場合の扱いが未決の操作は拒否する | 却下後の金額訂正での保持、相互の拒否 |

PR-FAILは、次の順に確かめ、最初の違反で拒否する。拒否では何も変わらない。

| ID | 順 | Code | 条件 |
| --- | --- | --- | --- |
| PR-FAIL-1 | 1 | `ACTOR_NOT_SOURCE_OWNER_OR_OWNER` | 登録者でも現在のOwnerでもない（識別子が空なら`IDENTIFIER_EMPTY`） |
| PR-FAIL-2 | 2 | `EXPENSE_VERSION_CONFLICT` | 期待する版が現在と違う |
| PR-FAIL-2 | 3 | `EXPENSE_CANCELLED` | 取消済み |
| PR-FAIL-2 | 4 | `EXPENSE_IN_SETTLEMENT`／`EXPENSE_SETTLED` | 精算中、または精算済み（#453） |
| PR-FAIL-2 | 5 | `EXPENSE_NOT_CORRECTABLE` | 却下後の金額訂正、またはReceiptによる変更の履歴がある |
| PR-FAIL-2 | 6 | `CORRECTION_LIMIT_REACHED` | 訂正が50回に達している。取消には適用しない |
| PR-FAIL-3 | 7 | `IDENTIFIER_EMPTY`／`JOIN_ORDER_INVALID`／`REVISION_REASON_INVALID`／`UTC_INSTANT_INVALID` | 操作者の参加者番号など、理由、時刻が履歴に残せない |
| PR-FAIL-3 | 8 | `PARTICIPANT_SET_MISMATCH` | 割合の対象が、登録時の参加者と過不足なく一致しない |
| PR-FAIL-3 | 9 | 登録と同じCode | 金額、発生日、内容、割合、実支払者の違反 |
| PR-FAIL-3 | 10 | `CORRECTION_UNCHANGED` | 理由のほかに何も変わらない |

## 後続への境界

- 時刻の順は検査しない。時計が戻ることがあるので、順序は版で決める。
- Domainの成功は、保存の先着や在籍の証拠にならない。版のCASと再送は#429・#430が担う。
- 履歴の保存形式（schema版2、#428。精算の出来事もある支出は版3、#455）は、復号するたびに登録と各操作を順に再生する。上の条件を厳しくすると、保存済みの支出を読めなくなる。
- 却下後の金額訂正は、精算前の履歴を保って受け付けるが、取り消した支出と、精算の出来事を持つ支出は拒否する。逆に、却下後の訂正がある支出への精算前の操作は、扱いを決めるまで拒否する。
- Receipt由来の支出を作る操作は、手入力との区別を`GroupExpense`に残さない。履歴だけでは見分けられない場合があるので、PR-PRE-1が必要になる。
