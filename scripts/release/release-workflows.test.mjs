// The release-gate steps of the release, rehearsal and smoke workflows, read from the workflow
// files. A step's shell runs under bash with stubs for the Apple tools, so the check itself is
// what fails, not a string match on it.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

const here = import.meta.dirname
const repo = path.resolve(here, '../..')
const workflow = (name) => readFileSync(path.join(repo, '.github/workflows', name), 'utf8')
const manifest = JSON.parse(readFileSync(path.join(here, 'payload-manifest.json'), 'utf8'))
const skip = process.platform === 'win32' && 'the steps run under bash with sh stubs'

/** The lines of the block under `header` (a step or job line), up to the next line as shallow. */
function block(text, header) {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => line.trim() === header)
  assert.notEqual(start, -1, `no "${header}"`)
  const depth = lines[start].search(/\S/)
  const end = lines.findIndex((line, i) => i > start && line.trim() && line.search(/\S/) <= depth)
  return lines.slice(start + 1, end === -1 ? undefined : end)
}

/** The dedented `run: |` script of the step named `name`. */
function stepRun(text, name) {
  const lines = block(text, `- name: ${name}`)
  const at = lines.findIndex((line) => line.trim() === 'run: |')
  assert.notEqual(at, -1, `step "${name}" has no run block`)
  const indent = lines[at + 1].search(/\S/)
  const end = lines.findIndex((line, i) => i > at && line.trim() && line.search(/\S/) < indent)
  return lines
    .slice(at + 1, end === -1 ? undefined : end)
    .map((line) => line.slice(indent))
    .join('\n')
}

