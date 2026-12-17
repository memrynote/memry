import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'

const app = resolve(import.meta.dirname, '..')
const repo = resolve(app, '../..')

// `ipc:check:tables` runs these generators with `--check`. They ran only when `process.argv[1]`
// equalled the module path, so started through a symlink they exited 0 with no output and a
// drifted table passed. Each case copies the generator into a temp checkout whose table is stale
// and starts it through a symlink.
for (const [script, table, message] of [
  [
    'generate-menu-table.mjs',
    'crates/memry-desktop-kernel/src/shell/menu_table.generated.rs',
    /menu_table\.generated\.rs is stale/
  ],
  [
    'generate-ocr-language-data.mjs',
    'crates/memry-desktop/src/services/ocr_languages/data.generated.rs',
    /data\.generated\.rs is stale/
  ]
]) {
  test(`${script} --check fails on a stale table when started through a symlink`, (t) => {
    const root = mkdtempSync(join(tmpdir(), 'ipc-tables-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const copy = join(root, 'apps/desktop-tauri/scripts', script)
    for (const [from, to] of [
      [join(repo, 'scripts/release/is-main.mjs'), join(root, 'scripts/release/is-main.mjs')],
      [join(app, 'scripts', script), copy]
    ]) {
      mkdirSync(dirname(to), { recursive: true })
      copyFileSync(from, to)
    }
    mkdirSync(dirname(join(root, table)), { recursive: true })
    writeFileSync(join(root, table), 'stale\n')
    const link = join(root, 'link', script)
    mkdirSync(dirname(link))
    try {
      symlinkSync(
        join(app, 'node_modules'),
        join(root, 'apps/desktop-tauri/node_modules'),
        'junction'
      )
      symlinkSync(copy, link)
    } catch (error) {
      if (process.platform === 'win32' && error.code === 'EPERM') {
        t.skip('Windows refuses this user symlinks')
        return
      }
      throw error
    }

    const run = spawnSync(process.execPath, ['--import', 'tsx', link, '--check'], {
      cwd: app,
      encoding: 'utf8'
    })
    assert.equal(run.status, 1, run.stderr)
    assert.match(run.stderr, message)
  })
}
