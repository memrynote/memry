#!/usr/bin/env node
/**
 * Fails when the Rust channel is pinned in a second place (#7764).
 *
 * rustup takes the toolchain from the nearest rust-toolchain(.toml) above the
 * working directory, so the root `rust-toolchain.toml` covers every cargo run in
 * the checkout. A second pin splits the checkout: cargo compiles twice into the
 * one target dir and stops matching CI. The likeliest way back is a main ->
 * feat/tauri-v2 sync that keeps main's `crates/rust-toolchain.toml`.
 *
 * Fails on:
 * - a rust-toolchain(.toml), tracked or untracked and not ignored, other than the root
 *   one and ALLOWED;
 * - a `toolchain:` or `RUST_TOOLCHAIN:` version in .github/workflows that is
 *   not the root channel (CI installs it with dtolnay/rust-toolchain).
 *
 *   node scripts/check-rust-toolchain-pin.mjs [repo-root]
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT_PIN = 'rust-toolchain.toml'
// cargo-fuzz needs nightly; markdown-fuzz.yml names the same date.
const ALLOWED = new Set(['crates/memry-core/fuzz/rust-toolchain.toml'])

const repoRoot = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..'))
const git = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' })
const channelOf = (text) => /^\s*channel\s*=\s*"([^"]+)"/m.exec(text)?.[1]

const errors = []
const tracked = git(
  'ls-files',
  '-z',
  '-co',
  '--exclude-standard',
  '--',
  ':(glob)**/rust-toolchain',
  ':(glob)**/rust-toolchain.toml'
)
  .split('\0')
  .filter(Boolean)
const channel = tracked.includes(ROOT_PIN)
  ? channelOf(readFileSync(join(repoRoot, ROOT_PIN), 'utf8'))
  : undefined
if (!channel) errors.push(`${ROOT_PIN}: missing, or it names no channel`)

for (const path of tracked) {
  if (path === ROOT_PIN || ALLOWED.has(path)) continue
  const other = channelOf(readFileSync(join(repoRoot, path), 'utf8')) ?? 'no channel'
  errors.push(`${path}: a second pin (${other}); delete it, ${ROOT_PIN} covers the whole checkout`)
}

const workflows = git('ls-files', '-z', '--', '.github/workflows/*.yml').split('\0').filter(Boolean)
for (const path of workflows) {
  readFileSync(join(repoRoot, path), 'utf8')
    .split('\n')
    .forEach((line, i) => {
      const version =
        /^\s*(?:toolchain|RUST_TOOLCHAIN):\s*'?(\d+\.\d+(?:\.\d+)?)'?\s*(?:#.*)?$/.exec(line)?.[1]
      if (channel && version && version !== channel) {
        errors.push(`${path}:${i + 1}: installs Rust ${version}, ${ROOT_PIN} pins ${channel}`)
      }
    })
}

if (errors.length > 0) {
  console.error(`Rust toolchain pin:\n${errors.map((e) => `  ${e}`).join('\n')}`)
  process.exit(1)
}
console.log(`Rust toolchain pin: ${channel} in ${ROOT_PIN}, ${workflows.length} workflows agree`)
