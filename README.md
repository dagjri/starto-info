# STARTO.INFO (GitHub Pages版)

登録したSTARTOの人の新着情報と公式リンクをまとめる非公式サイトです。

## 構成

- `index.html` : サイト本体。ビルド不要で、`data.json` を読み込んで表示します。
- `data.json` : グループ・メンバー・ソロの名簿、新着、近い予定、公式リンクのデータです。
- `scripts/update.mjs` : 公開されている公式ページを確認して、新着を `data.json` に取り込むスクリプトです。外部ライブラリは使いません。
- `.github/workflows/update.yml` : 6時間ごとに更新スクリプトを実行し、変化があったときだけ `data.json` をコミットします。

## 更新の仕組み

GitHub Actions が6時間ごとに公式サイト（starto.jp、ファミクラストア、STARTOコーポレート）の公開ページを確認します。新しい情報があれば `data.json` に追加され、GitHub Pages の表示にも反映されます。取得に失敗したときは既存のデータをそのまま残します。

ファンクラブ会員ページや有料webの中身など、ログインが必要な情報は自動検知しません。人物ページの公式リンクから確認してください。

## 登録について

推しの登録と既読は、開いた端末のブラウザ（localStorage）に保存されます。端末同士では共有されません。

## 手元で確認する

```sh
node scripts/update.mjs
python3 -m http.server 8000
```

ブラウザで `http://localhost:8000/` を開くと表示を確認できます。
