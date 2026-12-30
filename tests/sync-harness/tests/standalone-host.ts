/// <reference lib="es2024.promise" />
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { beforeAll, expect, onTestFinished } from 'vitest'

export const source = resolve(import.meta.dirname, '../../../apps/sync-server')
export const origin = 'https://sync.example.test'
export const host = '127.0.0.1'
export const marker = 'private-marker-' + crypto.randomUUID()
let bundle: string

beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), 'memry-boot-'))
  bundle = join(root, 'standalone.mjs')
  try {
    await build({
      entryPoints: [join(source, 'src/standalone/index.ts')],
      platform: 'node',
      target: 'node24',
      format: 'esm',
      banner: {
        js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
      },
      bundle: true,
      outfile: bundle
    })
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
  return () => rmSync(root, { recursive: true, force: true })
})

export function installation() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'memry-instance-')))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'data')
  const migrations = join(root, 'migrations')
  const entry = join(root, 'dist/standalone.mjs')
  mkdirSync(dir, { mode: 0o700 })
  cpSync(bundle, entry)
  cpSync(join(source, 'bin/memry-sync'), join(root, 'bin/memry-sync'))
  cpSync(join(source, 'migrations'), migrations, { recursive: true })
  return {
    root,
    dir,
    migrations,
    entry,
    file: join(dir, 'sync.sqlite'),
    instance: join(dir, 'instance.json')
  }
}

export type Installation = ReturnType<typeof installation>

export async function listen(server: Server) {
  server.listen(0, host)
  await once(server, 'listening', { signal: AbortSignal.timeout(10_000) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected loopback port')
  return address.port
}

export function localClient(port: number): typeof fetch {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, origin)
    return fetch(`http://${host}:${port}${url.pathname}${url.search}`, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    })
  }
}

export async function boot({ dir, entry }: Installation, options: Record<string, string> = {}) {
  const reservation = createServer()
  const port = await listen(reservation)
  await reservation[Symbol.asyncDispose]()
  const child = spawn(process.execPath, [entry], {
    cwd: dir,
    env: { PORT: String(port), MEMRY_SYNC_ORIGIN: origin, MEMRY_SYNC_DATA_DIR: dir, ...options },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let logs = ''
  const started = Promise.withResolvers<boolean>()
  child.stdout.on('data', (data: Buffer) => {
    logs += data.toString()
    if (logs.includes('Standalone sync ready')) started.resolve(true)
  })
  child.stderr.on('data', (data: Buffer) => {
    logs += data.toString()
  })
  const exited = once(child, 'close').then(([code]) => {
    started.resolve(false)
    return code
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), 60_000)
  onTestFinished(async () => {
    if (child.exitCode === null) child.kill('SIGKILL')
    await exited
    clearTimeout(timer)
    expect(/[a-f0-9]{64}|PRIVATE KEY|eyJ[A-Za-z0-9_-]+\./.test(logs) || logs.includes(marker)).toBe(
      false
    )
  })
  const ready = await started.promise
  if (!ready && (await exited) !== 1) throw new Error('Unexpected process exit')
  return {
    ready,
    send: localClient(port),
    port,
    logs: () => logs,
    async stop(crash = false) {
      child.kill(crash ? 'SIGKILL' : 'SIGTERM')
      expect(await exited).toBe(crash ? null : 0)
      clearTimeout(timer)
    }
  }
}

export async function start(volume: Installation, options?: Record<string, string>) {
  const service = await boot(volume, options)
  expect(service.ready).toBe(true)
  const response = await service.send('/ready')
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ status: 'ready' })
  return service
}
