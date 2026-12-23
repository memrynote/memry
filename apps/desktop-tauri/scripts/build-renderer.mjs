#!/usr/bin/env node
// Fail-closed incremental wrapper around Vite for `build:renderer` and `build:renderer:e2e`.
//
// `tauri.conf.json` runs `pnpm build:renderer` as `beforeBuildCommand` on every `tauri build`.
// Vite clears and rewrites `dist/renderer` on every run, bumping file mtimes and forcing Cargo
// to re-expand `tauri::generate_context!()` and relink `memry-tauri` even when no renderer input
// changed. This wrapper hashes all authoritative inputs (renderer sources, generated bindings,
// preload types, Vite config/plugins, lockfile, reachable workspace packages, E2E fixtures when
// `VITE_MEMRY_E2E=1`, and build-affecting env vars) plus the complete `dist/renderer` output
// manifest, storing the stamp OUTSIDE `dist/renderer` (`dist/.renderer-build-stamp.json`). When
// inputs and every output file match, Vite is skipped with zero writes to `dist/renderer`.
//
//   node scripts/build-renderer.mjs [--force] [vite build args...]
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { isMain } from '../../../scripts/release/is-main.mjs'

export const STAMP_VERSION = 1

const APP_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const WORKSPACE_ROOT = resolve(APP_ROOT, '../..')
const DEFAULT_OUT_DIR = join(APP_ROOT, 'dist', 'renderer')
const DEFAULT_STAMP_PATH = join(APP_ROOT, 'dist', '.renderer-build-stamp.json')
const WRAPPER_FILE = fileURLToPath(import.meta.url)

const COMPARE_LEX = (/** @type {string} */ a, /** @type {string} */ b) =>
  a < b ? -1 : a > b ? 1 : 0

const BYPASS_FLAGS = new Set(['--outDir', '--config', '-c'])

/** @param {string | undefined} value */
function isTruthyEnv(value) {
  return Boolean(value && value !== '0' && value !== 'false')
}

/** @param {string[]} argv */
export function parseArgs(argv) {
  let force = false
  let customTarget = false
  /** @type {string[]} */
  const viteArgs = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--force') {
      force = true
      continue
    }
    if (
      BYPASS_FLAGS.has(arg) ||
      arg.startsWith('--outDir=') ||
      arg.startsWith('--config=') ||
      arg.startsWith('-c=')
    ) {
      customTarget = true
    }
    viteArgs.push(arg)
  }
  return { force, customTarget, viteArgs }
}

/**
 * Extracts build-affecting environment variables in deterministic key order:
 * `NODE_ENV` (read by `vite.config.ts` `define`) plus every `VITE_*` variable
 * (which Vite exposes to `import.meta.env`, including `VITE_MEMRY_E2E` and
 * `VITE_MEMRY_DEV_API_PROXY`).
 *
 * @param {NodeJS.ProcessEnv} env
 */
export function collectBuildEnv(env) {
  /** @type {Array<[string, string]>} */
  const entries = [['NODE_ENV', env.NODE_ENV ?? '']]
  const viteKeys = Object.keys(env)
    .filter((key) => key.startsWith('VITE_') && env[key] !== undefined)
    .toSorted(COMPARE_LEX)
  for (const key of viteKeys) {
    entries.push([key, env[key] ?? ''])
  }
  return entries
}

/**
 * Discovers every workspace package reachable by the renderer from two sources:
 * 1. `packages/<dir>/src` aliases declared in `apps/desktop-tauri/vite.config.ts`.
 * 2. Transitive `workspace:*` dependencies from `apps/desktop-tauri/package.json`
 *    through `packages/* /package.json`.
 *
 * @param {string} workspaceRoot
 * @param {string} appRoot
 */
export function discoverWorkspacePackages(workspaceRoot, appRoot) {
  const packagesDir = join(workspaceRoot, 'packages')
  /** @type {Map<string, string>} */
  const nameToDir = new Map()
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const pkgJson = join(packagesDir, entry.name, 'package.json')
      if (!existsSync(pkgJson)) continue
      const parsed = JSON.parse(readFileSync(pkgJson, 'utf8'))
      if (typeof parsed.name === 'string') {
        nameToDir.set(parsed.name, entry.name)
      }
    }
  }

  /** @type {Set<string>} */
  const dirs = new Set()
  /** @type {string[]} */
  const queue = []
  const viteConfigPath = join(appRoot, 'vite.config.ts')
  if (existsSync(viteConfigPath)) {
    const viteConfig = readFileSync(viteConfigPath, 'utf8')
    for (const match of viteConfig.matchAll(/packages\/([a-z0-9-]+)\/src/g)) {
      queue.push(match[1])
    }
  }

  const appPkgPath = join(appRoot, 'package.json')
  if (existsSync(appPkgPath)) {
    const appPkg = JSON.parse(readFileSync(appPkgPath, 'utf8'))
    for (const [dep, version] of Object.entries(appPkg.dependencies ?? {})) {
      if (typeof version === 'string' && version.startsWith('workspace:')) {
        const dir = nameToDir.get(dep)
        if (dir) queue.push(dir)
      }
    }
  }

  while (queue.length > 0) {
    const dir = queue.shift()
    if (!dir || dirs.has(dir)) continue
    dirs.add(dir)
    const pkgJson = join(packagesDir, dir, 'package.json')
    if (!existsSync(pkgJson)) continue
    const parsed = JSON.parse(readFileSync(pkgJson, 'utf8'))
    for (const [dep, version] of Object.entries(parsed.dependencies ?? {})) {
      if (typeof version === 'string' && version.startsWith('workspace:')) {
        const depDir = nameToDir.get(dep)
        if (depDir && !dirs.has(depDir)) queue.push(depDir)
      }
    }
  }

  return [...dirs].toSorted(COMPARE_LEX).map((dir) => `packages/${dir}`)
}

