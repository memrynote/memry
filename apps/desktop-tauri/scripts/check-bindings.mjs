import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve('../..')
const bindings = 'src/generated/bindings.ts'
const app = 'apps/desktop-tauri'

function snapshot() {
  // Git enumerates inputs, not contents: staged and unstaged edits must both count.
  const files = execFileSync(
    'git',
    [
      'ls-files',
      '-z',
      '--cached',
      '--others',
      // A local ignore rule can hide a live Rust module. Prune build trees explicitly
      // instead; these exclusions apply only to untracked files.
      '--exclude=/crates/target/',
      '--exclude=/crates/memry-core/fuzz/target/',
      `--exclude=/${app}/src-tauri/target/`,
      `--exclude=/${app}/src-tauri/gen/`,
      `--exclude=/${app}/src-tauri/binaries/`,
      `--exclude=/${app}/src-tauri/resources/pdfium/`,
      '--exclude=node_modules/',
      '--exclude=.turbo/',
      '--exclude=/packages/contracts/dist/',
      '--',
      'crates',
      'rust-toolchain.toml',
      'rust-toolchain',
      'apps/rust-toolchain*',
      `${app}/rust-toolchain*`,
      '.cargo',
      'apps/.cargo',
      `${app}/.cargo`,
      `${app}/src-tauri`,
      `${app}/${bindings}`,
      'packages/contracts'
    ],
    { cwd: root, encoding: 'utf8', timeout: 30000 }
  )
    .split('\0')
    .filter(Boolean)
    .toSorted()
  for (const required of [
    'crates/Cargo.lock',
    `${app}/${bindings}`,
    `${app}/src-tauri/permissions/app-all.json`
  ]) {
    if (!files.includes(required)) throw new Error(`missing input: ${required}`)
  }
  const hash = createHash('sha256').update(readFileSync(import.meta.filename))
  hash.update(
    JSON.stringify([
      process.platform,
      process.arch,
      process.env.RUSTUP_TOOLCHAIN,
      process.env.RUSTFLAGS,
      process.env.CARGO_ENCODED_RUSTFLAGS,
      process.env.CARGO_BUILD_TARGET
    ])
  )
  // Keep local change times out of the shared key, but detect edits reverted during Cargo.
  const stamps = createHash('sha256')
  for (const path of files) {
    if (/(^|\/)(\.env[^/]*|\.dev\.vars|credentials(?:\.toml)?|[^/]*\.(pem|key|p12))$/i.test(path)) {
      throw new Error('private local file in input tree')
    }
    const file = join(root, path)
    const stat = statSync(file, { bigint: true })
    if (!stat.isFile()) throw new Error(`not a regular file: ${path}`)
    stamps.update(`${stat.ino}:${stat.ctimeNs};`)
    const bytes = readFileSync(file)
    hash.update(`${path}\0${bytes.length}:`).update(bytes)
  }
  return { key: hash.digest('hex'), stamps: stamps.digest('hex') }
}

function check() {
  const result = spawnSync(
    'cargo',
    [
      'run',
      '--manifest-path',
      '../../crates/Cargo.toml',
      '-p',
      'memry-tauri-bindings',
      '--',
      '--check',
      bindings
    ],
    { stdio: 'inherit', timeout: 3600000 }
  )
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function main() {
  // A target runner can exit successfully without ever executing the exporter.
  if (
    process.env.CI !== undefined ||
    Object.keys(process.env).some((key) => /^CARGO_TARGET_.+_RUNNER$/i.test(key))
  ) {
    return check()
  }
  let before, marker
  try {
    before = snapshot()
    marker = join(
      process.env.XDG_CACHE_HOME || join(homedir(), '.cache'),
      'memrynote',
      'ipc-check',
      before.key
    )
    if (
      !process.argv.includes('--force') &&
      statSync(marker, { throwIfNoEntry: false })?.isDirectory()
    ) {
      console.log(`ipc:check skipped Cargo: ${before.key}`)
      return
    }
  } catch (error) {
    console.warn('ipc:check cache unavailable; running Cargo:', error.message)
    return check()
  }
  check()
  try {
    const after = snapshot()
    if (before.key !== after.key || before.stamps !== after.stamps) {
      console.warn('ipc:check inputs changed during validation; not cached')
      return
    }
    // Creating the empty leaf directory publishes a complete pass atomically across worktrees.
    mkdirSync(marker, { recursive: true, mode: 0o700 })
  } catch (error) {
    console.warn('ipc:check could not cache pass:', error.message)
  }
}

main()