function bash(script, { env = {}, stubs = {} } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'release-workflow-'))
  try {
    const bin = path.join(dir, 'bin')
    mkdirSync(bin)
    for (const [name, body] of Object.entries(stubs)) {
      writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`)
      chmodSync(path.join(bin, name), 0o755)
    }
    return spawnSync('bash', ['-e', '-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, ...env, RUNNER_TEMP: dir, PATH: `${bin}:${process.env.PATH}` }
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('final Electron migration ledger gate', { skip }, () => {
  const comparator = 'scripts/check-electron-import-migrations.mjs'
  const historicalDb = path.join('apps', 'desktop', 'src', 'main', 'database')
  const fixture = 'crates/memry-desktop/tests/fixtures/electron-schema'
  const tables = 'crates/memry-desktop/src/electron_import/vault_db/tables/mod.rs'
  const tag = 'refs/tags/electron-final'
  const migration = '0000_initial'
  const sql = 'CREATE TABLE example (id INTEGER);\n'
  const journal = (when) => JSON.stringify({ entries: [{ tag: migration, when }] })

  function withHistory(verify) {
    const root = mkdtempSync(path.join(tmpdir(), 'migration-ledger-'))
    const source = path.join(root, 'source')
    mkdirSync(source)
    const git = (...args) => {
      const result = spawnSync('git', args, { cwd: source, encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
      return result.stdout.trim()
    }
    const put = (file, content) => {
      const dest = path.join(source, file)
      mkdirSync(path.dirname(dest), { recursive: true })
      writeFileSync(dest, content)
    }
    try {
      git('init', '-q', '-b', 'main')
      git('config', 'user.name', 'CI fixture')
      git('config', 'user.email', 'fixture@example.test')
      git('config', 'commit.gpgsign', 'false')
      git('config', 'core.hooksPath', '/dev/null')
      for (const dir of ['drizzle-data', 'drizzle-index']) {
        for (const base of [historicalDb, fixture]) {
          put(path.join(base, dir, 'meta/_journal.json'), journal(123))
          put(path.join(base, dir, `${migration}.sql`), sql)
        }
      }
      put(
        tables,
        'const ELECTRON_DATA_LEDGER_ENDS: &[i64] = &[123];\nconst ELECTRON_INDEX_LEDGER_ENDS: &[i64] = &[123];\n'
      )
      mkdirSync(path.join(source, 'scripts'))
      copyFileSync(path.join(repo, comparator), path.join(source, comparator))
      git('add', '--', 'apps', 'crates', 'scripts')
      git('commit', '-qm', 'Electron source fixture')
      const legacy = git('rev-parse', 'HEAD')
      git('rm', '-qr', '--', historicalDb)
      git('commit', '-qm', 'Tauri source fixture')
      verify({ root, source, legacy, put, git })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('requires the historical journals, matching SQL and timestamps, and accepted ledger ends', () => {
    withHistory(({ source, legacy, put }) => {
      const run = (...args) =>
        spawnSync(process.execPath, [comparator, ...args], { cwd: source, encoding: 'utf8' })
      const checkFailure = (message, ...args) => {
        const result = run(...args)
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, message)
      }
      const compatible = run(legacy)
      assert.equal(compatible.status, 0, compatible.stderr)
      assert.match(compatible.stdout, /reads every migration/)
      checkFailure(/drizzle-data\/meta\/_journal\.json.*does not exist/, 'HEAD')
      checkFailure(/refs\/tags\/electron-final\^\{commit\}/)
      const sqlPath = `${fixture}/drizzle-index/${migration}.sql`
      put(sqlPath, 'CREATE TABLE different (id INTEGER);\n')
      checkFailure(/drizzle-index\/0000_initial\.sql differs/, legacy)
      put(sqlPath, sql)
      put(`${fixture}/drizzle-index/meta/_journal.json`, journal(124))
      checkFailure(/when 123.*124 in the fixture/, legacy)
      put(`${fixture}/drizzle-index/meta/_journal.json`, journal(123))
      put(
        tables,
        'const ELECTRON_DATA_LEDGER_ENDS: &[i64] = &[123];\nconst ELECTRON_INDEX_LEDGER_ENDS: &[i64] = &[999];\n'
      )
      checkFailure(
        /last migration 0000_initial \(123\) is not in ELECTRON_INDEX_LEDGER_ENDS/,
        legacy
      )
    })
  })

  for (const [file, steps] of [
    ['publish-release.yml', ['Validate the final Electron migration ledger']],
    ['electron-import-migrations.yml', ['Fetch the final Electron source', 'Compare']]
  ]) {
    it(`${file} fetches the oracle explicitly and rejects a moved tag`, () => {
      withHistory(({ root, source, legacy, git }) => {
        git('tag', 'electron-final', legacy)
        const checkout = path.join(root, 'checkout')
        git('clone', '--quiet', '--no-tags', '--depth=1', `file://${source}`, checkout)
        const step = steps.map((name) => stepRun(workflow(file), name)).join('\n')
        const result = spawnSync('bash', ['-e', '-c', step], {
          cwd: checkout,
          encoding: 'utf8',
          env: { ...process.env, RUNNER_TEMP: root, GITHUB_OUTPUT: path.join(root, 'outputs') }
        })
        assert.notEqual(result.status, 0)
        assert.match(
          result.stdout + result.stderr,
          /refs\/tags\/electron-final resolved to unexpected commit/
        )
        const fetched = spawnSync('git', ['rev-parse', tag], { cwd: checkout, encoding: 'utf8' })
        assert.equal(fetched.status, 0, fetched.stderr)
        assert.equal(fetched.stdout.trim(), legacy)
      })
    })
  }
})

// The sidecars sign-macos-bundle.sh signs with an entitlements file that grants nothing.
const noGrantSidecars = (() => {
  const table = readFileSync(path.join(here, 'sign-macos-bundle.sh'), 'utf8').match(
    /^sidecars='([^']*)'$/m
  )
  assert.ok(table, 'sign-macos-bundle.sh has no sidecars table')
  return table[1]
    .split('\n')
    .map((row) => row.split(' '))
    .filter(([, file]) => !readFileSync(path.join(repo, file), 'utf8').includes('<key>'))
    .map(([name]) => name)
})()