/**
 * Hashes one file or symlink into `contentHash` and `metaHash`.
 *
 * @param {string} absPath
 * @param {string} relPath
 * @param {import('node:crypto').Hash} contentHash
 * @param {import('node:crypto').Hash} metaHash
 */
function hashPath(absPath, relPath, contentHash, metaHash) {
  const stat = lstatSync(absPath, { bigint: true })
  metaHash.update(`${relPath}\0${stat.ino}:${stat.size}:${stat.ctimeNs}:${stat.mtimeNs}\n`)
  if (stat.isSymbolicLink()) {
    const linkTarget = readlinkSync(absPath)
    contentHash.update(`symlink\0${relPath}\0${linkTarget}\0`)
    return
  }
  if (!stat.isFile()) {
    throw new Error(`Unsupported input entry type at ${relPath}`)
  }
  const bytes = readFileSync(absPath)
  contentHash.update(`file\0${relPath}\0${bytes.length}\0`).update(bytes).update('\0')
}

/**
 * Recursively hashes a directory in sorted POSIX path order.
 *
 * @param {string} absDir
 * @param {string} relDir
 * @param {import('node:crypto').Hash} contentHash
 * @param {import('node:crypto').Hash} metaHash
 */
function hashDirectory(absDir, relDir, contentHash, metaHash) {
  const entries = readdirSync(absDir, { withFileTypes: true }).toSorted((a, b) =>
    COMPARE_LEX(a.name, b.name)
  )
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.turbo' || entry.name === '.DS_Store') {
      continue
    }
    const rel = `${relDir}/${entry.name}`
    const abs = join(absDir, entry.name)
    if (entry.isDirectory()) {
      hashDirectory(abs, rel, contentHash, metaHash)
    } else {
      hashPath(abs, rel, contentHash, metaHash)
    }
  }
}

/**
 * Computes the authoritative input digest and file-metadata stamp for a renderer build.
 *
 * @param {{
 *   workspaceRoot: string,
 *   appRoot: string,
 *   env: NodeJS.ProcessEnv,
 *   viteArgs: string[],
 *   wrapperFile?: string
 * }} options
 */
export function computeInputSnapshot({
  workspaceRoot,
  appRoot,
  env,
  viteArgs,
  wrapperFile = WRAPPER_FILE
}) {
  const contentHash = createHash('sha256')
  const metaHash = createHash('sha256')
  const e2e = env.VITE_MEMRY_E2E === '1'

  contentHash.update(`stamp-version\0${STAMP_VERSION}\0`)
  contentHash.update(`wrapper\0`).update(readFileSync(wrapperFile)).update('\0')
  contentHash.update(`env\0${JSON.stringify(collectBuildEnv(env))}\0`)
  contentHash.update(`args\0${JSON.stringify(viteArgs)}\0`)

  const requiredDirs = [
    join(appRoot, 'src', 'renderer'),
    join(appRoot, 'src', 'generated'),
    join(appRoot, 'src', 'preload')
  ]
  for (const absDir of requiredDirs) {
    const relDir = relative(workspaceRoot, absDir).replaceAll('\\', '/')
    if (!existsSync(absDir)) {
      throw new Error(`Missing required input directory: ${relDir}`)
    }
    hashDirectory(absDir, relDir, contentHash, metaHash)
  }

  const requiredFiles = [
    join(appRoot, 'vite.config.ts'),
    join(appRoot, 'scripts', 'excalidraw-subset-worker-plugin.ts'),
    join(appRoot, 'scripts', 'pdfjs-legacy-plugin.ts'),
    join(appRoot, 'package.json'),
    join(appRoot, 'tsconfig.json'),
    join(appRoot, 'tsconfig.web.json'),
    join(workspaceRoot, 'pnpm-lock.yaml'),
    ...(e2e
      ? [
          join(appRoot, 'e2e', 'fixtures', 'record.html'),
          join(appRoot, 'e2e', 'fixtures', 'record.tsx')
        ]
      : [])
  ]
  for (const absFile of requiredFiles) {
    const relFile = relative(workspaceRoot, absFile).replaceAll('\\', '/')
    if (!existsSync(absFile)) {
      throw new Error(`Missing required input file: ${relFile}`)
    }
    hashPath(absFile, relFile, contentHash, metaHash)
  }

  const workspacePackages = discoverWorkspacePackages(workspaceRoot, appRoot)
  for (const pkgRel of workspacePackages) {
    const pkgJson = join(workspaceRoot, pkgRel, 'package.json')
    if (existsSync(pkgJson)) {
      hashPath(pkgJson, `${pkgRel}/package.json`, contentHash, metaHash)
    }
    const pkgSrc = join(workspaceRoot, pkgRel, 'src')
    if (!existsSync(pkgSrc)) {
      throw new Error(`Missing workspace package source dir: ${pkgRel}/src`)
    }
    hashDirectory(pkgSrc, `${pkgRel}/src`, contentHash, metaHash)
  }

  return {
    digest: contentHash.digest('hex'),
    metaStamp: metaHash.digest('hex'),
    e2e
  }
}

