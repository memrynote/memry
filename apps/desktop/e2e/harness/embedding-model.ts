import { constants, cpSync, createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

import { binaryPath } from './app-process'
import type { TauriApp } from './tauri-lifecycle'

/** `memry_ml::MODEL_REPO` under the transformers.js cache root (`embedding/worker.rs`). */
const MODEL_SUBDIR = join('models', 'transformers', 'onnx-community', 'embeddinggemma-2-ONNX')

const modelDir = (): string | undefined => process.env.MEMRY_E2E_MODEL_DIR

function semanticReady(): boolean {
  const worker = join(
    dirname(binaryPath()),
    process.platform === 'win32' ? 'memry-ml-worker.exe' : 'memry-ml-worker'
  )
  const dir = modelDir()
  return existsSync(worker) && !!dir && existsSync(dir) && readdirSync(dir).length > 0
}

/**
 * The model specs need the ~207 MB model on disk: a run that has it sets `MEMRY_E2E_MODEL_DIR`
 * to a populated `embeddinggemma-2-ONNX` directory (the transformers.js cache layout, as Electron
 * and the Tauri app leave it) and builds the `memry-ml-worker` sidecar with its `embed` feature
 * next to the binary. The app never downloads it from huggingface.co here: a case seeds the cache
 * from that directory, or serves it from a local host ([`startModelHost`]). With
 * `MEMRY_E2E_SEMANTIC=1` a missing worker or model fails the spec; any other run skips it.
 * Returns the skip reason, or null when the spec runs.
 */
export function semanticSkipReason(): string | null {
  if (semanticReady()) return null
  if (process.env.MEMRY_E2E_SEMANTIC === '1') {
    throw new Error(
      'MEMRY_E2E_SEMANTIC=1 but memry-ml-worker or MEMRY_E2E_MODEL_DIR is missing: the run did not provide them'
    )
  }
  return 'no memry-ml-worker with `embed` next to the binary, or MEMRY_E2E_MODEL_DIR is unset'
}

/** Clones the model into the app's cache, so the load verifies it and downloads nothing. */
export function seedModel(app: TauriApp): void {
  const source = modelDir()
  if (!source) throw new Error('MEMRY_E2E_MODEL_DIR is unset')
  cpSync(source, join(app.dirs.appDataDir, MODEL_SUBDIR), {
    recursive: true,
    mode: constants.COPYFILE_FICLONE
  })
}

export interface ModelHost {
  /** The app's `MEMRY_MODEL_BASE_URL` (read by an e2e build only, `download::model_host`). */
  url: string
  /** Every request, in order: when it arrived (`Date.now()`) and the status it got. */
  requests: Array<{ at: number; status: number }>
  /** While true every request gets a 503; otherwise the files of `MEMRY_E2E_MODEL_DIR`. */
  failing: boolean
  close(): Promise<void>
}

/**
 * A local model host: `<url>/<repo>/resolve/<revision>/<file>` answers `<file>` of
 * `MEMRY_E2E_MODEL_DIR` with a 200 (a range is ignored, so a resumed file starts over), a 404
 * for any other path, and a 503 for every request while `failing`.
 */
export async function startModelHost(): Promise<ModelHost> {
  const root = modelDir()
  if (!root) throw new Error('MEMRY_E2E_MODEL_DIR is unset')
  const fileOf = (path: string): string | null => {
    const match = /^\/[^/]+\/[^/]+\/resolve\/[^/]+\/(.+)$/.exec(path)
    if (!match) return null
    const file = resolve(root, decodeURIComponent(match[1]))
    const inside = relative(root, file)
    if (inside.startsWith('..') || isAbsolute(inside)) return null
    return existsSync(file) && statSync(file).isFile() ? file : null
  }
  const host: Omit<ModelHost, 'url' | 'close'> = { requests: [], failing: true }
  const server = createServer((request, response) => {
    const file = host.failing ? null : fileOf(new URL(request.url ?? '/', 'http://h').pathname)
    const status = host.failing ? 503 : file ? 200 : 404
    host.requests.push({ at: Date.now(), status })
    if (!file) {
      response.writeHead(status).end()
      return
    }
    response.writeHead(200, { 'content-length': statSync(file).size })
    createReadStream(file).pipe(response)
  })
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  const { port } = server.address() as AddressInfo
  return Object.assign(host, {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((closed) => {
        server.closeAllConnections()
        server.close(() => closed())
      })
  })
}
