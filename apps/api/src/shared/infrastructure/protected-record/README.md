# 保存レコードの保護基盤

このAPI内Moduleは、ADR #55で採用した、特定Providerに依存しない保存レコードの保護境界を実装します。Canonical AADの符号化・検証、AES-256-GCMによる暗号化・復号、Contextごとの鍵と一意なNonceを取得するPortを提供します。業務認可、永続化、具体的なKMS／Providerの選定、永続的なAlert配送、Audit保存、本番への接続は担当しません。

## 鍵とNonceの契約

`ProtectedRecordKeyPort.allocateForSeal`は、Group・Context・鍵Versionの組ごとに、一意な96-bit Nonceと単調増加する暗号化回数を原子的に割り当てる必要があります。呼出し側はCodecへNonceを指定できません。ProviderがCounterの後退や鍵の喪失を明示的に報告すると、Codecは鍵のRotationを要求し、外部には`ProtectedRecordUnavailable`だけを返します。

Codecは暗号化回数が`2^31`に達するとRotationを要求し、`2^32`以上の割当を拒否します。`readKey`は、認証対象と完全一致する鍵Versionについて、現行鍵または旧鍵を返せます。これによりRotation中は両Versionを読み取れます。原子性、Counterの永続状態、鍵のLifecycleは具体的なProviderの責務です。

保存レコードの暗号鍵とBlind IndexのDigestは、別のBrand型とPortで区別します。Digestの用途にはVersionを付け、Membership、Actor Access、operation locator、Fingerprintの名前空間をまたいで再利用しません。

Group Managementの不変履歴は、Membership変更、Invitation変更、Group終了で異なるAADのRecord種別を使います。Group終了履歴は、RandomなGroup ID、論理Record ID、Aggregate Versionに束縛され、Close Intent・Receipt・Actorの各値は暗号化されたまま保持されます。

Expense Recordingの支出は、`contextName: expense-recording`、Record種別`expense`、支出IDを論理Record IDとするAADを使います。鍵はGroup Managementと共有せず、同じGroupでもContextごとに分けます。

## 失敗とAlertの境界

不正または非CanonicalなAAD、Metadataの不一致、鍵の利用不能、Nonce／Tag長の不正、認証失敗は、すべて同じ汎用Errorである`ProtectedRecordUnavailable`を返します。任意のAlert Callbackへ渡すのは操作種別と固定Codeだけです。ID、Payload、Ciphertext、Nonce、Tag、鍵は渡しません。永続的なAlert配送は後続の本番Gateです。

## 配置と利用箇所

暗号処理は`apps/api/src/shared/infrastructure/protected-record`へ配置します。Group ManagementのPostgreSQL保存・読取・アクセス判定Adapterと、Expense Recordingの支出の暗号化・復号、それらの結合Testが利用します。WebやWorkerの利用者はなく、複数Applicationで共有する独立Packageは不要なため廃止しました。暗号化・復号と既存Testは維持します。

用途別Digestの型とPortは`../../application/purpose-separated-digest.ts`へ分離します。Group Management Applicationはこの契約だけを直接参照し、Node.js暗号実装へ依存しません。共有Infrastructureは共有Applicationへ依存できますが、各Contextの内部へ依存しません。Domain・Presentationから共有技術基盤への依存も許可しません。

共有Moduleは、ADR #55のCanonical AAD・Envelope・Key／Nonce契約を保持します。Settlementの採用済みAAD形式と固定Vectorも維持しますが、Settlementの保存Adapterや本番Compositionを新たに接続するものではありません。具体Providerと本番接続のGateは引き続き別Taskです。
