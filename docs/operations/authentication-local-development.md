# localhostの使い捨て認証環境

Knowledge State: Confirmed。採用範囲は[HTTP ADR](../adr/authentication-http-and-development-boundary.md)と[HTTP契約](../security/authentication-http-boundary.md)、Group Managementと業務GraphQLの接続は[開発Composition ADR](../adr/development-composition-group-management.md)（#307）と[業務GraphQLの認証境界ADR](../adr/business-graphql-authentication-boundary.md)（#304）、招待コードと招待保存の接続は[招待の開発Composition ADR](../adr/development-composition-recipient-invitation.md)（#338）、Group概要と招待取消の接続は同ADR Decision 6の範囲（#361）で、契約は[概要と招待取消のADR](../adr/group-overview-and-owner-invitation-cancel-contract.md)、支出の登録と一覧の接続は[支出の開発Composition ADR](../adr/development-composition-expense-recording.md)（#389）。本番Provider、永続する開発鍵、実Google Browser操作の完了は主張しない。実Google Clientと画面の手動検証は[#219](https://github.com/takeshi-arihori/kakei_app/issues/219)。

## 起動条件

Node 24以上、PostgreSQL 17、Browser Origin `http://localhost:3000`、API待受 `127.0.0.1:3001`を使う。`NODE_ENV=production`、異なるOrigin/待受Port、loopback以外のDB URL、末尾`_auth_dev`以外のDB、Google Client ID未設定、既存の非空認証状態、他の稼働processは拒否する。通常の`DATABASE_URL`へfallbackしない。

`.env.example`の公開可能な変数名を参考に、専用環境変数をOperatorが設定する。環境ファイルの自動読込や値の表示は行わない。Google Client IDは公開識別子だが、本番や他環境の値を誤用しない。Token/Cookie/秘密鍵を環境Templateへ書かない。

```bash
# 専用の新しい空DBをOperatorが用意してから、その接続先を設定する。
export AUTH_DEV_DATABASE_URL='postgresql://local-user:local-password@127.0.0.1:5432/kakei_auth_dev'
export GOOGLE_CLIENT_ID='your-client-id.apps.googleusercontent.com'
export NODE_ENV=development
pnpm -C apps/api db:auth-dev:migrate
pnpm -C apps/api dev:auth
# 別のterminalで実行する。
pnpm -C apps/web dev
```

例の接続値は説明用であり、自動DB作成・認証情報の配布ではない。`db:auth-dev:migrate`は明示操作として、Group Management Migration 0001〜0004・0010・0012・0013、認証Migration 5〜9・11・14、Expense Recording Migration 0015を版の順に、既存のChecksum台帳で原子的に適用する。稼働leaseがあれば拒否し、DB作成/drop/resetをしない。

**#338より前に一度でも起動した開発DB（#314の構成を含む）は、Migrationの前に下の明示resetを行う。** Groupが1件でもあると0013が中断し、Runnerが未適用の版をまとめてrollbackするので、`db:auth-dev:migrate`は`AUTH_DEVELOPMENT_MIGRATION_FAILED`だけを出して失敗する（どの版も適用されない）。Groupがなくても、初期化済みの鍵状態で開発APIの起動が拒否される。この専用DBのGroup業務Dataは開発で作る使い捨てDataだけとし、実在の金融Dataを入れない。

Webは`next dev --hostname 127.0.0.1`で待受け、開発時だけ相対`/auth/*`を固定APIへ転送する。ClientはAPIの別Origin URLや独自Forwarded値を使わない。元のOriginを維持し、Session発行とAttempt削除の複数Set-Cookieを扱う。転送先への接続障害は詳細をLogへ出さずno-storeの503 Envelopeで返す。ProductionのWebから開発APIへ転送しない。Peerはproxy経由の接続Peerに集約され、Peer予算は開発利用全体で共有する。

## processの有効期間

