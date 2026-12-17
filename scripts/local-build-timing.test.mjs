import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  symlinkSync,
  unlinkSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

import {
  appendRow,
  classify,
  COMMANDS,
  parseArgs,
  parseMemFreePct,
  parsePs,
  parseSwapMb,
  RUN_COLUMNS,
  SAMPLE_COLUMNS,
  sampleRow,
  seedProfiles
} from './local-build-timing.mjs'

const script = fileURLToPath(new URL('./local-build-timing.mjs', import.meta.url))
const wrapper = fileURLToPath(new URL('./local-build-timing-rusage.py', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'local-build-timing-test-'))
after(() => execFileSync('rm', ['-rf', scratch]))

let dirs = 0
const dir = () => {
  const path = join(scratch, String(dirs++))
  mkdirSync(path, { recursive: true })
  return path
}
const write = (path, text, mode) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
  if (mode) chmodSync(path, mode)
}
const jsonl = (file) =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
const tsv = (file) => {
  // Only the final newline goes: a row of empty trailing cells ends in tabs.
  const [header, ...rows] = readFileSync(file, 'utf8').replace(/\n$/, '').split('\n')
  const columns = header.split('\t')
  return rows.map((r) => Object.fromEntries(r.split('\t').map((v, i) => [columns[i], v])))
}
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8'
  }).trim()
// The environment of a run: no wrapper or target dir of the caller's, and `bin` first on PATH.
const env = (bin, extra = {}) => {
  const clean = { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...extra }
  for (const name of ['RUSTC_WRAPPER', 'CARGO_TARGET_DIR', 'MEMRY_COW_SCRIPT'])
    if (!(name in extra)) delete clean[name]
  return clean
}

describe('the rusage RUSTC_WRAPPER', () => {
  it('records the CPU, peak RSS and unit of its command, keeps its exit status, and nests', () => {
    const work = dir()
    // A rustc stand-in that burns 0.3 s of CPU in 64 MiB it touched, then fails with 3.
    const busy = join(work, 'busy.mjs')
    write(
      busy,
      `const b = Buffer.alloc(64 << 20, 1)
       while (process.cpuUsage().user < 300_000) b[Math.floor(Math.random() * b.length)]++
       process.exit(3)`
    )
    const inner = join(work, 'inner.jsonl')
    const outer = join(work, 'outer.jsonl')
    const args = [busy, '--crate-name', 'memry_desktop', '--test', '--error-format=json']
    const run = spawnSync(wrapper, [wrapper, process.execPath, ...args], {
      env: env(work, { LOCAL_BUILD_TIMING_LOG: inner, LOCAL_BUILD_TIMING_OUTER_LOG: outer })
    })
    assert.equal(run.status, 3, String(run.stderr))

    // The outer call removes its variable, so the nested call writes to the inner log only.
    const [unit] = jsonl(inner)
    assert.deepEqual(
      [unit.program, unit.crate, unit.test, unit.cargoUnit, unit.exit],
      ['node', 'memry_desktop', true, true, 3]
    )
    assert.ok(unit.user + unit.system >= 0.25, `cpu ${unit.user + unit.system}`)
    assert.ok(unit.maxRssBytes >= 64 * 2 ** 20, `rss ${unit.maxRssBytes}`)
    const [whole] = jsonl(outer)
    assert.equal(whole.program, 'local-build-timing-rusage.py')
    assert.ok(whole.user + whole.system >= unit.user + unit.system)
  })
})

describe('the rusage RUSTC_WRAPPER, jobserver', () => {
  it('passes inherited descriptors through, as cargo passes its jobserver to rustc', () => {
    const work = dir()
    // fd 3 stands in for the jobserver pipe; duplicating it fails when the wrapper closed it.
    const run = spawnSync(wrapper, ['/bin/sh', '-c', ': <&3'], {
      env: env(work),
      stdio: ['ignore', 'pipe', 'pipe', 'pipe']
    })
    assert.equal(run.status, 0, String(run.stderr))
  })
})

