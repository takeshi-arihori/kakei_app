# Issue435 支出の取消の表示Evidence

[Task #435](https://github.com/takeshi-arihori/kakei_app/issues/435)の画面を、認証付きE2Eと同じ構成（実API・実PostgreSQL 17・合成の利用者2人）で撮影した画像です。支出の内容・金額・理由はすべて合成値です。

- [取消の確認](expense-cancel-dialog-390.png): 「理由を書く」を開いて理由を入れた状態。退出した人を含む支出の警告を出すため、Serverの判定だけをE2Eと同じ方法で変えている。
- [取消の後の詳細](expense-cancelled-390.png): 結果の案内、「取消済み」の印、取消の履歴。

撮影の後、[#436](../issue-436/README.md)で、詳細の「支出を取り消す」の上に「支出を訂正する」が加わりました。取消のdialogは変わりません。

Chromium（Playwright 1.63.0）、幅390px。取消の後の詳細はPage全体。Next.jsの開発用の印は隠しました。Keyboard、320px幅、200%拡大、axeは[E2E](../../../apps/web/e2e-auth/expense-cancellation.e2e.ts)を正本とします。

2027-01-01 Reviewer: AI visual inspection。全2画像を表示し、欠落・重なり・情報漏洩がないことを確認しました。利用者の確認を主張するものではありません。OwnerはRepository Maintainerで、画面を変える後続PRで置換または削除します。