/**
 * Walks `outDir` and builds a deterministic manifest of every emitted file.
 * Fails closed if `outDir` is missing, empty, contains symlinks, lacks `index.html`,
 * or disagrees with `e2e` on `record.html`.
 *
 * @param {string} outDir
 * @param {{ e2e: boolean }} options
 */
export function buildOutputManifest(outDir, { e2e }) {
  if (!existsSync(outDir)) {
    throw new Error(`Renderer output directory is missing: ${outDir}`)
  }
  /** @type {Array<{ path: string, size: number, sha256: string }>} */
  const outputs = []

  /** @param {string} dir @param {string} prefix */
  function walk(dir, prefix) {
    const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
      COMPARE_LEX(a.name, b.name)
    )
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue
      const abs = join(dir, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const stat = lstatSync(abs)
      if (stat.isDirectory()) {
        walk(abs, rel)
      } else if (stat.isFile()) {
        const bytes = readFileSync(abs)
        outputs.push({
          path: rel,
          size: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex')
        })
      } else {
        throw new Error(`Unexpected non-file entry in renderer output: ${rel}`)
      }
    }
  }

  walk(outDir, '')
  if (outputs.length === 0) {
    throw new Error(`Renderer output directory is empty: ${outDir}`)
  }
  const paths = new Set(outputs.map((entry) => entry.path))
  if (!paths.has('index.html')) {
    throw new Error(`Renderer output is missing index.html in ${outDir}`)
  }
  if (e2e && !paths.has('record.html')) {
    throw new Error(`E2E renderer output is missing record.html in ${outDir}`)
  }
  if (!e2e && paths.has('record.html')) {
    throw new Error(`Non-E2E renderer output must not contain record.html in ${outDir}`)
  }
  return outputs
}

/**
 * Verifies that `stampPath` matches `inputDigest`, `e2e`, and every file currently in `outDir`.
 *
 * @param {{ stampPath: string, outDir: string, inputDigest: string, e2e: boolean }} options
 */
export function verifyStamp({ stampPath, outDir, inputDigest, e2e }) {
  if (!existsSync(stampPath)) {
    return { ok: false, reason: 'missing stamp' }
  }
  let stamp
  try {
    stamp = JSON.parse(readFileSync(stampPath, 'utf8'))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: `unreadable stamp (${message})` }
  }
  if (
    !stamp ||
    typeof stamp !== 'object' ||
    stamp.version !== STAMP_VERSION ||
    stamp.inputDigest !== inputDigest ||
    stamp.e2e !== e2e ||
    !Array.isArray(stamp.outputs) ||
    stamp.outputs.length === 0
  ) {
    return { ok: false, reason: 'input or flag mismatch' }
  }

  let actual
  try {
    actual = buildOutputManifest(outDir, { e2e })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: message }
  }

  if (actual.length !== stamp.outputs.length) {
    return {
      ok: false,
      reason: `output file count mismatch (${actual.length} vs ${stamp.outputs.length})`
    }
  }
  for (let i = 0; i < actual.length; i += 1) {
    const expected = stamp.outputs[i]
    const current = actual[i]
    if (
      !expected ||
      expected.path !== current.path ||
      expected.size !== current.size ||
      expected.sha256 !== current.sha256
    ) {
      return { ok: false, reason: `output drift at ${current.path}` }
    }
  }
  return { ok: true, fileCount: actual.length }
}