describe('run', () => {
  // A worktree whose `cargo` compiles a workspace and a registry unit when crates/target is
  // missing, and the workspace unit again when a source is newer than its last build.
  function worktree() {
    const wt = dir()
    const bin = join(wt, 'bin')
    write(join(wt, 'crates/memry-desktop-kernel/src/vault/mod.rs'), 'pub mod watch;\n')
    write(join(wt, 'crates/memry-core/src/lib.rs'), 'pub mod api;\n')
    write(join(wt, '.gitignore'), 'bin/\ncrates/target/\n')
    write(
      join(bin, 'cargo'),
      `#!/bin/sh
unit() { CARGO_MANIFEST_DIR="$2" CARGO_PKG_NAME="$1" "$RUSTC_WRAPPER" true --crate-name "$1" --error-format=json; }
"$RUSTC_WRAPPER" true - --crate-name ___ --print=file-names
if [ ! -d target ]; then
  unit serde /registry/serde-1.0.0; unit memry_desktop "$PWD/memry-desktop"
elif [ -n "$(find memry-desktop-kernel memry-core -name '*.rs' -newer target/built)" ]; then
  unit memry_desktop "$PWD/memry-desktop"
fi
mkdir -p target && touch target/built
exit "\${FAKE_CARGO_EXIT:-0}"
`,
      0o755
    )
    git(wt, 'init', '-q')
    git(wt, 'add', '.')
    git(wt, 'commit', '-qm', 'base')
    return { wt, bin, out: join(wt, 'runs.tsv') }
  }
  const run = ({ wt, bin, out }, scenarios, extraEnv) =>
    spawnSync(
      process.execPath,
      [
        script,
        'run',
        'cargo build -p memry-desktop',
        '--worktree',
        wt,
        '--out',
        out,
        '--scenarios',
        scenarios
      ],
      { encoding: 'utf8', env: env(bin, extraEnv) }
    )

  function disposable(extra = '') {
    const tree = worktree()
    const scripts = join(tree.wt, 'scripts')
    mkdirSync(scripts)
    const cli = join(scripts, 'local-build-timing.mjs')
    copyFileSync(script, cli)
    copyFileSync(wrapper, join(scripts, 'local-build-timing-rusage.py'))
    const cargo = join(tree.bin, 'cargo')
    write(cargo, readFileSync(cargo, 'utf8').replace('exit "', extra + '\nexit "'))
    const path = join(dir(), 'scratch')
    const args = [
      realpathSync(cli),
      'run',
      'cargo build -p memry-desktop',
      '--worktree',
      path,
      '--out',
      tree.out
    ]
    return { ...tree, path, args, options: { encoding: 'utf8', env: env(tree.bin) } }
  }

  it('never edits an existing checkout, even when the command writes the same source', () => {
    const tree = worktree()
    mkdirSync(join(tree.wt, 'crates/target'))
    const result = run(tree, 'edit-desktop')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /owned scratch/)
    assert.equal(existsSync(tree.out), false)
  })

  it('preserves a competing directory when checkout fails', () => {
    const f = disposable()
    write(
      join(f.bin, 'git'),
      `#!/bin/sh
if [ "$3 $4" = "worktree add" ]; then
  mkdir -p "$7"; echo mine > "$7/owner"; exit 1
fi
exec /usr/bin/git "$@"`,
      0o755
    )
    const result = spawnSync(process.execPath, f.args, f.options)
    assert.equal(result.status, 1)
    assert.equal(readFileSync(join(f.path, 'owner'), 'utf8'), 'mine\n')
  })

  it('preserves an owned scratch checkout when a build changes the edited source', () => {
    const f = disposable(
      'if grep -q "const _" memry-core/src/lib.rs; then echo concurrent >> memry-core/src/lib.rs; fi'
    )
    const result = spawnSync(
      process.execPath,
      [...f.args, '--scenarios', 'cold,edit-core'],
      f.options
    )
    assert.equal(result.status, 1, result.stderr)
    assert.match(readFileSync(join(f.path, 'crates/memry-core/src/lib.rs'), 'utf8'), /concurrent/)
  })

  it('does not follow a symlink when applying an edit', () => {
    const f = disposable()
    const file = join(f.wt, 'crates/memry-core/src/lib.rs')
    const outside = join(dir(), 'outside')
    write(outside, 'original')
    unlinkSync(file)
    symlinkSync(outside, file)
    git(f.wt, 'commit', '-qam', 'symlink')
    const result = spawnSync(
      process.execPath,
      [...f.args, '--scenarios', 'cold,edit-core'],
      f.options
    )
    assert.equal(result.status, 1)
    assert.equal(readFileSync(outside, 'utf8'), 'original')
  })

  it('keeps the original intact if writing the edit runs out of space', () => {
    const f = disposable()
    const fault = join(f.wt, 'fault.mjs')
    write(
      fault,
      `
      import fs from 'node:fs'
      import { syncBuiltinESMExports } from 'node:module'
      const write = fs.writeFileSync
      fs.writeFileSync = (path, bytes, ...args) => {
        if (Buffer.isBuffer(bytes) && bytes.includes('const _: u64')) {
          write(path, bytes.subarray(0,3))
          throw new Error('simulated ENOSPC')
        }
        return write(path, bytes, ...args)
      }
      syncBuiltinESMExports()
    `
    )
    const result = spawnSync(
      process.execPath,
      ['--import', fault, ...f.args, '--scenarios', 'cold,edit-core'],
      f.options
    )
    assert.equal(result.status, 1)
    assert.match(result.stderr, /simulated ENOSPC/)
    assert.equal(
      readFileSync(join(f.path, 'crates/memry-core/src/lib.rs'), 'utf8'),
      'pub mod api;\n'
    )
  })

  it('excludes a second creator while checkout is in progress', () => {
    const f = disposable()
    const report = join(f.wt, 'report')
    write(
      join(f.bin, 'git'),
      `#!/bin/sh
if [ "$3 $4" = "worktree add" ]; then
  mkdir -p "$7"
  "${process.execPath}" "${f.args[0]}" run tauri --scenarios seeded --worktree "$7" --out "${f.out}" 2>"${report}"
fi
exec /usr/bin/git "$@"`,
      0o755
    )
    const result = spawnSync(process.execPath, [...f.args, '--scenarios', 'seeded'], f.options)
    assert.equal(result.status, 0, result.stderr)
    assert.match(readFileSync(report, 'utf8'), /EEXIST/)
    assert.equal(tsv(f.out).length, 1)
  })

  it('leaves an interrupted partial checkout for inspection', () => {
    const f = disposable()
    write(
      join(f.bin, 'git'),
      `#!/bin/sh
if [ "$3 $4" = "worktree add" ]; then
  mkdir -p "$7"; echo partial > "$7/file"; kill -TERM "$PPID"; sleep 1; exit 1
fi
exec /usr/bin/git "$@"`,
      0o755
    )
    const result = spawnSync(process.execPath, f.args, f.options)
    assert.equal(result.status, 130, result.stderr)
    assert.equal(readFileSync(join(f.path, 'file'), 'utf8'), 'partial\n')
  })

  it('stops the plan when preparation fails after creating target', () => {
    const f = disposable('exit 101')
    const result = spawnSync(process.execPath, f.args, f.options)
    assert.equal(result.status, 1)
    assert.deepEqual(
      tsv(f.out).map((r) => r.scenario),
      ['cold']
    )
  })

  for (const damage of [
    'rm "$LOCAL_BUILD_TIMING_LOG"',
    ': > "$LOCAL_BUILD_TIMING_LOG"',
    'printf "bad\\nbad\\nbad\\n" > "$LOCAL_BUILD_TIMING_LOG"',
    'printf "{}\\n{}\\n{}\\n" > "$LOCAL_BUILD_TIMING_LOG"'
  ]) {
    it('invalidates lost or corrupt telemetry: ' + damage, () => {
      const f = disposable(damage)
      const result = spawnSync(process.execPath, f.args, f.options)
      assert.equal(result.status, 1, result.stderr)
      assert.deepEqual(
        tsv(f.out).map((r) => [r.status, r.rustc_cpu_s]),
        [['invalid', '']]
      )
    })
  }

  for (const [field, value] of Object.entries({
    test: 'false',
    package: {},
    crate: 7,
    manifestDir: [],
    maxRssBytes: 1.5
  })) {
    it('rejects matching-count telemetry with invalid ' + field, () => {
      const f = disposable(`node -e '
        const fs = require("node:fs")
        const file = process.env.LOCAL_BUILD_TIMING_LOG
        const lines = fs.readFileSync(file, "utf8").split("\\n")
        const probe = JSON.parse(lines[0])
        probe.${field} = ${JSON.stringify(value)}
        lines[0] = JSON.stringify(probe)
        fs.writeFileSync(file, lines.join("\\n"))
      '`)
      const result = spawnSync(process.execPath, f.args, f.options)
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, /invalid rusage/)
      assert.deepEqual(
        tsv(f.out).map((r) => [r.status, r.peak_rss_unit]),
        [['invalid', '']]
      )
    })
  }

  it('does not run a noop after a timeout', () => {
    const f = disposable('sleep 10')
    const result = spawnSync(process.execPath, [...f.args, '--timeout', '0.01'], f.options)
    assert.equal(result.status, 1, result.stderr)
    assert.deepEqual(
      tsv(f.out).map((r) => [r.scenario, r.status]),
      [['cold', 'timeout']]
    )
    assert.equal(existsSync(f.path), false)
  })

  it('terminates a surviving install child before removing its checkout', () => {
    const f = disposable()
    const marker = join(f.wt, 'done')
    write(
      join(f.bin, 'pnpm'),
      `#!/bin/sh
if [ "$1" = install ]; then
  (trap 'test -d "$PWD" && echo stopped > "${marker}"; exit 0' TERM; echo ready > "${marker}"; sleep 6) </dev/null >/dev/null 2>&1 &
  while [ ! -e "${marker}" ]; do sleep 0.05; done
fi
exit 0`,
      0o755
    )
    f.args[2] = 'pnpm build'
    const result = spawnSync(process.execPath, f.args, { ...f.options, timeout: 15000 })
    assert.equal(result.status, 1, result.stderr)
    assert.equal(readFileSync(marker, 'utf8').trim(), 'stopped')
    assert.equal(existsSync(f.path), false)
  })

  it('handles cancellation during install and removes the verified checkout', () => {
    const f = disposable()
    write(join(f.bin, 'pnpm'), '#!/bin/sh\nkill -TERM "$PPID"\nsleep 1\n', 0o755)
    f.args[2] = 'pnpm build'
    const result = spawnSync(process.execPath, f.args, f.options)
    assert.equal(result.status, 130, result.stderr)
    assert.equal(existsSync(f.path), false)
  })

  it('fails visibly if the wrapper cannot log a successful compiler call', () => {
    const work = dir()
    const result = spawnSync(wrapper, ['true'], {
      env: env(work, { LOCAL_BUILD_TIMING_LOG: work })
    })
    assert.notEqual(result.status, 0)
  })

  it('appends one row per scenario and leaves an edited source as it found it', () => {
    const snapshots = dir()
    const source = join(snapshots, 'last')
    const tree =
      disposable(`test -e "${snapshots}/first" || cp -p memry-desktop-kernel/src/vault/mod.rs "${snapshots}/first"
cp -p memry-desktop-kernel/src/vault/mod.rs "${source}"`)
    const result = spawnSync(
      process.execPath,
      [...tree.args, '--scenarios', 'cold,noop,edit-desktop,noop,seeded'],
      tree.options
    )
    const before = statSync(join(snapshots, 'first')).mtimeMs
    assert.equal(result.status, 0, result.stderr)

    const rows = tsv(tree.out)
    const sha = git(tree.wt, 'rev-parse', '--short=10', 'HEAD')
    assert.deepEqual(
      rows.map((r) => [r.scenario, r.status, r.units_workspace, r.units_third_party, r.sha]),
      [
        ['cold', 'ok', '1', '1', sha],
        ['noop', 'ok', '0', '0', sha],
        ['edit-desktop', 'ok', '1', '0', sha],
        // The edit's revert restored the old mtime, so cargo has nothing left to do.
        ['noop', 'ok', '0', '0', sha],
        ['seeded', 'unavailable', '', '', sha]
      ]
    )
    assert.equal(readFileSync(source, 'utf8'), 'pub mod watch;\n')
    // Restored and never later, so cargo still sees its last build as newer.
    const restored = statSync(source).mtimeMs
    assert.ok(restored <= before && before - restored < 2, `${restored} vs ${before}`)
    assert.equal(rows[0].command, 'cargo build -p memry-desktop')
    for (const r of rows.slice(0, 4)) {
      assert.match(r.wall_s, /^\d+\.\d$/)
      assert.match(r.total_cpu_s, /^\d+\.\d$/)
      assert.match(r.load1_start, /^\d+\.\d\d$/)
      assert.match(r.load1_end, /^\d+\.\d\d$/)
    }
    // The stdout rows are the file's rows.
    assert.equal(result.stdout, readFileSync(tree.out, 'utf8'))
    assert.equal(existsSync(tree.path), false)
  })

  it('records a failed build with its exit code and exits 1', () => {
    const tree = worktree()
    const result = run(tree, 'cold', { FAKE_CARGO_EXIT: '101' })
    assert.equal(result.status, 1)
    assert.deepEqual(
      tsv(tree.out).map((r) => [r.status, r.exit_code]),
      [['failed', '101']]
    )
  })

  it('refuses what would measure something else, and appends nothing', () => {
    const tree = worktree()
    mkdirSync(join(tree.wt, 'crates/target'))
    const cold = run(tree, 'cold')
    assert.equal(cold.status, 1)
    assert.match(cold.stderr, /cold needs no .*crates\/target; this worktree is not a scratch one/)
    assert.ok(
      existsSync(join(tree.wt, 'crates/target')),
      'a worktree it did not create keeps its target'
    )

    const fresh = worktree()
    assert.match(run(fresh, 'noop').stderr, /noop needs a built .*: run cold first/)
    assert.match(run(fresh, 'cold', { RUSTC_WRAPPER: 'sccache' }).stderr, /RUSTC_WRAPPER is set/)
    assert.equal(existsSync(fresh.out) || existsSync(tree.out), false)
  })

  it('seeds a scratch worktree via MEMRY_COW_SCRIPT and measures the seeded build', () => {
    const f = disposable()
    const calls = join(f.wt, 'cow-calls.log')
    const helper = join(f.wt, 'fake-cow.py')
    write(
      helper,
      `import os, pathlib, sys
with open(${JSON.stringify(calls)}, "a", encoding="utf-8") as fh:
    fh.write(" ".join(sys.argv[1:]) + "\\n")
profile = sys.argv[2]
target = pathlib.Path("crates/target") / profile
target.mkdir(parents=True, exist_ok=True)
built = pathlib.Path("crates/target/built")
built.touch()
os.utime(built, (0, 0))
print(f"APFS: seeded {profile} from seed-test")
`
    )
    const result = spawnSync(process.execPath, [...f.args, '--scenarios', 'cold,seeded,noop'], {
      encoding: 'utf8',
      env: env(f.bin, { MEMRY_COW_SCRIPT: helper })
    })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(
      tsv(f.out).map((r) => [r.scenario, r.status, r.units_workspace, r.units_third_party]),
      [
        ['cold', 'ok', '1', '1'],
        ['seeded', 'ok', '1', '0'],
        ['noop', 'ok', '0', '0']
      ]
    )
    assert.equal(readFileSync(calls, 'utf8').trim(), 'rust debug')
  })

  it('seeds iOS simulator and host debug profiles for xcframework', () => {
    assert.deepEqual(seedProfiles(COMMANDS.tauri), ['debug'])
    assert.deepEqual(seedProfiles('cargo build -p memry-tauri --release'), ['release'])
    assert.deepEqual(seedProfiles(COMMANDS.xcframework), ['aarch64-apple-ios-sim/debug', 'debug'])
    assert.deepEqual(seedProfiles(`${COMMANDS.xcframework} --release`), [
      'aarch64-apple-ios-sim/release',
      'release'
    ])
    const f = disposable()
    const calls = join(f.wt, 'cow-calls.log')
    const helper = join(f.wt, 'fake-cow.py')
    write(
      join(f.wt, 'crates/memry-core/build-xcframework.sh'),
      '#!/bin/sh\nmkdir -p crates/target\n',
      0o755
    )
    git(f.wt, 'add', 'crates/memry-core/build-xcframework.sh')
    git(f.wt, 'commit', '-qm', 'xcframework stub')
    write(
      helper,
      `import pathlib, sys
with open(${JSON.stringify(calls)}, "a", encoding="utf-8") as fh:
    fh.write(" ".join(sys.argv[1:]) + "\\n")
(pathlib.Path("crates/target") / sys.argv[2]).mkdir(parents=True, exist_ok=True)
print(f"APFS: seeded {sys.argv[2]} from seed-test")
`
    )
    f.args[2] = 'xcframework'
    const result = spawnSync(process.execPath, [...f.args, '--scenarios', 'seeded'], {
      encoding: 'utf8',
      env: env(f.bin, { MEMRY_COW_SCRIPT: helper })
    })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(
      tsv(f.out).map((r) => [r.scenario, r.status]),
      [['seeded', 'ok']]
    )
    assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), [
      'rust aarch64-apple-ios-sim/debug',
      'rust debug'
    ])
  })

  for (const [label, body] of [
    ['missing helper', null],
    ['non-zero exit', 'import sys; sys.exit(1)'],
    ['unavailable message', 'print("No seed needed: debug unavailable")'],
    ['no target produced', 'print("APFS: nothing written")']
  ]) {
    it('falls back to unavailable when seeded helper fails: ' + label, () => {
      const f = disposable()
      const helper = join(f.wt, 'fake-cow.py')
      if (body !== null) write(helper, body + '\n')
      const result = spawnSync(process.execPath, [...f.args, '--scenarios', 'seeded'], {
        encoding: 'utf8',
        env: env(f.bin, { MEMRY_COW_SCRIPT: helper })
      })
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(
        tsv(f.out).map((r) => [r.scenario, r.status]),
        [['seeded', 'unavailable']]
      )
    })
  }

  it('never deletes crates/target in a non-scratch worktree when seeded fails', () => {
    const existing = worktree()
    mkdirSync(join(existing.wt, 'crates/target/debug'), { recursive: true })
    const refused = run(existing, 'seeded')
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /seeded needs no .*crates\/target; this worktree is not a scratch/)
    assert.ok(existsSync(join(existing.wt, 'crates/target/debug')))

    const concurrent = worktree()
    const helper = join(concurrent.wt, 'fake-cow.py')
    write(
      helper,
      `import pathlib
p = pathlib.Path("crates/target/debug/marker")
p.parent.mkdir(parents=True, exist_ok=True)
p.write_text("keep")
print("No seed needed: local debug profile already exists")
`
    )
    const result = run(concurrent, 'seeded', { MEMRY_COW_SCRIPT: helper })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(
      tsv(concurrent.out).map((r) => [r.scenario, r.status]),
      [['seeded', 'unavailable']]
    )
    assert.equal(readFileSync(join(concurrent.wt, 'crates/target/debug/marker'), 'utf8'), 'keep')
  })

  it('removes partial targets when a second xcframework profile fails in a scratch worktree', () => {
    const f = disposable()
    const helper = join(f.wt, 'fake-cow.py')
    write(
      helper,
      `import pathlib, sys
if sys.argv[2] == "aarch64-apple-ios-sim/debug":
    (pathlib.Path("crates/target") / sys.argv[2]).mkdir(parents=True, exist_ok=True)
    print("APFS: seeded simulator")
else:
    sys.exit(1)
`
    )
    f.args[2] = 'xcframework'
    const result = spawnSync(process.execPath, [...f.args, '--scenarios', 'seeded,noop'], {
      encoding: 'utf8',
      env: env(f.bin, { MEMRY_COW_SCRIPT: helper })
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /noop needs a built .*crates\/target: run cold first/)
    assert.deepEqual(
      tsv(f.out).map((r) => [r.scenario, r.status]),
      [['seeded', 'unavailable']]
    )
  })

  it('preserves artifacts instead of deleting target when seed group exit cannot be confirmed', () => {
    const f = disposable()
    const helper = join(f.wt, 'fake-cow.py')
    const fault = join(f.wt, 'fault-kill.mjs')
    const trigger = join(f.wt, 'trigger-eperm')
    write(
      helper,
      `import pathlib, sys
if sys.argv[2] == "aarch64-apple-ios-sim/debug":
    (pathlib.Path("crates/target") / sys.argv[2]).mkdir(parents=True, exist_ok=True)
else:
    pathlib.Path(${JSON.stringify(trigger)}).write_text("1")
`
    )
    write(
      fault,
      `import { existsSync } from 'node:fs'
const kill = process.kill.bind(process)
process.kill = (pid, signal) => {
  if (pid < 0 && existsSync(${JSON.stringify(trigger)})) {
    throw Object.assign(new Error('simulated EPERM'), { code: 'EPERM' })
  }
  return kill(pid, signal)
}
`
    )
    f.args[2] = 'xcframework'
    const result = spawnSync(
      process.execPath,
      ['--import', fault, ...f.args, '--scenarios', 'seeded'],
      { encoding: 'utf8', env: env(f.bin, { MEMRY_COW_SCRIPT: helper }) }
    )
    assert.equal(result.status, 1)
    assert.match(result.stderr, /simulated EPERM/)
    assert.ok(existsSync(join(f.path, 'crates/target/aarch64-apple-ios-sim/debug')))
  })

  it('preserves the cold baseline for noop when seeded is unavailable', () => {
    const f = disposable()
    const result = spawnSync(process.execPath, [...f.args, '--scenarios', 'cold,seeded,noop'], {
      encoding: 'utf8',
      env: env(f.bin, { MEMRY_COW_SCRIPT: join(f.wt, 'missing-cow.py') })
    })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(
      tsv(f.out).map((r) => [r.scenario, r.status, r.units_workspace, r.units_third_party]),
      [
        ['cold', 'ok', '1', '1'],
        ['seeded', 'unavailable', '', ''],
        ['noop', 'ok', '0', '0']
      ]
    )
  })
})

