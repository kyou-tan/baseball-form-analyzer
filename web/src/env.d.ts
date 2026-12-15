/** 開発サーバーで読める動画フォルダ(vite.config.ts の define)。本番ビルドでは空文字 */
declare const __DEV_VIDEO_DIR__: string
/** 開発サーバー(PC のみ)で、書き出した JSON を exports/ に保存できるか。本番ビルド・LAN 公開では false */
declare const __DEV_SAVE_POSE__: boolean
