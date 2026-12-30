#!/usr/bin/env node
// Fail-closed incremental wrapper around Vite for `build:renderer` and `build:renderer:e2e`.
//
// `tauri.conf.json` runs `pnpm build:renderer` as `beforeBuildCommand` on every `tauri build`.
// Vite clears and rewrites `dist/renderer` on every run, bumping file mtimes and forcing Cargo
// to re-expand `tauri::generate_context!()` and relink `memry-tauri` even when no renderer input
// changed. This wrapper hashes all authoritative inputs plus a streaming digest of `dist/renderer`,
// storing the stamp OUTSIDE `dist/renderer` (`dist/.renderer-build-stamp.json`). When inputs and
// every output file match, Vite is skipped with zero writes to `dist/renderer`.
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
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { isMain } from '../../../scripts/release/is-main.mjs'

const STAMP_VERSION = 2

const APP_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const WORKSPACE_ROOT = resolve(APP_ROOT, '../..')
const DEFAULT_OUT_DIR = join(APP_ROOT, 'dist', 'renderer')
const DEFAULT_STAMP_PATH = join(APP_ROOT, 'dist', '.renderer-build-stamp.json')
const WRAPPER_FILE = fileURLToPath(import.meta.url)

const COMPARE_LEX = (/** @type {string} */ a, /** @type {string} */ b) =>
  a < b ? -1 : a > b ? 1 : 0

const INFO_FLAGS = new Set(['--help', '-h', '--version', '-v'])

/** @param {string | undefined} value */
function isTruthyEnv(value) {
  return Boolean(value && value !== '0' && value !== 'false')
}

/** @param {string[]} argv */
function parseArgs(argv) {
  let force = false
  /** @type {string[]} */
  const viteArgs = []
  for (const arg of argv) {
    if (arg === '--force') {
      force = true
      continue
    }
    viteArgs.push(arg)
  }
  const infoOnly = viteArgs.some((arg) => INFO_FLAGS.has(arg))
  return { force, viteArgs, infoOnly }
}

/** @param {NodeJS.ProcessEnv} env */
function collectBuildEnv(env) {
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

/** @param {string} source */
function stripComments(source) {
  return source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/(^|[^:])\/\/.*$/gm, '$1')
}

/**
 * Reads `workspace:*` dependencies from `pkgJsonPath` and maps each to its `packages/<dir>` name.
 * Fails closed when the manifest or a declared workspace package is missing.
 *
 * @param {string} pkgJsonPath
 * @param {Map<string, string>} nameToDir
 */
function readWorkspaceDeps(pkgJsonPath, nameToDir) {
  if (!existsSync(pkgJsonPath)) {
    throw new Error(`Missing package manifest: ${pkgJsonPath}`)
  }
  const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))
  /** @type {string[]} */
  const dirs = []
  for (const [dep, version] of Object.entries(parsed.dependencies ?? {})) {
    if (typeof version !== 'string' || !version.startsWith('workspace:')) continue
    const dir = nameToDir.get(dep)
    if (!dir) {
      throw new Error(`Workspace dependency ${dep} declared in ${pkgJsonPath} was not found`)
    }
    dirs.push(dir)
  }
  return dirs
}

/**
 * Discovers every workspace package reachable by the renderer from `vite.config.ts` aliases
 * and transitive `workspace:*` dependencies starting from `apps/desktop/package.json`.
 *
 * @param {string} workspaceRoot
 * @param {string} appRoot
 */
