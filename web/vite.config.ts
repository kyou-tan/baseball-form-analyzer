import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, loadEnv, searchForWorkspaceRoot, type Plugin } from 'vite'

// 書き出した座標 JSON の保存先(リポジトリ直下の exports/。.gitignore で除外済み)
const EXPORT_DIR = resolve(__dirname, '..', 'exports')
// 名前は .gitignore で除外される *.pose.json(座標)と *.analysis.json(解析結果、ステップ6)だけ受け付ける
const SAVE_NAME = /^[\w\-.]+\.(pose|analysis)\.json$/

/**
 * 開発時だけ、画面から書き出した座標 JSON を PC の exports/ に保存する(ステップ2)。
 * POST /__dev/save-pose?name=889.lite.pose.json に JSON 本文を送る。
 * スマホ確認用に LAN へ公開するとき(--host)と本番ビルドでは無効。
 */
function devSavePose(): Plugin {
  return {
    name: 'dev-save-pose',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__dev/save-pose', (req, res) => {
        const name = new URL(req.url ?? '', 'http://localhost').searchParams.get('name') ?? ''
        if (req.method !== 'POST' || !SAVE_NAME.test(name)) {
          res.statusCode = 400
          res.end('bad request')
          return
        }
        const chunks: Buffer[] = []
        req.on('data', (c: Buffer) => chunks.push(c))
        req.on('end', () => {
          try {
            const body = Buffer.concat(chunks)
            JSON.parse(body.toString('utf8')) // 壊れた JSON は保存しない
            mkdirSync(EXPORT_DIR, { recursive: true })
            writeFileSync(resolve(EXPORT_DIR, name), body)
            res.setHeader('content-type', 'application/json')
            res.end(JSON.stringify({ path: `exports/${name}`, bytes: body.length }))
          } catch (e) {
            res.statusCode = 500
            res.end(String(e))
          }
        })
      })
    },
  }
}

// 開発時だけ、リポジトリ外の動画フォルダを開発サーバーから読めるようにする。
// web/.env.local(コミットされない)に DEV_VIDEO_DIR=C:/Users/.../Downloads のように書く。
// 本番ビルド(npm run build)にはこのパスを埋め込まない。
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // スマホ確認用に LAN へ公開するとき(--host)は、PC のフォルダを読み書きできないようにする
  const exposed = process.argv.includes('--host')
  const localDev = command === 'serve' && !exposed
  const devVideoDir = localDev ? (env.DEV_VIDEO_DIR ?? '').replace(/\\/g, '/') : ''
  return {
    define: {
      __DEV_VIDEO_DIR__: JSON.stringify(devVideoDir),
      __DEV_SAVE_POSE__: JSON.stringify(localDev),
    },
    plugins: localDev ? [devSavePose()] : [],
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
