#!/usr/bin/env node

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createRequire } = require('node:module')

const repoRoot = path.resolve(__dirname, '..')
const workspaceRequire = createRequire(path.join(repoRoot, 'package.json'))

function resolveTurboBin() {
  try {
    return workspaceRequire.resolve('turbo/bin/turbo')
  } catch (error) {
    const pnpmStoreDir = path.join(repoRoot, 'node_modules/.pnpm')
    const packageDir = fs
      .readdirSync(pnpmStoreDir, { withFileTypes: true })
      .find((entry) => entry.isDirectory() && entry.name.startsWith('turbo@'))

    if (!packageDir) {
      throw error
    }

    return path.join(pnpmStoreDir, packageDir.name, 'node_modules/turbo/bin/turbo')
  }
}

// Create ~/.cache/memrynote/turbo once to opt this machine in. Don't manage
// Turbo's default cache or a directory selected by the caller.
const cacheDir = path.join(require('node:os').homedir(), '.cache', 'memrynote', 'turbo')
const args = process.argv.slice(2)
const shared =
  !process.env.CI &&
  !process.env.TURBO_CACHE_DIR &&
  !args.some((arg) => arg === '--cache-dir' || arg.startsWith('--cache-dir=')) &&
  fs.existsSync(cacheDir)

function pruneCache() {
  const entries = new Map()
  let total = 0
  for (const name of fs.readdirSync(cacheDir)) {
    const hash = /^([0-9a-f]{16})(?:\.tar\.zst|-meta\.json|-manifest\.json)$/.exec(name)?.[1]
    if (!hash) continue
    const file = path.join(cacheDir, name)
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile()) continue
    const entry = entries.get(hash) ?? { files: [], size: 0, mtimeMs: 0 }
    entry.files.push(file)
    entry.size += stat.size
    entry.mtimeMs = Math.max(entry.mtimeMs, stat.mtimeMs)
    entries.set(hash, entry)
    total += stat.size
  }
  for (const entry of [...entries.values()].toSorted((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= 1024 ** 3) break
    for (const file of entry.files) fs.rmSync(file, { force: true })
    total -= entry.size
  }
}

const result = spawnSync(process.execPath, [resolveTurboBin(), ...args], {
  cwd: repoRoot,
  env: shared ? { ...process.env, TURBO_CACHE_DIR: cacheDir } : process.env,
  stdio: 'inherit'
})
if (result.error) throw result.error

if (shared) {
  try {
    pruneCache()
  } catch (error) {
    console.warn('Could not prune Turbo cache:', error.message)
  }
}
process.exit(result.status ?? 1)
