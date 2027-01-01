# Issue436 支出の訂正の表示Evidence

[Task #436](https://github.com/takeshi-arihori/kakei_app/issues/436)の画面を、認証付きE2Eと同じ構成（実API・実PostgreSQL 17・合成の利用者2人）で撮影した画像です。支出の内容・金額・理由はすべて合成値です。

- [詳細の操作](expense-detail-actions-390.png): 訂正と取消ができる人に出る、2つの入口。
- [競合の案内](expense-correct-conflict-390.png): 先に訂正されていたため、訂正しなかったという案内、送った内容の控え、最新に入れ替えたForm。
- [退出した人の知らせ](expense-correct-form-390.png): その後に金額を入力し直し、訂正のボタンの上に知らせが出た状態。入力し直すと、競合の案内は消える。
- [結果不明](expense-correct-retry-390.png): 入力を固定し、再試行と「やめて最新を確認する」を出した状態。
- [訂正の完了](expense-corrected-390.png): 完了と、詳細・一覧へのLink。

退出の公開操作がまだないため、退出した人は、E2Eと同じく参加者の応答から1人を除いて再現しました。Chromium（Playwright 1.63.0）、幅390px。詳細と退出した人の知らせはPage全体。Next.jsの開発用の印は隠しました。Keyboard、320px幅、200%拡大、axeは[E2E](../../../apps/web/e2e-auth/expense-correction.e2e.ts)を正本とします。

2027-01-01 Reviewer: AI visual inspection。全5画像を表示し、欠落・重なり・情報漏洩がないことを確認しました。利用者の確認を主張するものではありません。OwnerはRepository Maintainerで、画面を変える後続PRで置換または削除します。
