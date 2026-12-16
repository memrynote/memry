import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { plannedIpcChecks } from './check-staged-ipc.mjs'

const ELECTRON = 'pnpm --filter @memry/desktop ipc:check'
const TAURI = 'pnpm --filter @memry/desktop-tauri ipc:check'
const TAURI_TABLES = 'pnpm --filter @memry/desktop-tauri ipc:check:tables'

const COMMAND = 'apps/desktop-tauri/src-tauri/src/commands/tags.rs'
const DESKTOP_TYPE = 'crates/memry-desktop-kernel/src/tags/types.rs'
const DESKTOP_SERVICE = 'crates/memry-desktop-kernel/src/tags/service.rs'
const POPUP = 'apps/desktop-tauri/src-tauri/src/menu/popup.rs'
const REGISTRY = 'apps/desktop-tauri/src-tauri/src/registry/tags.rs'
const CONTRACT = 'packages/contracts/src/commands.ts'

const committed = {
  [COMMAND]:
    '#[tauri::command]\n#[specta::specta]\npub fn tags_rename(id: String, name: String) {}\n',
  [DESKTOP_TYPE]: '#[derive(serde::Serialize, specta::Type)]\npub struct Tag { pub count: i64 }\n',
  [DESKTOP_SERVICE]: 'pub fn rename(id: &str) -> usize { id.len() }\n',
  [POPUP]: '#[derive(specta::Type)]\npub struct PopupItem { pub id: String }\n',
  [REGISTRY]: 'crate::commands::tags::tags_rename,\n',
  [CONTRACT]: "export const COMMANDS = ['tags']\n"
}

// A repository holding `committed`, with `stage` run on it, handed to `inspect` and then removed.
function withRepo(stage, inspect) {
  const root = mkdtempSync(join(tmpdir(), 'staged-ipc-'))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  try {
    git('init', '-q')
    for (const [path, text] of Object.entries(committed)) write(path, text)
    git('add', '--', ...Object.keys(committed))
    git(
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'base'
    )
    stage({ git, write })
    return inspect(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// The planned commands for `committed` with `stage` run on it.
function plan(stage) {
  return withRepo(stage, (root) =>
    plannedIpcChecks(root).map(({ args }) => `pnpm ${args.join(' ')}`)
  )
}

function edit(path, text) {
  return ({ git, write }) => {
    write(path, text)
    git('add', '--', path)
  }
}

describe('pre-commit IPC check selection', () => {
  it('skips the bindings build for a Rust file that never mentions specta', () => {
    assert.deepEqual(plan(edit(DESKTOP_SERVICE, 'pub fn rename(id: &str) -> usize { 0 }\n')), [])
  })

  it('builds the bindings when a command argument type changes', () => {
    const changed = committed[COMMAND].replace('name: String', 'name: u32')
    assert.deepEqual(plan(edit(COMMAND, changed)), [TAURI])
  })

  it('builds the bindings when an exported type loses its specta derive', () => {
    assert.deepEqual(plan(edit(DESKTOP_TYPE, 'pub struct Tag { pub count: i64 }\n')), [TAURI])
  })

  it('builds the bindings when a file with exported types is deleted or renamed', () => {
    assert.deepEqual(
      plan(({ git }) => git('rm', '-q', '--', DESKTOP_TYPE)),
      [TAURI]
    )
    const renamed = DESKTOP_TYPE.replace('types.rs', 'model.rs')
    assert.deepEqual(
      plan(({ git }) => git('mv', DESKTOP_TYPE, renamed)),
      [TAURI]
    )
  })

  it('builds the bindings for exported types outside the command folders', () => {
    const changed = committed[POPUP].replace('id: String', 'id: u32')
    assert.deepEqual(plan(edit(POPUP, changed)), [TAURI])
  })

  it('builds the bindings for a command list change', () => {
    assert.deepEqual(plan(edit(REGISTRY, '')), [TAURI])
  })

  it('checks Electron and the contract tables without cargo for a contracts change', () => {
    assert.deepEqual(plan(edit(CONTRACT, "export const COMMANDS = ['tags', 'notes']\n")), [
      ELECTRON,
      TAURI_TABLES
    ])
  })

  // The hook ran only when `process.argv[1]` ended in `/check-staged-ipc.mjs`, so node started
  // through a symlink (or with Windows backslashes) exited 0 and checked nothing.
  it('runs the planned check when started through a symlink with another name', (t) => {
    const changed = committed[COMMAND].replace('name: String', 'name: u32')
    withRepo(edit(COMMAND, changed), (root) => {
      const bin = join(root, '.bin')
      mkdirSync(bin)
      const link = join(bin, 'pre-commit-ipc.mjs')
      try {
        symlinkSync(fileURLToPath(new URL('./check-staged-ipc.mjs', import.meta.url)), link)
      } catch (error) {
        if (process.platform === 'win32' && error.code === 'EPERM') {
          t.skip('Windows refuses this user symlinks')
          return
        }
        throw error
      }
      // A stand-in pnpm on PATH that echoes its arguments instead of building the bindings.
      writeFileSync(join(bin, 'pnpm'), '#!/bin/sh\necho "fake-pnpm $*"\n')
      chmodSync(join(bin, 'pnpm'), 0o755)
      writeFileSync(join(bin, 'pnpm.cmd'), '@echo fake-pnpm %*\r\n')
      const result = spawnSync(process.execPath, [link], {
        cwd: root,
        encoding: 'utf8',
        // A kill for a hung child, not a performance bound.
        timeout: 60_000,
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` }
      })
      assert.equal(result.status, 0, result.stderr)
      assert.equal(
        result.stdout,
        `pre-commit: ${TAURI} (staged ${COMMAND})\nfake-pnpm --filter @memry/desktop-tauri ipc:check\n`
      )
    })
  })
})