describe('sample', () => {
  // `ps -A -o pid=,pcpu=,rss=,comm=` on the agent Mac, 16 Dec; names may hold spaces.
  const PS = `    1   0.0  14512 /sbin/launchd
  2063  12.5 412000 pi
  2167   3.1 380000 pi
 40001  98.7 1048576 /Users/x/.rustup/toolchains/1.92-aarch64-apple-darwin/bin/rustc
 40002  95.0 524288 /Users/x/.rustup/toolchains/1.92-aarch64-apple-darwin/bin/rustc
 40003  40.0  20480 /Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/ld
 40004   1.0  30720 /Users/x/.cargo/bin/cargo
 40005   7.5  10240 build-script-build
 40006  60.0 204800 /Users/x/memry/node_modules/.pnpm/tsgolint/bin/tsgolint
 40007  20.0 102400 node
 40008  30.0 51200 /Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild
 40009   5.0  8192 /System/Applications/Google Chrome Helper (Renderer)
 40010   2.0  1024 (clang)
`

  it('sums CPU % and RSS per process class', () => {
    assert.equal(classify('/System/Applications/Google Chrome Helper (Renderer)'), 'other')
    const row = sampleRow({
      at: new Date('2026-12-16T12:00:00Z'),
      load: [44.1, 50.25, 61],
      processes: parsePs(PS),
      memFreePct: 41,
      swapUsedMb: 5646.94,
      swapTotalMb: 6144,
      targetWorktrees: 7
    })
    assert.deepEqual(Object.fromEntries(SAMPLE_COLUMNS.map((c) => [c, row[c]])), {
      at: '2026-12-16T12:00:00Z',
      load1: '44.10',
      load5: '50.25',
      load15: '61.00',
      mem_free_pct: 41,
      swap_used_mb: '5647',
      swap_total_mb: '6144',
      target_worktrees: 7,
      rustc_cpu_pct: '193.7',
      rustc_rss_mb: '1536',
      link_cc_cpu_pct: '42.0',
      link_cc_rss_mb: '21',
      cargo_cpu_pct: '8.5',
      cargo_rss_mb: '40',
      tsgolint_cpu_pct: '60.0',
      tsgolint_rss_mb: '200',
      node_cpu_pct: '20.0',
      node_rss_mb: '100',
      xcode_swift_cpu_pct: '30.0',
      xcode_swift_rss_mb: '50',
      pi_cpu_pct: '15.6',
      pi_rss_mb: '773',
      other_cpu_pct: '5.0',
      other_rss_mb: '22'
    })
  })

  it('reads swap and free memory as macOS prints them', () => {
    assert.equal(
      parseSwapMb('total = 6144.00M  used = 5646.94M  free = 497.06M  (encrypted)', 'used'),
      5646.94
    )
    assert.equal(parseSwapMb('total = 8.00G  used = 1.50G  free = 6.50G', 'used'), 1536)
    assert.equal(
      parseMemFreePct('The system has 51539607552 ...\nSystem-wide memory free percentage: 41%\n'),
      41
    )
    assert.equal(parseSwapMb('total = 8.00G  used = 1.50G', 'total'), 8192)
    assert.equal(parseSwapMb('used = 1.50G', 'total'), null)
    assert.equal(parseMemFreePct('garbage'), null)
  })

  it('appends a row from the live machine and counts the worktrees holding a crates/target', (t) => {
    // Node 24 on Linux reports MainThread in ps comm. Give the sampler a known node process.
    if (process.platform === 'linux') {
      const title = process.title
      t.after(() => {
        process.title = title
      })
      process.title = 'node'
    }
    const repo = dir()
    write(join(repo, 'README'), 'x\n')
    git(repo, 'init', '-q')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'base')
    for (const name of ['a', 'b'])
      git(repo, 'worktree', 'add', '-q', '--detach', join(repo, '..', `wt-${name}`))
    mkdirSync(join(repo, '..', 'wt-a', 'crates', 'target'), { recursive: true })
    const out = join(repo, '..', 'samples.tsv')
    for (let i = 0; i < 2; i++) {
      const result = spawnSync(process.execPath, [script, 'sample', '--repo', repo, '--out', out], {
        encoding: 'utf8'
      })
      assert.equal(result.status, 0, result.stderr)
    }
    const rows = tsv(out)
    assert.equal(rows.length, 2)
    assert.equal(rows[0].target_worktrees, '1')
    if (process.platform === 'darwin') {
      assert.match(rows[0].swap_total_mb, /^\d+$/)
      assert.ok(Number(rows[0].swap_total_mb) >= Number(rows[0].swap_used_mb))
    }
    assert.match(rows[0].load1, /^\d+\.\d\d$/)
    // ps names at least this test's own node process.
    assert.ok(Number(rows[0].node_rss_mb) > 0)
  })

  async function writeConcurrently(prefix, workers, failureFile) {
    const barrier = new SharedArrayBuffer(4)
    const code = `
      import { workerData } from 'node:worker_threads'
      import { appendRow } from ${JSON.stringify(new URL('./local-build-timing.mjs', import.meta.url).href)}
      const { prefix, barrier, id, failureFile } = workerData
      const count = new Int32Array(barrier)
      // Keep blocking waits out of module evaluation so V8 can terminate a waiting peer.
      setImmediate(() => {
        for (let i = 0; i < 32; i++) {
          const target = (i + 1) * 4
          if (Atomics.add(count, 0, 1) + 1 === target) Atomics.notify(count, 0)
          const deadline = performance.now() + 30000
          for (;;) {
            const current = Atomics.load(count, 0)
            if (current >= target) break
            if (Atomics.wait(count, 0, current, deadline - performance.now()) === 'timed-out') {
              throw new Error('writer barrier timed out at row ' + i)
            }
          }
          appendRow(id === 1 && failureFile ? failureFile : prefix + i, ['id'], { id })
        }
      })
    `
    const url = new URL('data:text/javascript,' + encodeURIComponent(code))
    try {
      await Promise.all(
        [1, 2, 3, 4].map(
          (id) =>
            new Promise((resolve, reject) => {
              const worker = new Worker(url, { workerData: { prefix, barrier, id, failureFile } })
              workers.push(worker)
              worker.once('error', reject)
              worker.once('exit', (status) =>
                status === 0 ? resolve() : reject(new Error('writer exit ' + status))
              )
            })
        )
      )
    } finally {
      await Promise.all(workers.map((worker) => worker.terminate()))
    }
  }

  it('stops every peer when one writer fails on its first append', async () => {
    const prefix = join(dir(), 'runs-')
    const failureFile = prefix + 'failure'
    writeFileSync(failureFile, 'incompatible\n')
    const workers = []
    await assert.rejects(writeConcurrently(prefix, workers, failureFile), /another header/)
    assert.equal(workers.length, 4)
    assert.ok(workers.every((worker) => worker.threadId === -1))
  })

  it('publishes one header and every row across competing writers', async () => {
    const prefix = join(dir(), 'runs-')
    await writeConcurrently(prefix, [])
    for (let i = 0; i < 32; i++) {
      const [header, ...rows] = readFileSync(prefix + i, 'utf8')
        .trim()
        .split('\n')
      assert.equal(header, 'id')
      assert.deepEqual(rows.toSorted(), ['1', '2', '3', '4'])
    }
  })

  it('refuses to append to a file another version wrote', () => {
    const out = join(dir(), 'runs.tsv')
    writeFileSync(out, 'started_at\tcommand\n')
    assert.throws(() => appendRow(out, RUN_COLUMNS, {}), /has another header/)
    assert.equal(readFileSync(out, 'utf8'), 'started_at\tcommand\n')
  })
})

describe('parseArgs', () => {
  it('rejects unknown scenarios and modes without their required arguments', () => {
    assert.throws(
      () => parseArgs(['run', 'tauri', '--scenarios', 'cold,warm']),
      /unknown scenario warm/
    )
    assert.throws(() => parseArgs(['sample']), /bad arguments for sample/)
    assert.throws(() => parseArgs(['run']), /bad arguments for run/)
    assert.equal(parseArgs(['run', 'tauri', '--timeout', '5']).timeoutMs, 300_000)
  })
})