専用advisory leaseを保持したprocessだけが、空の認証状態を独立したOS乱数鍵・新epochで初期化する。同じguard Transactionで、Group Managementの全業務表（`group_actor_membership_index`を含む）が空で`group_operation_locator_key_state`が未初期化であることを確かめ、processのGroup鍵版で初期化する。どちらかが非空・初期化済み、またはGroupの表がなければ起動を拒否する。同じguard Transactionで、招待コードの2用途（検索・状態MAC）を認証鍵のprocess世代で初期化し、再送proofの鍵状態（`group_recipient_code_proof_key_state`）が未初期化であることを確かめてGroup鍵のprocess世代を設定する。招待の表（`authentication.recipient_code`、`group_recipient_invitation_audit_record`、`group_invitation_recipient_index`）と招待Rateの表（`authentication_http.invitation_rate_policy`・`invitation_rate_window`）も非空なら起動を拒否する。支出の表（`expense_aggregate_record`、`expense_operation_locator`）も、非空、または表がなければ起動を拒否する。招待Rateのpolicy行は、guard Transactionのcommit後に作る。Group鍵（Group別DEK、用途別HMAC、operation locator、Actor単位Group索引、宛先索引、再送proof、Group別の招待Audit）は認証鍵とMaterialを共有しない独立した使い捨て鍵で、許可List外の用途を配らない。招待コードの鍵（検索・Audit、codeIdごとの状態MAC）と招待Rate鍵も、認証の他の用途・HTTP Rate鍵と独立した使い捨て鍵である。支出の鍵（Group別DEKと、Group別・用途別の再送照合用HMAC）も、認証・Groupの鍵とMaterialを共有しない。再送照合用の鍵は、そのGroupの最初の登録で発行する。各DEKのNonceはprocess内の単調Counterで割当し、外側DB rollbackでも戻さない。閾値到達時は自動で同じ鍵を再生成せず拒否する。署名検証は実Google SDK、保存は実pg Storeを使う。Test-only Provider/固定Identity/認証bypassを開発入口へImportしない。

この入口だけが`/graphql`の業務Operation（`createGroup`・`myGroups`、Group概要`group`・招待取消`cancelInvitation`〔#361〕、支出の登録`registerExpense`・一覧`groupExpenses`〔#389〕）と招待の7操作（`issueRecipientCode`・`myRecipientCode`・`revokeRecipientCode`・`createInvitationFromRecipientCode`・`myPendingInvitations`・`acceptInvitation`。#246の公開契約）へ、本人性能力・Group Management・支出・招待コード・招待Rateを注入する。業務Transactionは認証Pool（max 8）と別の業務Pool（max 4、`application_name=kakei-group-disposable-development`）で、認証leaseの内側に開始・commitする。取得順は認証→業務に固定する。業務接続の待機は1秒、Lock待機は2秒、Statementは4秒を上限とし、超えたOperationは`SERVICE_UNAVAILABLE`になる。業務接続を取得できなかったOperationは認証leaseもrollbackする。Group概要と招待取消も業務Poolだけを使い、招待Rateを予約しない（概要と招待取消のADR 5A）。支出の登録と一覧も同じ業務Poolと上限を使い、Rateを予約しない。取消は作成・受諾と同じWriterで保存し、宛先索引を同じcommitで置き換える。招待Rateは別の3本目のPool（max 2、`application_name=kakei-invitation-rate-disposable-development`、接続待機1秒、query上限3秒、Lock 1秒・Statement 2秒・Transaction 3秒）で、取得順は認証→Rate→業務になる。予約の超過は`RATE_LIMITED`、予約の障害とRate Poolの接続待機超過は`SERVICE_UNAVAILABLE`で、どちらも業務を実行しない。超過では、どの操作も業務・idleの延長・Auditを行わない。障害と接続待機超過では、一覧・受諾は認証lease、コード入力は専用leaseをrollbackし、Auditを書かない。コード3操作は専用leaseをrollbackした後、予約なし・idle非延長の別のinspect leaseで、本人の固定拒否Audit（`recipient-code-*/deny/restart-required`）と、そのSession確認の`inspect/allow/success`をcommitする（[#240の設計](../security/invitation-code-lifecycle.md)。このinspect leaseが予約しないのは[#332](https://github.com/takeshi-arihori/kakei_app/issues/332)。`activity`のallow Auditとidleの延長はない）。招待コードの専用leaseとコード入力は認証Poolの接続で動き（Lock 2秒、Statement 4秒、Transaction全体8秒）、コード入力のGroup保存も同じ認証接続で行う。通常APIの`dev`/Production `start`はこの入口を選ばず、認証能力未接続の4経路は503、業務Operationは`SERVICE_UNAVAILABLE`を返す。API Production buildは`dev/`を除外し、開発Sourceは別にtypecheck/lint/Architecture/unit testを実行する。

