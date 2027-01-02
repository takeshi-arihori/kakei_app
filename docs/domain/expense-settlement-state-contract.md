# 支出の精算の状態と履歴の契約

[Task #453](https://github.com/takeshi-arihori/kakei_app/issues/453)は、[ADR 精算の申請と承認](../adr/settlement-request-and-approval.md)の§1・§3・§4・§13を`GroupExpense`へ反映する。支出が精算の対象になる、外れる、終わる操作を扱う。精算そのもの（申請、承認、却下、取り下げ）はSettlementが所有する。

## 所有と固定事実

`GroupExpense`が`settlementEvents`（精算の出来事の履歴）を所有する。状態は最後の出来事から求め、別に持たない。

| 状態 | 最後の出来事 | 訂正・取消 | 精算の対象にする |
| --- | --- | --- | --- |
| `Unsettled`（未精算） | なし、`Released` | できる | できる |
| `InSettlement`（精算中） | `Started` | できない | できない |
| `Settled`（精算済み） | `Completed` | できない | できない |

- 出来事は版、種別、時刻、Case IDだけを持つ。支出の内容は変わらないので、重ねて持たない。
- 訂正と取消の履歴（`preSettlementRevisions`）とは別の型と読み口にし、版の番号を共有する。1つの版は、どちらか一方の記録にだけ現れる。
- Case IDは、Settlementの型を参照しない値として持つ。

## 契約とTest Trace

Testは`apps/api/src/expense-recording/domain/expense-settlement-event.spec.ts`。Receiptによる変更の履歴がある支出の拒否（ST-FAIL-1の順5）だけは、同じ支出を用意する`pre-settlement-expense-revision.spec.ts`に置く。

| ID | 条件 | 主なTest |
| --- | --- | --- |
| ST-PRE-1 | Applicationが、在籍、精算の側の資格と状態、手入力の支出であることを確かめ、支出と精算を同じcommitで保存する | Domainの対象外（#456・#461） |
| ST-POST-1 | `startSettlement`は、未精算の支出を精算中にし、`Started`を1件残す | 状態、履歴 |
| ST-POST-2 | `releaseFromSettlement`は未精算へ戻して`Released`を、`completeSettlement`は精算済みにして`Completed`を1件残す | 状態、履歴、別の精算への再選択 |
| ST-POST-3 | `settleAtOnce`は、申請と同時に終わる場合に、未精算から精算済みにする。`Completed`だけを残す | 状態、履歴 |
| ST-POST-4 | 成功ごとに版が1つ進む。支出の内容、登録時の内容、元のRoot、以前の記録は変わらない | 訂正と混ざる履歴、書換え不可 |
| ST-INV-1 | 精算中と精算済みの支出は、訂正も取消もできない。外れた支出は、ふつうの未精算と同じに扱う。訂正の上限は訂正の記録だけで数える | 状態ごとの拒否、外れた後の訂正と取消、152版 |
| ST-INV-2 | 扱いが未決の操作と混ざる場合は、履歴を落とさずに拒否する | 却下後の金額訂正、Receipt由来の変更 |

拒否では何も変わらない。`startSettlement`と`settleAtOnce`は、次の順に確かめる。`canBeSettled`は、順2〜6だけの結果を返す。

| ID | 順 | Code | 条件 |
| --- | --- | --- | --- |
| ST-FAIL-1 | 1 | `EXPENSE_VERSION_CONFLICT` | 期待する版が現在と違う |
| ST-FAIL-1 | 2 | `EXPENSE_CANCELLED` | 取消済み |
| ST-FAIL-1 | 3 | `EXPENSE_IN_SETTLEMENT` | 精算中 |
| ST-FAIL-1 | 4 | `EXPENSE_SETTLED` | 精算済み |
| ST-FAIL-1 | 5 | `EXPENSE_NOT_SETTLEABLE` | 却下後の金額訂正、またはReceiptによる変更の履歴がある |
| ST-FAIL-1 | 6 | `SETTLEMENT_START_LIMIT_REACHED` | 50回対象になった。訂正と取消は止めない |
| ST-FAIL-3 | 7 | `CASE_REFERENCE_INVALID`／`UTC_INSTANT_INVALID` | Case IDまたは時刻が履歴に残せない |

`releaseFromSettlement`と`completeSettlement`は、指定した精算の精算中でなければ`EXPENSE_NOT_IN_SETTLEMENT`（ST-FAIL-2）、時刻が不正なら`UTC_INSTANT_INVALID`（ST-FAIL-3）で拒否する。精算中の支出はほかの操作で変わらないので、期待する版は受け取らない。

## 後続への境界

- 1つの支出の版は最大152（登録1、訂正50、取消1、精算の出来事100）になる。
- 精算の出来事を1件でも持つ支出は、schema版3で保存する（#455）。復号するたびに、訂正・取消と精算の出来事を版の順に再生する。上の条件を厳しくすると、保存済みの支出を読めなくなる。
- 平文の「精算に選べるか」は`canBeSettled`から求め、復号した支出と違えば読まない（#455）。50回の上限などの条件を変えると、保存済みの値と合わなくなる。
- 訂正・取消の拒否（`EXPENSE_IN_SETTLEMENT`・`EXPENSE_SETTLED`）の公開Errorへの写像は#456で足す。それまでは精算の操作がどこにも接続されていないので、この拒否は起きない。
- 却下された精算の対象は、取り下げるまで精算中のままになる。同じ精算での訂正と再申請は、再申請のEpicで決める。[却下後の金額訂正](manual-expense-amount-correction-contract.md)は、それまで精算の出来事を持つ支出では拒否する。
- Receipt由来の支出のRuleは変えない。保存の経路がないので、精算の対象にもならない。Receiptの変更がまだない支出は履歴で見分けられないので、ST-PRE-1が必要になる。
- 時刻の順は検査しない。順序は版で決める。同じ精算が同じ支出を2度対象にしないことは、Settlementが保証する。
