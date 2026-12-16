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

// Turbo shares one local cache between every git worktree of a checkout: with no cacheDir set, it
// reads and writes the main worktree's .turbo/cache (turbo 2.9 docs, `cacheDir`). Setting a
// cacheDir or TURBO_CACHE_DIR turns that sharing off. Turbo never evicts, so at most once a day
// this deletes the oldest entries until the cache is under CACHE_CAP_BYTES. A deleted entry is a
// cache miss, which reruns the task. CI runners start with an empty cache and skip this.
const CACHE_CAP_BYTES = 1024 ** 3
const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000

function pruneCache(cacheDir, capBytes = CACHE_CAP_BYTES, now = Date.now()) {
  const stamp = path.join(cacheDir, '.pruned')
  try {
    if (now - fs.statSync(stamp).mtimeMs < PRUNE_EVERY_MS) return []
  } catch {
    if (!fs.existsSync(cacheDir)) return []
  }
  // An entry is <hash>.tar.zst plus <hash>-meta.json and <hash>-manifest.json.
  const entries = new Map()
  let total = 0
  for (const name of fs.readdirSync(cacheDir)) {
    const hash = /^([0-9a-f]+)(?:\.tar\.zst|-meta\.json|-manifest\.json)$/.exec(name)?.[1]
    if (!hash) continue
    const { size, mtimeMs } = fs.statSync(path.join(cacheDir, name))
    const entry = entries.get(hash) ?? { files: [], size: 0, mtimeMs }
    entry.files.push(name)
    entry.size += size
    entry.mtimeMs = Math.max(entry.mtimeMs, mtimeMs)
    entries.set(hash, entry)
    total += size
  }
  const removed = []
  for (const [hash, entry] of [...entries].toSorted((a, b) => a[1].mtimeMs - b[1].mtimeMs)) {
    if (total <= capBytes) break
    for (const name of entry.files) fs.rmSync(path.join(cacheDir, name), { force: true })
    total -= entry.size
    removed.push(hash)
  }
  fs.writeFileSync(stamp, '')
  return removed
}

function sharedCacheDir() {
  const commonDir = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: repoRoot,
    encoding: 'utf8'
  }).stdout.trim()
  return commonDir && path.join(path.dirname(commonDir), '.turbo', 'cache')
}

function main() {
  const args = process.argv.slice(2)
  const result = spawnSync(process.execPath, [resolveTurboBin(), ...args], {
    cwd: repoRoot,
    env: process.env,
    stdio: 'inherit'
  })

  if (result.error) {
    throw result.error
  }

  const ownCacheDir =
    process.env.TURBO_CACHE_DIR || args.some((arg) => arg.startsWith('--cache-dir'))
  if (!process.env.CI && !ownCacheDir) {
    const cacheDir = sharedCacheDir()
    if (cacheDir) pruneCache(cacheDir)
  }

  process.exit(result.status ?? 1)
}

if (require.main === module) main()

module.exports = { pruneCache }