lease接続の切断またはProbe失敗時はHTTP受付・業務GraphQL（概要・取消・支出を含む）・招待の7操作を停止し、認証鍵（招待コード・招待Rateの鍵を含む）、Group鍵、支出の鍵を破棄する。SIGINT/SIGTERMでも受付停止→鍵破棄→認証Pool・招待Rate Pool・業務Poolのendの順に解放する。起動/環境/SQL/SDK例外の詳細は表示せず、`AUTH_DEVELOPMENT_START_FAILED`または`AUTH_DEVELOPMENT_MIGRATION_FAILED`だけを通知する。自分のGroup一覧で索引にhitしたが再認可で否になったGroupは、一覧から除いて`GROUP_LIST_INTEGRITY_ALERT`とそのRandom Group IDだけを通知する（Actor・本文・鍵は出さない）。Group概要でaccess索引にhitしたが再認可で否になったGroupは、`NOT_FOUND`を返して`GROUP_OVERVIEW_INTEGRITY_ALERT`とそのRandom Group IDだけを通知する。本人Pending一覧で宛先索引にhitしたが再認可で否になったGroupも、一覧から除いて`PENDING_INVITATION_LIST_INTEGRITY_ALERT`とそのRandom Group IDだけを通知する。招待コードの内部障害は`RECIPIENT_INVITATION_UNAVAILABLE`だけを通知する。支出の通知は下の表のとおり。どれも、コード原値・入力値・Cookie・Session秘密値・SQLを出さない。繰り返す場合は索引とGroup Recordの不整合として専用DBをresetする。

| 支出の通知（#389） | 意味 | 次に調べるもの |
| --- | --- | --- |
| `EXPENSE_REGISTRATION_UNAVAILABLE` | 登録の障害、または結果不明 | DBの接続、Lock待ち、支出の鍵。登録は同じ`operationId`で再送できる |
| `EXPENSE_LIST_UNAVAILABLE` | 一覧の接続・SQL・在籍確認の障害 | DBの接続、Lock待ち |
| `EXPENSE_RECORD_UNAVAILABLE` | 復号・検証できない支出がある | 支出の行と鍵。そのGroupの一覧は、該当の支出を含む範囲で失敗し続ける |
| `EXPENSE_MEMBERSHIP_UNAVAILABLE` | 在籍確認の準備（Groupの鍵）の障害 | Groupの鍵、lease喪失の有無 |
| `EXPENSE_MEMBERSHIP_INTEGRITY_ALERT`とRandom Group ID | 索引の行が残るのに、閲覧の対象者でない | 索引とGroup Recordの不整合 |

## 終了後の明示reset

鍵は終了で失われる。認証Recordだけでなく初期化済み鍵Metadata/Rate Policy（HTTP・招待）、招待コード、Group Record・招待Audit・宛先索引、支出と再送照合の記録、locatorと再送proofの鍵状態も既存状態として扱い、次のprocessは起動拒否する。以前のCiphertextを新しい鍵で開くことはできず、開発で作ったGroupと支出は保持されない。

再開が必要なOperatorは、API/Web停止、専用DB名・接続先・所有者と他用途Dataがないことを確認し、**その使い捨てDBだけ**をDB管理手段で明示削除・再作成する（認証・Group・支出をまとめてresetする）。その後に上のMigrationと開発APIを起動する。通常起動、Migration、終了処理に自動resetを追加しない。誤操作防止のため、任意のDBを削除できるreset Commandは提供しない。

この例外はlocalhostの使い捨てDataだけに適用する。永続Provider・本番認証・退会/Backup/Restoreの有効化には[本番Gate](authentication-retention-restore.md)の独立したEvidenceを要する。

招待コードの清掃・Actor削除への参加・Restoreは、開発へ接続しない（[招待の開発Composition ADR](../adr/development-composition-recipient-invitation.md) Decision 5・7）。期限切れのコード行とcodeIdごとの状態MAC鍵はprocessの終了またはlease喪失まで残り、そのときに全鍵を破棄する。[招待コードADR](../adr/invitation-code-lifecycle-and-protected-storage.md) Decision 7（R5）の24時間以内の除去は、この開発環境では主張しない。長時間動かすとmemoryと表が単調に増えるので、作業の区切りで停止して明示resetする。