describe('the packed-bundle check', { skip }, () => {
  const steps = [
    ['publish-release.yml', 'Check the packed bundle'],
    ['update-bridge-rehearsal.yml', 'Entitlements and Info.plist of the packed bundle']
  ]
  // `granted` is the one binary codesign reports an entitlement for.
  const runStep = (file, name, granted, { omitShipIt = false } = {}) => {
    const extractStub = omitShipIt
      ? ':'
      : 'mkdir -p inspect/MemryNote.app/Contents/Frameworks/Squirrel.framework/Resources && touch inspect/MemryNote.app/Contents/Frameworks/Squirrel.framework/Resources/ShipIt && chmod +x inspect/MemryNote.app/Contents/Frameworks/Squirrel.framework/Resources/ShipIt'
    return bash(stepRun(workflow(file), name).replaceAll(/\$\{\{ matrix\.\w+ \}\}/g, 'arm64'), {
      stubs: {
        codesign: `case "$*" in *--xml*/${granted}) echo '<dict><key>com.apple.security.cs.allow-jit</key><true/></dict>' ;; *--xml*) echo '<dict></dict>' ;; esac`,
        lipo: 'echo arm64',
        spctl: "echo 'source=Notarized Developer ID'",
        ditto: extractStub,
        unzip: extractStub,
        ...Object.fromEntries(['node', 'plutil', 'xcrun'].map((t) => [t, ':']))
      }
    })
  }

  it('signs the worker with no entitlements', () => {
    assert.deepEqual(noGrantSidecars.toSorted(), ['memry-ml-worker'])
  })

  for (const [file, name] of steps) {
    it(`${file} passes a bundle whose sidecars carry no entitlements`, () => {
      const result = runStep(file, name, 'none')
      assert.equal(result.status, 0, result.stdout + result.stderr)
    })

    for (const sidecar of noGrantSidecars) {
      it(`${file} fails when ${sidecar} carries entitlements`, () => {
        const result = runStep(file, name, sidecar)
        assert.notEqual(result.status, 0)
        assert.match(result.stdout, new RegExp(`::error::the packed ${sidecar} has entitlements`))
      })
    }

    it(`${file} fails when the Squirrel relaunch shim is missing`, () => {
      const result = runStep(file, name, 'none', { omitShipIt: true })
      assert.notEqual(result.status, 0)
      assert.match(result.stdout, /::error::the packed bundle lacks the Squirrel relaunch shim/)
    })

    it(`${file} fails when the Squirrel relaunch shim carries entitlements`, () => {
      const result = runStep(file, name, 'ShipIt')
      assert.notEqual(result.status, 0)
      assert.match(result.stdout, /::error::the packed Squirrel relaunch shim has entitlements/)
    })
  }
})

for (const file of ['update-bridge-rehearsal.yml', 'publish-release.yml']) {
  it(
    `${file} reports unsigned phases without copying logs or masking build failures`,
    { skip },
    () => {
      const step = stepRun(workflow(file), 'Build bundle (unsigned)')
        .replaceAll('${{ matrix.triple }}', 'aarch64-apple-darwin')
        .replaceAll('scripts/release/', `${here}/`)
      const run = (status) =>
        bash(
          `export GITHUB_STEP_SUMMARY="$RUNNER_TEMP/summary"\ntrap 'cat "$GITHUB_STEP_SUMMARY"' EXIT\n${step}`,
          {
            env: { VERSION: '2099.101.1' },
            stubs: {
              pnpm: `echo '✓ built in 3m 5s'
            echo 'Finished \`release\` profile [optimized] target(s) in 80m 46s' >&2
            echo 'private diagnostic' >&2
            if [ ${status} != 0 ]; then exit ${status}; fi
            echo 'Bundling MemryNote.app (/private/build/MemryNote.app)' >&2
            echo 'Finished 1 bundle at:' >&2`
            }
          }
        )
      const success = run(0)
      assert.equal(success.status, 0, success.stderr)
      const summary = success.stdout.split('### Unsigned macOS build')[1]
      assert.match(summary, /Vite.*3m 5s/)
      assert.match(summary, /Cargo.*80m 46s/)
      assert.match(summary, /Bundling.*[0-9.]+ s/)
      assert.doesNotMatch(summary, /private/)
      const failure = run(42)
      assert.equal(failure.status, 42)
      assert.match(failure.stdout, /Bundling.*unavailable/)
    }
  )

  it(`${file} checks every Windows executable and DLL for a VC++ redistributable import`, () => {
    const script = stepRun(workflow(file), 'Check the exe needs no VC++ redistributable')
    const checked = [...script.matchAll(/pe-imports\.mjs pack\/(\S+)/g)].map((match) => match[1])
    const { executables, resources } = manifest.platforms.windows
    const dlls = resources.filter((name) => name.endsWith('.dll'))
    assert.deepEqual(new Set(checked), new Set([...executables, ...dlls]))
  })
  it(`${file} stages the macOS Squirrel relaunch shim before signing and verifies it after pack`, () => {
    const text = workflow(file)
    const signStep = stepRun(text, 'Sign nested code and the bundle')
    const shimIdx = signStep.indexOf('scripts/release/stage-squirrel-relaunch-shim.sh')
    const signIdx = signStep.indexOf('scripts/release/sign-macos-bundle.sh')
    assert.ok(shimIdx !== -1, `${file} does not stage the Squirrel relaunch shim`)
    assert.ok(shimIdx < signIdx, `${file} must stage the Squirrel relaunch shim before signing`)
    assert.match(text, /Contents\/Frameworks\/Squirrel\.framework\/Resources\/ShipIt/)
  })
}

