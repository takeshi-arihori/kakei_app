# 選択支出から固定する精算Snapshotの算術内容

[Task #158](https://github.com/takeshi-arihori/kakei_app/issues/158)の内部Domain契約。[現行モデル](../product/current-model.md)のGroup全体の精算とApproval／Revisionを正本とする。[ADR #152](https://github.com/takeshi-arihori/kakei_app/issues/152)のCase-owned不変Revisionに渡す算術内容の部分能力を実装する。[ADR #24](https://github.com/takeshi-arihori/kakei_app/issues/24)の3 Contextと[ADR #52](https://github.com/takeshi-arihori/kakei_app/issues/52)のParticipant履歴を維持し、新しいDecisionは採用しない。

[Task #452](https://github.com/takeshi-arihori/kakei_app/issues/452)で、支出ごとの発生日・内容・版と、件数・合計の上限を足した。根拠は[Owner承認（2027-01-02）の判断4・7](https://github.com/takeshi-arihori/kakei_app/issues/451#issuecomment-8297462906)。

## 責務と入力

`SettlementSnapshotContent`は同一性や可変Lifecycleを持たない不変Value Object。Group参照と明示選択した支出factsを保持し、Participant別残高、Payment Instruction候補、必要承認者を導出する。値比較はcanonicalに並べた全元factsで行う。派生値は同じ元factsから決定される。

入力はSettlement-ownedなprimitive型`SnapshotExpenseFact`と`SnapshotExpenseAllocation`。他ContextのEntity／Domain型／Tableを参照しない。支出参照、Group、発生日、内容、支出の版、JPY額、実支払者、固定Participant／参加順／割合／負担額を含む。発生日・内容・版は固定した時点の値で、後から支出が変わっても書き換えない。承認する人が、現在の支出を読まずにどの支出かを見分けるために持つ。内容がない支出（Receipt由来など）はnullにする。金額は内部`bigint`、通貨はJPYに固定し、合算がNumberの安全整数を超えても丸めない。公開APIのScalar・Port signature・JSON・保存Schemaをこの型で決めない。

ERは元Expenseと最大剰余配賦を所有する。Settlementは配賦を再計算しない。後続Applicationが、認可された同一Group・同一判断点の未精算支出をERの公開Applicationから取得し、正しい配賦済みfactsとして渡す必要がある。値・集合・保存則の検証は、そのSource確認、本人性、Active状態、fence、期待Expense版、予約commitの証明にならない。

[Task168の手入力金額訂正](manual-expense-amount-correction-contract.md)はERで現在額と負担を版・変更履歴付きで生成する。既存Contentに訂正を伝播させず、後続ApplicationがSourceを再取得して新Contentへ写像する。Source Port／実原子性／通常編集／他FieldのGateは維持する。

ContentはCase／SnapshotのID発番、作成時刻、`previousSnapshotId`、全Revision履歴、Approval／Attempt状態、支出の訂正や予約、保存を扱わない。支出を登録したActorと参加者の表示名は持たない。実Revision化・保存・公開接続の前には、それぞれの契約とGateを満たす必要がある。[ADR #55](https://github.com/takeshi-arihori/kakei_app/issues/55)の保護Record完成を、このplaintext Domain値の存在から推測しない。

## 契約とTest Trace

| ID | 条件と担当 | 観測する検証 |
| --- | --- | --- |
| SSC-PRE1 | 後続Applicationが認可／Source／固定判断点／未精算対象を確認して配賦済みfactsを渡す | 申請は[Use Case](../../apps/api/src/settlement/application/use-cases/request-settlement.ts)（#458）が判定順と全件一致を確かめる。在籍確認は#454のAdapterが応える。支出の固定は#456、同じcommitでの保存は#461で確かめる。factoryを公開Use Caseと扱わない |
| SSC-INV1 | 明示選択のみcopyしてdeep freeze。未選択・後発支出を追加せず元支出を変更しない | 選択外／後発支出、入力・出力deepmutation、旧内容の保持 |
| SSC-INV2 | 各Participantの残高=実支払額合計−負担額合計、総和0。0と過去／再参加IDを保持 | 複数支出相殺、ER端数facts保持、1人／0円／大整数合算、6人の過去union |
| SSC-INV3 | 必要承認者はpayerまたは正割合のunion。参加順で固定し現在membershipで置換しない | payer0%、正割合burden0、相殺後net0を含め、非payer全0%のみ除外 |
| SSC-INV4 | 発生日・内容・版を入力のまま固定し、値比較に含める | 入力のままの保持、固定後の入力・出力mutation、1項目だけ違う内容の不一致 |
| SSC-POST1 | [最少候補の契約](settlement-calculation-contract.md)を再利用し不変候補を保持。全員0なら候補空、承認不要にはしない | #157 solverとの一致、全員0でも必要承認者保持、入力逆順の同一結果 |
| SSC-FAIL1 | 値・集合・保存則・参加順対応が矛盾すればtyped拒否。入力と業務状態を変更しない | 下記拒否コードと拒否前後の入力比較 |

必要承認者をburden額や最終Balanceの非0で絞らない。1円をA50%／B50%／C0%、payer Cへ配賦して負担がA1円／B0円／C0円になってもA・B・C全員が必要。Balance全員0も同様に必要承認者を保持し、全員承認後のNo Payment Required／Archive判定はCaseの後続Taskへ渡す。

支出はIDの文字列比較、allocationとBalance・必要承認者は履歴上の参加順でcanonicalに並べる。これは入力順に依存しない値比較のための内部表現であり、支出の業務表示順を追加するDecisionではない。参加順は[ADR #85](https://github.com/takeshi-arihori/kakei_app/issues/85)のcanonical Group参照で区切った同じGroup内で照合する。同じParticipant IDの異なる参加順や、別IDへの同参加順再利用は矛盾として拒否する。

## 拒否分類

`SnapshotContentInvariantViolation`は次を分類し、入力額・参照・支出の内容をmessageへ出さない。

| コード | 条件 |
| --- | --- |
| GROUP_REFERENCE_INVALID | canonical lowercase UUIDでないGroup参照 |
| SELECTION_EMPTY | 選択支出が0件 |
| SELECTION_LIMIT_EXCEEDED | 選択支出が100件を超える。支出の中身を読む前に判定する |
| TOTAL_AMOUNT_LIMIT_EXCEEDED | 選択支出の合計が2,147,483,647円を超える。支出ごとの値を確かめた後に判定する |
| EXPENSE_REFERENCE_EMPTY / EXPENSE_DUPLICATED | 空／空白のみ／string以外の支出参照、集合内重複 |
| EXPENSE_GROUP_MISMATCH | 選択支出が対象Groupと異なる |
| OCCURRED_ON_INVALID | 発生日が、実在する暦日の`YYYY-MM-DD`でない |
| DESCRIPTION_INVALID | 内容がnullでなく、支出の「内容」の条件（code pointで1〜50文字。前後の空白、制御文字、行・段落区切り、対になっていないサロゲートを含まない）に合わない |
| EXPENSE_VERSION_INVALID | 支出の版が1以上の安全整数でない |
| EXPENSE_AMOUNT_INVALID | 支出額がbigint以外または負 |
| ALLOCATION_COUNT_INVALID | 単支出の固定allocationが1〜4人以外 |
| PAYER_NOT_PARTICIPANT | 実支払者がその支出の固定allocation内に存在しない |
| ALLOCATION_PERCENTAGE_INVALID / ALLOCATION_PERCENTAGE_TOTAL_INVALID | 0〜100の10%刻み違反、合計100%以外 |
| ALLOCATION_BURDEN_INVALID / ALLOCATION_BURDEN_TOTAL_INVALID | 負担がbigint以外・負、負担合計が支出額と異なる |
| ZERO_SHARE_BURDEN_INVALID | 0%のParticipantへ非0負担を与える |
| PARTICIPANT_ORDER_CONFLICT | 支出間でParticipant IDと参加順の対応が矛盾 |

Participantの空参照・無効参加順・単支出内のID／参加順重複は既存`SettlementInvariantViolation`のPARTICIPANT_ID_EMPTY／JOIN_ORDER_INVALID／PARTICIPANT_DUPLICATED／JOIN_ORDER_DUPLICATEDで拒否する。

## 性能・接続前のGateと文書影響

単支出の登録時人数1〜4と、複数支出の歴史上のParticipant unionを区別する。unionを4人へ切り詰めず、人数の上限も足さない。残高集計は選択facts数に比例するが、導出後の最少候補探索は指数的なcostを持つ。公開Snapshot操作へ接続する前に実入力規模・CPU／timeout／制限方針を評価する。6人fixtureや先行8人fixtureは上限の採用ではない。

状態遷移、Context配置、所有権、公開API、保存Schema、保護Record、UI、運用手順は本Taskで変更しない。そのためcurrent-model／Accepted ADR本文／正式図／Schema／Migration／Runbookの更新は不要。予約・Case更新の同期原子的commitはADR #152の後続契約と実Adapterで検証し、本VOの成功を予約成立と扱わない。

最新developで統合された[Settlement Inventory](../product/mvp-web-settlement-payment-inventory.md)に残っていた集約／原子性の旧未決記述は、既存Owner AcceptedなADR #152へ同期する。33操作のPresentation分類は維持し、具体Port・保存・公開接続等の残Gateを解除しない。