function discoverWorkspacePackages(workspaceRoot, appRoot) {
  const packagesDir = join(workspaceRoot, 'packages')
  if (!existsSync(packagesDir)) {
    throw new Error(`Missing workspace packages directory: ${packagesDir}`)
  }
  /** @type {Map<string, string>} */
  const nameToDir = new Map()
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const pkgJson = join(packagesDir, entry.name, 'package.json')
    if (!existsSync(pkgJson)) continue
    const parsed = JSON.parse(readFileSync(pkgJson, 'utf8'))
    if (typeof parsed.name === 'string') {
      nameToDir.set(parsed.name, entry.name)
    }
  }

  const viteConfigPath = join(appRoot, 'vite.config.ts')
  if (!existsSync(viteConfigPath)) {
    throw new Error(`Missing Vite config: ${viteConfigPath}`)
  }
  const viteConfig = stripComments(readFileSync(viteConfigPath, 'utf8'))

  /** @type {Set<string>} */
  const dirs = new Set()
  /** @type {string[]} */
  const queue = []
  for (const match of viteConfig.matchAll(/packages\/([a-z0-9-]+)\/src/g)) {
    queue.push(match[1])
  }
  queue.push(...readWorkspaceDeps(join(appRoot, 'package.json'), nameToDir))

  while (queue.length > 0) {
    const dir = queue.shift()
    if (!dir || dirs.has(dir)) continue
    dirs.add(dir)
    const pkgJson = join(packagesDir, dir, 'package.json')
    for (const depDir of readWorkspaceDeps(pkgJson, nameToDir)) {
      if (!dirs.has(depDir)) queue.push(depDir)
    }
  }

  return [...dirs].toSorted(COMPARE_LEX).map((dir) => `packages/${dir}`)
}

/**
 * Recursively walks `absDir` in sorted POSIX path order, passing each entry to `visit`.
 *
 * @param {string} absDir
 * @param {string} relDir
 * @param {{ skipNames?: Set<string> }} options
 * @param {(abs: string, rel: string) => void} visit
 */
function walkEntries(absDir, relDir, options, visit) {
  const entries = readdirSync(absDir, { withFileTypes: true }).toSorted((a, b) =>
    COMPARE_LEX(a.name, b.name)
  )
  for (const entry of entries) {
    if (options.skipNames?.has(entry.name)) continue
    const abs = join(absDir, entry.name)
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name
    visit(abs, rel)
  }
}

const INPUT_SKIP_NAMES = new Set(['node_modules', '.turbo', '.DS_Store'])

/**
 * Hashes an input file, directory, or symlink (dereferencing symlinks and rejecting cycles
 * or dangling targets) into `contentHash` and `metaHash`.
 *
 * @param {string} absPath
 * @param {string} relPath
 * @param {import('node:crypto').Hash} contentHash
 * @param {import('node:crypto').Hash} metaHash
 * @param {Set<string>} activeDirs
 */
function hashInputEntry(absPath, relPath, contentHash, metaHash, activeDirs) {
  const lstat = lstatSync(absPath, { bigint: true })
  metaHash.update(`${relPath}\0${lstat.ino}:${lstat.size}:${lstat.ctimeNs}:${lstat.mtimeNs}\n`)

  let stat = lstat
  if (lstat.isSymbolicLink()) {
    const linkTarget = readlinkSync(absPath)
    contentHash.update(`symlink\0${relPath}\0${linkTarget}\0`)
    // Throws ENOENT on dangling symlink so broken links fail closed.
    stat = statSync(absPath, { bigint: true })
    metaHash.update(
      `target\0${relPath}\0${stat.ino}:${stat.size}:${stat.ctimeNs}:${stat.mtimeNs}\n`
    )
  }

  if (stat.isDirectory()) {
    const real = realpathSync(absPath)
    if (activeDirs.has(real)) {
      throw new Error(`Symlink cycle detected at ${relPath}`)
    }
    activeDirs.add(real)
    try {
      walkEntries(absPath, relPath, { skipNames: INPUT_SKIP_NAMES }, (childAbs, childRel) => {
        hashInputEntry(childAbs, childRel, contentHash, metaHash, activeDirs)
      })
    } finally {
      activeDirs.delete(real)
    }
    return
  }

  if (!stat.isFile()) {
    throw new Error(`Unsupported input entry type at ${relPath}`)
  }
  const bytes = readFileSync(absPath)
  contentHash.update(`file\0${relPath}\0${bytes.length}\0`).update(bytes).update('\0')
}