## 支出の登録と一覧を試す

画面（#390・#391）ができるまでは、`/graphql`を直接呼ぶ。Migrationと起動を終え、Webで`http://localhost:3000/login`からログインし、`/groups`でGroupを作った後、同じTabの開発者ToolのConsoleで実行する。金額や内容は合成値だけを使う。

```js
const { csrfToken } = await (await fetch('/auth/session', { headers: { 'X-Kakei-Request': '1' } })).json();
const call = async (query, variables) => (await fetch('/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Kakei-Request': '1', 'X-CSRF-Token': csrfToken }, body: JSON.stringify({ query, variables }) })).json();
const { data: { myGroups } } = await call('{ myGroups { items { groupId } } }');
const groupId = myGroups.items[0].groupId;
const { data: { group } } = await call('query($groupId: ID!) { group(groupId: $groupId) { activeParticipants { participantId } } }', { groupId });
const ids = group.activeParticipants.map((p) => p.participantId);
// 割合は10%刻みで、合計を100にする。
const allocations = ids.map((participantId, i) => ({ participantId, percentage: 10 * (Math.floor(10 / ids.length) + (i < 10 % ids.length ? 1 : 0)) }));
const input = { groupId, operationId: crypto.randomUUID(), occurredOn: '2026-12-01', amount: 1001, description: '合成の買い物', payerParticipantId: ids[0], allocations };
await call('mutation($input: RegisterExpenseInput!) { registerExpense(input: $input) { expenseId } }', { input });
await call('query($groupId: ID!) { groupExpenses(groupId: $groupId) { items { expenseId amount description allocations { percentage burden } } hasMore } }', { groupId });
```

同じ`input`で登録をもう一度送ると同じ`expenseId`が返り、`amount`だけを変えて送ると`OPERATION_MISMATCH`になる。

## HTTP予算の保守

起動後は1分ごとに期限行を500行ずつ、1回の保守で最大20 Batch削除する。現WindowとPolicyは削除せず予算を戻さない。障害または24h以上の遅延は`AUTH_HTTP_RATE_CLEANUP_UNAVAILABLE`だけを通知する。削除前に検出した遅延は同じ保守のBatch間で保持し、その回に超過行を全削除しても1回通知する。次回の保守に過去の遅延は持ち越さない。繰返し発生する場合は受付を停止し、専用環境の接続/容量を調べる。診断へIP、Cookie、Google値、鍵、SQLを出さない。招待Rateの表も同じ間隔・Batchで別に清掃し、障害または24h以上の遅延は`INVITATION_RATE_CLEANUP_UNAVAILABLE`だけを通知する（HTTP予算の通知と区別する）。Productionの監視先・運用容量・Failoverによる巻戻し防止は別Gateである。


## Google画面と手動確認

Webの`.env.local`にAPIと同じ公開Client IDを設定し、Owner管理のGoogle Web Clientへ`http://localhost:3000`（Google推奨の`http://localhost`も）をAuthorized JavaScript Originとして登録します。Client Secretは使用しません。Webを起動して`http://localhost:3000/login`を開き、「Googleログインを準備」→公式Google button→ログイン中→再読込→ログアウトを確認します。Google画面を閉じた後は「ログインを中止」から再開始できます。

認証E2Eは`pnpm --filter @kakei/web test:auth:e2e`。同じ専用fixtureが業務GraphQLの本人性、Group Management（概要・取消を含む）、招待の7操作も接続し、`/groups`の作成・一覧（#315）、`/groups/[groupId]`の概要と招待取消（#362）・Ownerのコード入力（#340）、`/invitations`の招待コード（#339）と届いている招待の受諾（#341）を実PostgreSQL 17で検証する。固定Portを使用するため、通常の開発API/Webは先に止めます。専用Test fixtureは試験所有DBをcleanupしますが、通常devの終了/再起動に自動resetはありません。合成画面/実SDK署名の結果と、実Google本人操作の結果は[UI契約](../security/google-authentication-ui.md)に従い別記録にします。