it('leaves the macOS rehearsal 10 minutes to sign and pack when both builds reach their limits (#7591)', () => {
  const mac = block(workflow('update-bridge-rehearsal.yml'), 'macos:').join('\n')
  const [job, ...steps] = [...mac.matchAll(/timeout-minutes: (\d+)/g)].map((m) => Number(m[1]))
  assert.equal(steps.length, 2)
  const builds = steps.reduce((sum, minutes) => sum + minutes, 0)
  assert.ok(job >= builds + 10, `the job stops after ${job} minutes, its builds after ${builds}`)
})

for (const name of [
  'Fail an install, then relaunch mid-install',
  'Restart to install, then relaunch mid-install'
]) {
  it(`${name}: requires a new boot stop at the updater guard`, { skip }, () => {
    const step = stepRun(workflow('update-bridge-rehearsal.yml'), name).split('\n')
    const before = step.filter((line) => /^\s*(?:count\(\)|halted=)/.test(line)).join('\n')
    const check = step.find((line) => line.includes('the guarded launch did not halt its boot'))
    assert.ok(check)
    const guard = 'boot stopped stage=Guards name=updater relaunch guard'
    const run = (next) =>
      bash(`logs() { echo "$lines"; }
lines='${guard}'
${before}
lines="$lines
${next}"
${check}`)
    const guarded = run(guard)
    assert.equal(guarded.status, 0, guarded.stdout + guarded.stderr)
    const suspended = run('boot stopped stage=Handlers name=manage account')
    assert.equal(suspended.status, 1)
    assert.match(suspended.stdout, /the guarded launch did not halt its boot/)
  })
}

describe('the rehearsal installer size check', { skip }, () => {
  const version = '2099.101.1'
  const limit = 180 * 1024 * 1024
  const script = stepRun(
    workflow('update-bridge-rehearsal.yml'),
    'Check the installer size'
  ).replaceAll('scripts/perf/', `${path.join(repo, 'scripts/perf')}/`)
  // `out/` as vpk leaves it: the unversioned AppImage and the versioned full package.
  const run = (appImageBytes) =>
    bash(
      `mkdir out && truncate -s ${appImageBytes} out/MemryNote.AppImage && truncate -s ${3 * limit} out/MemryNote-${version}-linux-full.nupkg\n${script}`,
      { env: { VERSION: version } }
    )

  it('passes an AppImage at the Linux budget and prints its size', () => {
    const result = run(limit)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(
      result.stdout,
      new RegExp(`MemryNote-${version}-x86_64\\.AppImage \\| ${limit} \\|`)
    )
  })

  it('fails an AppImage one byte over the Linux budget', () => {
    const result = run(limit + 1)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /over: MemryNote-2099\.101\.1-x86_64\.AppImage/)
  })
})