/**
 * Hashes an optional input path, recording an explicit `absent` marker when missing so
 * creation and deletion both invalidate the cache.
 *
 * @param {string} absPath
 * @param {string} relPath
 * @param {import('node:crypto').Hash} contentHash
 * @param {import('node:crypto').Hash} metaHash
 * @param {Set<string>} activeDirs
 */
function hashOptionalInput(absPath, relPath, contentHash, metaHash, activeDirs) {
  let exists = true
  try {
    lstatSync(absPath)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      exists = false
    } else {
      throw error
    }
  }
  if (!exists) {
    contentHash.update(`absent\0${relPath}\0`)
    metaHash.update(`absent\0${relPath}\n`)
    return
  }
  hashInputEntry(absPath, relPath, contentHash, metaHash, activeDirs)
}

/**
 * Computes the authoritative input digest and file-metadata stamp for a renderer build.
 *
 * @param {{
 *   workspaceRoot: string,
 *   appRoot: string,
 *   env: NodeJS.ProcessEnv,
 *   viteArgs?: string[],
 *   wrapperFile?: string
 * }} options
 */
export function computeInputSnapshot({
  workspaceRoot,
  appRoot,
  env,
  viteArgs = [],
  wrapperFile = WRAPPER_FILE
}) {
  const contentHash = createHash('sha256')
  const metaHash = createHash('sha256')
  const activeDirs = new Set()
  const e2e = env.VITE_MEMRY_E2E === '1'

  contentHash.update(`stamp-version\0${STAMP_VERSION}\0`)
  contentHash.update(`wrapper\0`).update(readFileSync(wrapperFile)).update('\0')
  contentHash.update(`env\0${JSON.stringify(collectBuildEnv(env))}\0`)
  contentHash.update(`args\0${JSON.stringify(viteArgs)}\0`)

  const requiredDirs = [join(appRoot, 'src', 'renderer'), join(appRoot, 'src', 'generated')]
  for (const absDir of requiredDirs) {
    const relDir = relative(workspaceRoot, absDir).replaceAll('\\', '/')
    if (!existsSync(absDir)) {
      throw new Error(`Missing required input directory: ${relDir}`)
    }
    hashInputEntry(absDir, relDir, contentHash, metaHash, activeDirs)
  }

  const requiredFiles = [
    join(appRoot, 'vite.config.ts'),
    join(appRoot, 'scripts', 'excalidraw-subset-worker-plugin.ts'),
    join(appRoot, 'scripts', 'pdfjs-legacy-plugin.ts'),
    join(appRoot, 'package.json'),
    join(appRoot, 'tsconfig.json'),
    join(appRoot, 'tsconfig.web.json'),
    join(appRoot, 'src-tauri', 'icons', 'icon.png'),
    join(workspaceRoot, 'pnpm-lock.yaml'),
    join(workspaceRoot, 'release-content', 'catalog.mts'),
    join(workspaceRoot, 'release-content', 'desktop.json'),
    join(workspaceRoot, 'release-content', 'published.json'),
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
    hashInputEntry(absFile, relFile, contentHash, metaHash, activeDirs)
  }

  const optionalFiles = [
    join(appRoot, 'src-tauri', 'agent-mcp', 'desktop-api-pending.json'),
    join(workspaceRoot, 'node_modules', '.modules.yaml')
  ]
  for (const absFile of optionalFiles) {
    const relFile = relative(workspaceRoot, absFile).replaceAll('\\', '/')
    hashOptionalInput(absFile, relFile, contentHash, metaHash, activeDirs)
  }

  const tsConfigDir = join(workspaceRoot, 'packages', 'typescript-config')
  if (existsSync(tsConfigDir)) {
    const jsonFiles = readdirSync(tsConfigDir, { withFileTypes: true })
      .filter((entry) => entry.name.endsWith('.json'))
      .toSorted((a, b) => COMPARE_LEX(a.name, b.name))
    for (const entry of jsonFiles) {
      hashInputEntry(
        join(tsConfigDir, entry.name),
        `packages/typescript-config/${entry.name}`,
        contentHash,
        metaHash,
        activeDirs
      )
    }
  } else {
    contentHash.update('absent\0packages/typescript-config\0')
    metaHash.update('absent\0packages/typescript-config\n')
  }

  const workspacePackages = discoverWorkspacePackages(workspaceRoot, appRoot)
  for (const pkgRel of workspacePackages) {
    const pkgJson = join(workspaceRoot, pkgRel, 'package.json')
    hashInputEntry(pkgJson, `${pkgRel}/package.json`, contentHash, metaHash, activeDirs)
    hashOptionalInput(
      join(workspaceRoot, pkgRel, 'tsconfig.json'),
      `${pkgRel}/tsconfig.json`,
      contentHash,
      metaHash,
      activeDirs
    )
    const pkgSrc = join(workspaceRoot, pkgRel, 'src')
    if (!existsSync(pkgSrc)) {
      throw new Error(`Missing workspace package source dir: ${pkgRel}/src`)
    }
    hashInputEntry(pkgSrc, `${pkgRel}/src`, contentHash, metaHash, activeDirs)
  }

  return {
    digest: contentHash.digest('hex'),
    metaStamp: metaHash.digest('hex'),
    e2e
  }
}

