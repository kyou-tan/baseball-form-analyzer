import { defineConfig, loadEnv, searchForWorkspaceRoot } from 'vite'

// 開発時だけ、リポジトリ外の動画フォルダを開発サーバーから読めるようにする。
// web/.env.local(コミットされない)に DEV_VIDEO_DIR=C:/Users/.../Downloads のように書く。
// 本番ビルド(npm run build)にはこのパスを埋め込まない。
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // スマホ確認用に LAN へ公開するとき(--host)は、PC のフォルダを読めないようにする
  const exposed = process.argv.includes('--host')
  const devVideoDir = command === 'serve' && !exposed ? (env.DEV_VIDEO_DIR ?? '').replace(/\\/g, '/') : ''
  return {
    define: {
      __DEV_VIDEO_DIR__: JSON.stringify(devVideoDir),
    },
    server: {
      fs: {
        allow: [searchForWorkspaceRoot(process.cwd()), ...(devVideoDir ? [devVideoDir] : [])],
      },
    },
    worker: {
      format: 'es',
    },
    optimizeDeps: {
      // MediaPipe は WASM を自分で読み込むので、事前バンドルの対象から外す
      exclude: ['@mediapipe/tasks-vision'],
    },
  }
})