it('update-bridge-rehearsal.yml builds the app with the OneNote client id, as the release does', () => {
  const text = workflow('update-bridge-rehearsal.yml')
  const line = 'ONENOTE_CLIENT_ID: ${{ secrets.ONENOTE_CLIENT_ID }}'
  for (const step of ['Build', 'Build bundle (unsigned)', 'Build AppImage']) {
    assert.ok(
      block(text, `- name: ${step}`).some((l) => l.trim() === line),
      `${step} lacks ${line}`
    )
  }
  assert.ok(workflow('publish-release.yml').includes(line))
})

describe('velopack-smoke.yml', { skip }, () => {
  const text = workflow('velopack-smoke.yml')
  const guard = stepRun(text, 'from_version and to_version differ')

  it('refuses a dispatch whose from_version equals to_version', () => {
    const result = bash(guard, { env: { FROM_VERSION: '2026.1201.1', TO_VERSION: '2026.1201.1' } })
    assert.notEqual(result.status, 0)
    assert.match(result.stdout, /::error::from_version and to_version are both 2026\.1201\.1/)
  })

  it('passes a dispatch that updates to a newer version', () => {
    const result = bash(guard, { env: { FROM_VERSION: '2026.1130.1', TO_VERSION: '2026.1201.1' } })
    assert.equal(result.status, 0, result.stdout + result.stderr)
  })

  for (const job of ['smoke-windows', 'smoke-macos', 'smoke-linux']) {
    it(`${job} waits for the version check`, () => {
      assert.ok(
        block(text, `${job}:`).some((line) => line.trim() === 'needs: versions'),
        job
      )
    })
  }
})

describe('Linux AppDir desktop entry normalization', () => {
  for (const file of ['publish-release.yml', 'update-bridge-rehearsal.yml', 'release-size.yml']) {
    it(`${file} normalizes MemryNote.desktop to memrynote.desktop in Extract AppDir`, () => {
      const script = stepRun(workflow(file), 'Extract AppDir')
      assert.match(script, /scripts\/release\/normalize-linux-desktop\.sh MemryNote\.AppDir/)
    })
  }
})

describe('publish-release.yml release inputs', { skip }, () => {
  it('fetches isPrerelease so release-inputs.mjs previous skips canaries and non-calendar tags', () => {
    const resolveStep = stepRun(
      workflow('publish-release.yml'),
      'Resolve publish-day version'
    ).replaceAll(
      'scripts/resolve-release-version.mjs',
      path.join(repo, 'scripts/resolve-release-version.mjs')
    )
    const releaseInputs = path.join(repo, 'scripts/release/release-inputs.mjs')
    const ghStub = `
case "$*" in
  *isPrerelease*)
    cat <<'JSON'
[
  {"tagName":"v2026-12-20","isDraft":false,"isPrerelease":true,"createdAt":"2026-12-20T08:00:00Z"},
  {"tagName":"ort-static-1.31.0-r3","isDraft":false,"isPrerelease":false,"createdAt":"2026-12-19T08:00:00Z"},
  {"tagName":"vnext","isDraft":true,"isPrerelease":false,"createdAt":"2026-12-21T08:00:00Z"},
  {"tagName":"v2026-12-02","isDraft":false,"isPrerelease":false,"createdAt":"2026-12-02T08:00:00Z"}
]
JSON
    ;;
  *)
    cat <<'JSON'
[
  {"tagName":"v2026-12-20","isDraft":false,"createdAt":"2026-12-20T08:00:00Z"},
  {"tagName":"v2026-12-02","isDraft":false,"createdAt":"2026-12-02T08:00:00Z"}
]
JSON
    ;;
esac`
    const result = bash(
      `export GITHUB_OUTPUT="$RUNNER_TEMP/github-output"\n${resolveStep}\nnode "${releaseInputs}" previous "$RUNNER_TEMP/releases.json" --exclude-tag vnext`,
      {
        env: { DRAFT_TAG: 'vnext' },
        stubs: { gh: ghStub }
      }
    )
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.equal(result.stdout.trim().split('\n').at(-1), 'v2026-12-02')
  })
})
