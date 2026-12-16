import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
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

/** GitHub Pages では https://kyou-tan.github.io/baseball-form-analyzer/ の下に置く */
const PAGES_BASE = '/baseball-form-analyzer/'

/**
 * ビルドの最後に dist/sw.js を作る。雛形(sw/sw.js)の __FILES__ に、配信する全ファイルと中身のハッシュを入れる
 * (public/ からコピーされるお手本データも含めるため、出来上がった dist を読む)。
 */
function serviceWorker(): Plugin {
  let outDir = ''
  return {
    name: 'bfa-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      const files: Record<string, string> = {}
      const walk = (dir: string) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const full = resolve(dir, e.name)
          if (e.isDirectory()) walk(full)
          else if (e.name !== 'sw.js') files[relative(outDir, full).replace(/\\/g, '/')] = createHash('sha256').update(readFileSync(full)).digest('hex').slice(0, 16)
        }
      }
      walk(outDir)
      const template = readFileSync(resolve(__dirname, 'sw', 'sw.js'), 'utf8')
      writeFileSync(resolve(outDir, 'sw.js'), template.replace('const FILES = __FILES__', `const FILES = ${JSON.stringify(files)}`))
    },
  }
}

// 開発時だけ、リポジトリ外の動画フォルダを開発サーバーから読めるようにする。
// web/.env.local(コミットされない)に DEV_VIDEO_DIR=C:/Users/.../Downloads のように書く。
// 本番ビルド(npm run build)にはこのパスを埋め込まない。
export default defineConfig(({ command, mode, isPreview }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // スマホ確認用に LAN へ公開するとき(--host)は、PC のフォルダを読み書きできないようにする
  const exposed = process.argv.includes('--host')
  const localDev = command === 'serve' && !exposed
  const devVideoDir = localDev ? (env.DEV_VIDEO_DIR ?? '').replace(/\\/g, '/') : ''
  return {
    base: command === 'build' || isPreview ? PAGES_BASE : '/',
    define: {
      __DEV_VIDEO_DIR__: JSON.stringify(devVideoDir),
      __DEV_SAVE_POSE__: JSON.stringify(localDev),
    },
    plugins: [serviceWorker(), ...(localDev ? [devSavePose()] : [])],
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