/**
 * Removes non-directory macOS Finder `.DS_Store` files under `dir` so Tauri never embeds OS
 * metadata and Finder writes do not invalidate unchanged builds. Performs zero writes when none exist.
 *
 * @param {string} dir
 */
function stripOsMetadata(dir) {
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.name === '.DS_Store' && !entry.isDirectory()) {
      rmSync(abs, { force: true })
    } else if (entry.isDirectory()) {
      stripOsMetadata(abs)
    }
  }
}

/**
 * Streams every file under `outDir` into a single SHA-256 digest and verifies required E2E/non-E2E
 * invariants. Fails closed on missing, empty, symlink, or unexpected output entries.
 *
 * @param {string} outDir
 * @param {{ e2e: boolean }} options
 */
function computeOutputSnapshot(outDir, { e2e }) {
  if (!existsSync(outDir) || !lstatSync(outDir).isDirectory()) {
    throw new Error(`Renderer output directory is missing or not a directory: ${outDir}`)
  }
  const outputHash = createHash('sha256')
  let fileCount = 0
  let hasIndex = false
  let hasRecord = false

  /** @param {string} abs @param {string} rel */
  function visit(abs, rel) {
    const stat = lstatSync(abs)
    if (stat.isDirectory()) {
      walkEntries(abs, rel, {}, visit)
      return
    }
    if (!stat.isFile()) {
      throw new Error(`Unexpected non-file entry in renderer output: ${rel}`)
    }
    const bytes = readFileSync(abs)
    outputHash.update(`file\0${rel}\0${bytes.length}\0`).update(bytes).update('\0')
    fileCount += 1
    if (rel === 'index.html') hasIndex = true
    if (rel === 'record.html') hasRecord = true
  }

  walkEntries(outDir, '', {}, visit)
  if (fileCount === 0) {
    throw new Error(`Renderer output directory is empty: ${outDir}`)
  }
  if (!hasIndex) {
    throw new Error(`Renderer output is missing index.html in ${outDir}`)
  }
  if (e2e && !hasRecord) {
    throw new Error(`E2E renderer output is missing record.html in ${outDir}`)
  }
  if (!e2e && hasRecord) {
    throw new Error(`Non-E2E renderer output must not contain record.html in ${outDir}`)
  }
  return {
    outputDigest: outputHash.digest('hex'),
    fileCount,
    hasIndex,
    hasRecord
  }
}

/**
 * Verifies that `stampPath` matches `inputDigest`, `e2e`, and every file currently in `outDir`.
 *
 * @param {{ stampPath: string, outDir: string, inputDigest: string, e2e: boolean }} options
 */
