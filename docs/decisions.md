# 設計判断の記録

設計書(docs/requirements.md)から変えた点や、決めた初期値を日付つきで追記する。

## 2026-12-16
- 設計書と進捗ファイルをリポジトリ直下から `docs/` に移し、本ファイルを新規作成した(CLAUDE.md・設計書の記述に合わせるため)
- GitHub リポジトリ名は `baseball-form-analyzer`(アカウント kyou-tan、公開)。Pages の URL は https://kyou-tan.github.io/baseball-form-analyzer/ になる予定
- コードの LICENSE(MIT)の著作権者表記は `kyou-tan`
- prep/ の Python 環境は標準の venv(`prep/.venv`、requirements.txt で管理)。Python 3.14.6。C3D 系ライブラリが 3.14 に未対応なら作り直す
- 【Vite を 7 系、Vitest を 3 系に固定し、rollup を WASM 版に置き換え】この PC の Windows Application Control が、Vite 8(rolldown)と Vite 7(rollup)のネイティブ部品(`.node`)の読み込みをブロックしたため。`web/package.json` の `overrides` で `rollup` を `npm:@rollup/wasm-node` にした(ネイティブ部品なし、build と vitest の成功を確認)。ポリシー自体は変更していない。Vite 8 系に戻すときは、ブロックが解消しているか先に確認する。TypeScript 7(ネイティブ版 tsc)は問題なく動いた
- 書き出し解析JSONの除外ルール: `.gitignore` で `exports/`、`*.pose.json`、`*.analysis.json` を除外する。解析結果を書き出すときはこのどれかの名前・場所にする(設計書は「書き出した解析結果JSON」としか書いていなかったため具体化)
- `web/public/references/` と `web/public/motions/` は、空フォルダを残すため `.gitkeep` を置いた(OBP由来データを置く時点で LICENSE を同じフォルダに追加する)
- `prep/requirements.txt` は pytest のみで開始。numpy・matplotlib・jupyter などはステップ2以降で必要になった時点で追加する