/**
 * Writes the stamp JSON atomically via a sibling temporary file + rename.
 *
 * @param {string} stampPath
 * @param {{ version: number, inputDigest: string, e2e: boolean, outputs: Array<{ path: string, size: number, sha256: string }> }} payload
 */
function writeStampAtomic(stampPath, payload) {
  const dir = dirname(stampPath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = join(dir, `.renderer-build-stamp.${process.pid}.${randomUUID()}.tmp`)
  try {
    writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    renameSync(tmpPath, stampPath)
  } finally {
    rmSync(tmpPath, { force: true })
  }
}

/** Removes macOS Finder `.DS_Store` files under `dir` so Tauri never embeds OS metadata. */
function stripOsMetadata(/** @type {string} */ dir) {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.name === '.DS_Store') {
      rmSync(abs, { force: true })
    } else if (entry.isDirectory()) {
      stripOsMetadata(abs)
    }
  }
}

/**
 * Default Vite runner preserving the 6 GB V8 heap limit (#6053).
 *
 * @param {{ appRoot: string, viteArgs: string[], env: NodeJS.ProcessEnv }} options
 */
function spawnVite({ appRoot, viteArgs, env }) {
  const viteBin = join(appRoot, 'node_modules', 'vite', 'bin', 'vite.js')
  const result = spawnSync(
    process.execPath,
    ['--max-old-space-size=6144', viteBin, 'build', ...viteArgs],
    { cwd: appRoot, env, stdio: 'inherit' }
  )
  if (result.error) throw result.error
  return result.status ?? 1
}

/**
 * Runs a fail-closed incremental renderer build.
 *
 * @param {{
 *   workspaceRoot?: string,
 *   appRoot?: string,
 *   outDir?: string,
 *   stampPath?: string,
 *   argv?: string[],
 *   env?: NodeJS.ProcessEnv,
 *   wrapperFile?: string,
 *   runVite?: (opts: { appRoot: string, viteArgs: string[], env: NodeJS.ProcessEnv }) => number,
 *   log?: (line: string) => void
 * }} [options]
 */
export function runBuildRenderer(options = {}) {
  const workspaceRoot = options.workspaceRoot ?? WORKSPACE_ROOT
  const appRoot = options.appRoot ?? APP_ROOT
  const outDir = options.outDir ?? DEFAULT_OUT_DIR
  const stampPath = options.stampPath ?? DEFAULT_STAMP_PATH
  const argv = options.argv ?? process.argv.slice(2)
  const env = options.env ?? process.env
  const wrapperFile = options.wrapperFile ?? WRAPPER_FILE
  const runVite = options.runVite ?? spawnVite
  const log = options.log ?? ((line) => console.log(line))

  const { force, customTarget, viteArgs } = parseArgs(argv)
  const ci = isTruthyEnv(env.CI)
  const forceEnv = env.MEMRY_FORCE_RENDERER_BUILD === '1'

  if (ci || customTarget) {
    rmSync(stampPath, { force: true })
    const status = runVite({ appRoot, viteArgs, env })
    return { status, skipped: false, reason: ci ? 'CI' : 'custom Vite flags' }
  }

  const before = computeInputSnapshot({ workspaceRoot, appRoot, env, viteArgs, wrapperFile })
  let reason = force || forceEnv ? 'forced' : ''
  if (!reason) {
    const verdict = verifyStamp({
      stampPath,
      outDir,
      inputDigest: before.digest,
      e2e: before.e2e
    })
    if (verdict.ok) {
      log(
        `build-renderer: up to date (${before.digest.slice(0, 12)}, ${verdict.fileCount} files, e2e=${before.e2e}); skipping Vite`
      )
      return { status: 0, skipped: true, digest: before.digest, fileCount: verdict.fileCount }
    }
    reason = verdict.reason
  }

  log(`build-renderer: rebuilding (${reason})`)
  rmSync(stampPath, { force: true })
  const status = runVite({ appRoot, viteArgs, env })
  if (status !== 0) {
    return { status, skipped: false, reason }
  }

  stripOsMetadata(outDir)
  const outputs = buildOutputManifest(outDir, { e2e: before.e2e })
  const after = computeInputSnapshot({ workspaceRoot, appRoot, env, viteArgs, wrapperFile })
  if (after.digest !== before.digest || after.metaStamp !== before.metaStamp) {
    console.warn('build-renderer: inputs changed during Vite build; skipping stamp write')
    return { status: 0, skipped: false, reason, stamped: false }
  }

  writeStampAtomic(stampPath, {
    version: STAMP_VERSION,
    inputDigest: before.digest,
    e2e: before.e2e,
    outputs
  })
  return { status: 0, skipped: false, reason, stamped: true, fileCount: outputs.length }
}

if (isMain(import.meta)) {
  const outcome = runBuildRenderer()
  if (outcome.status !== 0) process.exit(outcome.status)
}