function verifyStamp({ stampPath, outDir, inputDigest, e2e }) {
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
    typeof stamp.outputDigest !== 'string' ||
    !Number.isInteger(stamp.fileCount) ||
    stamp.fileCount <= 0 ||
    stamp.hasIndex !== true ||
    stamp.hasRecord !== e2e
  ) {
    return { ok: false, reason: 'input or flag mismatch' }
  }

  let actual
  try {
    actual = computeOutputSnapshot(outDir, { e2e })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: message }
  }

  if (actual.fileCount !== stamp.fileCount) {
    return {
      ok: false,
      reason: `output file count mismatch (${actual.fileCount} vs ${stamp.fileCount})`
    }
  }
  if (actual.outputDigest !== stamp.outputDigest) {
    return { ok: false, reason: 'output digest mismatch' }
  }
  return { ok: true, fileCount: actual.fileCount }
}

/**
 * Writes the stamp JSON atomically via a sibling temporary file and rename.
 *
 * @param {string} stampPath
 * @param {{ version: number, inputDigest: string, e2e: boolean, outputDigest: string, fileCount: number, hasIndex: boolean, hasRecord: boolean }} payload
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

/**
 * Default Vite runner preserving the 6 GB V8 heap limit (#6053).
 *
 * @param {{ appRoot: string, viteArgs: string[], env: NodeJS.ProcessEnv, warn: (line: string) => void }} options
 */
function spawnVite({ appRoot, viteArgs, env, warn }) {
  const viteBin = join(appRoot, 'node_modules', 'vite', 'bin', 'vite.js')
  const result = spawnSync(
    process.execPath,
    ['--max-old-space-size=6144', viteBin, 'build', ...viteArgs],
    { cwd: appRoot, env, stdio: 'inherit' }
  )
  if (result.error) throw result.error
  if (result.signal) {
    warn(`build-renderer: Vite terminated by signal ${result.signal}`)
    return 1
  }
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
 *   runVite?: (opts: { appRoot: string, viteArgs: string[], env: NodeJS.ProcessEnv, warn: (line: string) => void }) => number,
 *   log?: (line: string) => void,
 *   warn?: (line: string) => void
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
  const warn = options.warn ?? options.log ?? ((line) => console.warn(line))

  const { force, viteArgs, infoOnly } = parseArgs(argv)
  const ci = isTruthyEnv(env.CI)
  const forceEnv = env.MEMRY_FORCE_RENDERER_BUILD === '1'

  if (ci || viteArgs.length > 0) {
    if (!infoOnly) rmSync(stampPath, { force: true })
    const status = runVite({ appRoot, viteArgs, env, warn })
    return { status, skipped: false, reason: ci ? 'CI' : 'custom Vite flags' }
  }

  const before = computeInputSnapshot({ workspaceRoot, appRoot, env, viteArgs, wrapperFile })
  let reason = force || forceEnv ? 'forced' : ''
  if (!reason) {
    stripOsMetadata(outDir)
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
  const status = runVite({ appRoot, viteArgs, env, warn })
  if (status !== 0) {
    return { status, skipped: false, reason }
  }

  stripOsMetadata(outDir)
  const output = computeOutputSnapshot(outDir, { e2e: before.e2e })
  const after = computeInputSnapshot({ workspaceRoot, appRoot, env, viteArgs, wrapperFile })
  if (after.digest !== before.digest || after.metaStamp !== before.metaStamp) {
    warn('build-renderer: inputs changed during Vite build; skipping stamp write')
    return { status: 0, skipped: false, reason, stamped: false }
  }

  writeStampAtomic(stampPath, {
    version: STAMP_VERSION,
    inputDigest: before.digest,
    e2e: before.e2e,
    ...output
  })
  return { status: 0, skipped: false, reason, stamped: true, fileCount: output.fileCount }
}

if (isMain(import.meta)) {
  const outcome = runBuildRenderer()
  if (outcome.status !== 0) process.exit(outcome.status)
}
