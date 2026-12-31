# Issue434 支出の一覧と詳細の表示Evidence

[Task #434](https://github.com/takeshi-arihori/kakei_app/issues/434)の画面を、認証付きE2Eと同じ構成（実API・実PostgreSQL 17・合成の利用者2人）で撮影した画像です。支出の内容・金額・理由はすべて合成値です。

- [支出の一覧](expense-list-390.png): 「取消済み」「訂正あり」と、詳細へ移る見出し。
- [支出の詳細と変更の履歴](expense-detail-390.png): 訂正して取り消した支出。2版目の「この版の内容」を開いた状態。登録には操作した人を出さない。

Chromium（Playwright 1.63.0）、幅390px、Page全体。Next.jsの開発用の印は隠しました。Keyboard、320px幅、200%拡大、axeは[E2E](../../../apps/web/e2e-auth/expense-detail.e2e.ts)を正本とします。

2026-12-31 Reviewer: AI visual inspection。全2画像を表示し、欠落・重なり・情報漏洩がないことを確認しました。利用者の確認を主張するものではありません。OwnerはRepository Maintainerで、画面を変える後続PRで置換または削除します。
