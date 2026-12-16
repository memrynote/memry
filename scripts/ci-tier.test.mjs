import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { runInNewContext } from 'node:vm'

// The tier decides which CI jobs a diff skips, and a skipped job reports green. These cases pin the
// skips: a change that can break an app must not land in a tier that never builds it.
const repo = new URL('..', import.meta.url).pathname
const tierDir = join(repo, '.github/actions/ci-tier')
const tierScript = join(tierDir, 'tier.sh')
const pathsAction = join(repo, '.github/actions/paths-changed')
const listFilter = readFileSync(join(pathsAction, 'action.yml'), 'utf8').match(/--jq '([^']+)'/)[1]
const postMergeScript = join(tierDir, 'post-merge.sh')

// A large PR lists thousands of files (the API stops at 3000); a match early in the list must still
// count. 2999 files outgrow the pipe buffer that once turned a match into a miss.
function largeDiff(first, total = 2999) {
  const files = [first]
  for (let i = 1; i < total; i++) files.push(`apps/docs/src/generated/page-${i}.md`)
  return files
}

// Runs paths-changed on `files`: paths, or `{ filename, previous_filename }` for a rename. They go
// through the files API's entry shape and the action's own jq filter, as the action lists them.
function pathsChanged(files, include, exclude = '^$') {
  const page = files.map((file) =>
    typeof file === 'string'
      ? { filename: file, status: 'modified' }
      : { status: 'renamed', ...file }
  )
  const listed = spawnSync('jq', ['-c', listFilter], {
    input: JSON.stringify(page),
    encoding: 'utf8'
  })
  assert.equal(listed.status, 0, listed.stderr)
  const result = spawnSync('bash', [join(pathsAction, 'changed.sh')], {
    input: listed.stdout,
    env: { PATH: process.env.PATH, INCLUDE: include, EXCLUDE: exclude },
    encoding: 'utf8'
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

const scratch = mkdtempSync(join(tmpdir(), 'ci-tier-'))
after(() => rmSync(scratch, { recursive: true, force: true }))
let patchFiles = 0

function writeTree(root, tree) {
  for (const [file, text] of Object.entries(tree)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  return root
}

// The Rust sources the plan job checks out: the modules only some OSes compile.
const source = writeTree(join(scratch, 'source'), {
  'apps/desktop-tauri/src-tauri/src/power/mod.rs': [
    '#[cfg(windows)]',
    'mod win;',
    '#[cfg(target_os = "macos")]',
    'mod mac;',
    '#[cfg(target_os = "linux")]',
    'mod linux;',
    'mod common;'
  ].join('\n'),
  'apps/desktop-tauri/src-tauri/src/updater.rs': [
    '/// The WebView2 runtime check.',
    '#[cfg(windows)]',
    '#[allow(dead_code)]',
    'pub(crate) mod webview2;'
  ].join('\n'),
  'crates/memry-core/src/lib.rs': [
    '#[cfg(any(',
    '    target_os = "macos",',
    '    windows',
    '))]',
    'mod desktop_only;'
  ].join('\n'),
  'crates/memry-desktop/tests/integration.rs': [
    '#[cfg(windows)]',
    '#[path = "trash/mod.rs"]',
    'mod trash;'
  ].join('\n'),
  'apps/desktop-tauri/src-tauri/src/shell/permissions.rs': [
    'pub fn install() {}',
    '#[cfg(windows)]',
    'mod windows_impl {',
    '    pub fn install() {}',
    '}'
  ].join('\n'),
  'crates/memry-desktop/tests/live.rs': [
    '#[cfg(target_os = "macos")]',
    'mod macos {',
    '    #[test]',
    '    fn reads() {}',
    '}'
  ].join('\n'),
  'crates/memry-desktop/src/plain.rs': ['#[cfg(test)]', 'mod tests {', '}'].join('\n'),
  'crates/memry-core/src/forms.rs': [
    '#[cfg(windows)] mod one_line;',
    '#[cfg(target_os = "macos")]',
    'mod after_one_line;',
    '#[cfg(windows)]',
    '#[cfg(feature = "x")]',
    'mod with_feature;',
    '#[cfg(target_os = "macos")] // note',
    'mod commented;',
    'mod plain;'
  ].join('\n')
})

function osModules(root) {
  const result = spawnSync('bash', [join(tierDir, 'os-modules.sh'), root], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
    .trim()
    .split('\n')
    .map((line) => line.split('\t'))
}

// `patches` maps a file to its unified-diff hunks (a string), or to `{ patch, previous_filename,
// changes }`, as the pull request files API returns them; a file absent from `patches` gets no patch
// (the API omits it for a large diff). Without `patches` the PATCHES file does not exist, as when the
// API call failed.
function tier({
  event = 'pull_request',
  ref = '',
  base = 'feat/tauri-v2',
  labels = '',
  files,
  patches,
  listed = true,
  sourceRoot = source,
  scheduleTested = false,
  postMerge = true,
  cacheMissing = false,
  fullDue = false
}) {
  let patchPath = join(scratch, 'missing.jsonl')
  if (patches) {
    patchPath = join(scratch, `patches-${patchFiles++}.jsonl`)
    const lines = files.map((filename) => {
      const entry = patches[filename]
      const fields = typeof entry === 'object' && entry !== null ? entry : { patch: entry ?? null }
      return JSON.stringify({ filename, previous_filename: null, changes: 1, ...fields })
    })
    writeFileSync(patchPath, lines.join('\n') + '\n')
  }
  const result = spawnSync('bash', [tierScript], {
    input: files.join('\n'),
    env: {
      PATH: process.env.PATH,
      EVENT: event,
      REF: ref,
      BASE_REF: base,
      LABELS: labels,
      LISTED: String(listed),
      PATCHES: patchPath,
      SOURCE_ROOT: sourceRoot,
      SCHEDULE_TESTED: String(scheduleTested),
      POST_MERGE: String(postMerge),
      CACHE_MISSING: String(cacheMissing),
      FULL_DUE: String(fullDue)
    },
    encoding: 'utf8'
  })
  assert.equal(result.status, 0, result.stderr)
  // stdout is $GITHUB_OUTPUT: anything but `key=value` lines fails the step.
  for (const line of result.stdout.trim().split('\n')) assert.match(line, /^[a-z0-9_]+=[a-z]+$/)
  const out = Object.fromEntries(
    result.stdout
      .trim()
      .split('\n')
      .map((line) => line.split('='))
      .map(([key, value]) => [key, value === 'true' ? true : value === 'false' ? false : value])
  )
  // Not tier outputs: rust-legs.jq reads the event, the base and the ref from the workflow
  // (`--arg event`, `--arg base`, github.base_ref, empty outside pull requests, `--arg ref`).
  Object.defineProperty(out, 'event', { value: event })
  Object.defineProperty(out, 'base', { value: event === 'pull_request' ? base : '' })
  Object.defineProperty(out, 'ref', { value: ref })
  return out
}

// The OS legs a fast-tier PR adds, beyond Linux.
function osLegs(out) {
  return {
    rust_windows: out.rust_windows,
    rust_macos: out.rust_macos,
    tauri_windows: out.tauri_windows,
    tauri_macos: out.tauri_macos
  }
}

function legs(rust_windows, rust_macos, tauri_windows, tauri_macos) {
  return { rust_windows, rust_macos, tauri_windows, tauri_macos }
}
const noOsLegs = legs('none', 'none', 'none', 'none')
const allOsLegs = legs('tests', 'tests', 'tests', 'tests')

function hunk(...lines) {
  return ['@@ -10,6 +10,7 @@ fn context() {', '     let a = 1;', ...lines, '     a', ' }'].join(
    '\n'
  )
}

// The OS legs of one file with one hunk.
function legsOf(file, ...lines) {
  return osLegs(tier({ files: [file], patches: { [file]: hunk(...lines) } }))
}

describe('ci tier for a PR into feat/tauri-v2', () => {
  it('skips the app builds for a docs-only change', () => {
    assert.deepEqual(tier({ files: ['apps/docs/src/contribute/testing.md'], patches: {} }), {
      full: false,
      tauri: false,
      swift: false,
      electron: false,
      intel: false,
      macos: true,
      ...noOsLegs,
      rust_linux_arm64: false,
      rust_models: false,
      e2e_only: false,
      post_merge: false,
      e2e_models: false,
      rust_budget: false,
      warm: false
    })
  })

  it('marks e2e_only only when every changed file lives under an e2e suite', () => {
    assert.equal(
      tier({ files: ['apps/desktop-tauri/e2e/specs/tasks/tasks.e2e.ts'], patches: {} }).e2e_only,
      true
    )
    assert.equal(
      tier({
        files: ['apps/desktop-tauri/e2e/PARITY.md', 'apps/desktop/tests/e2e/tasks.e2e.ts'],
        patches: {}
      }).e2e_only,
      true
    )
    assert.equal(
      tier({
        files: ['apps/desktop/tests/e2e/tasks.e2e.ts', 'apps/desktop/src/main/index.ts'],
        patches: {}
      }).e2e_only,
      false
    )
    assert.equal(
      tier({
        files: [
          'apps/desktop-tauri/e2e/specs/tasks/tasks.e2e.ts',
          'apps/desktop-tauri/src/renderer/src/App.tsx'
        ],
        patches: {}
      }).e2e_only,
      false
    )
    assert.equal(
      tier({
        labels: 'full-ci',
        files: ['apps/desktop-tauri/e2e/specs/tasks/tasks.e2e.ts'],
        patches: {}
      }).e2e_only,
      false
    )
    assert.equal(
      tier({
        event: 'push',
        ref: 'refs/heads/feat/tauri-v2',
        base: '',
        files: ['apps/desktop-tauri/e2e/specs/tasks/tasks.e2e.ts']
      }).e2e_only,
      false
    )
  })

  it('builds the Tauri app when its code, a bundled package or the lockfile changes', () => {
    for (const file of [
      'apps/desktop-tauri/src/renderer/src/App.tsx',
      'crates/memry-desktop-kernel/src/vault/mod.rs',
      'crates/memry-web/src/uri.rs',
      'packages/sync-core/src/index.ts',
      'pnpm-lock.yaml',
      '.github/workflows/rust-ci.yml'
    ]) {
      assert.equal(tier({ files: [file] }).tauri, true, file)
    }
  })

  it('leaves the Tauri build to the article-extraction gates for an extractor-only change', () => {
    assert.equal(tier({ files: ['crates/memry-web/src/web/extract/score.rs'] }).tauri, false)
  })

  it('checks the Swift bindings when memry-core or the iOS app changes', () => {
    for (const file of ['crates/memry-core/src/api/notes.rs', 'apps/ios/Memry/App.swift']) {
      assert.equal(tier({ files: [file] }).swift, true, file)
    }
    assert.equal(tier({ files: ['crates/memry-desktop/src/lib.rs'] }).swift, false)
  })

  it('runs the Electron jobs for shared packages and root configs, not for Tauri-only code', () => {
    assert.equal(tier({ files: ['packages/shared/src/index.ts'] }).electron, true)
    assert.equal(tier({ files: ['oxlint.config.mts'] }).electron, true)
    assert.equal(tier({ files: ['apps/desktop-tauri/src/main.tsx'] }).electron, false)
  })

  it('runs everything with the full-ci label', () => {
    const out = tier({ labels: 'test,full-ci', files: ['apps/docs/x.md'] })
    assert.equal(out.full, true)
    assert.equal(out.tauri, true)
    assert.equal(out.swift, true)
  })

  it('runs everything when the file list could not be read', () => {
    const out = tier({ listed: false, files: [] })
    assert.equal(out.full, true)
    assert.equal(out.tauri, true)
    assert.equal(out.swift, true)
    assert.equal(out.electron, true)
    assert.deepEqual(osLegs(out), allOsLegs)
  })

  it('sees an app change in a PR with thousands of files', () => {
    const out = tier({ files: largeDiff('apps/desktop-tauri/src/main.tsx') })
    assert.equal(out.tauri, true)
    assert.equal(out.electron, false)
    assert.equal(tier({ files: largeDiff('crates/memry-core/src/lib.rs') }).swift, true)
    assert.equal(tier({ files: largeDiff('packages/shared/src/index.ts') }).electron, true)
  })
})

// rust-ci.yml's ml-worker-linux-arm64 job (#4775).
describe('ci tier Linux arm64 worker leg', () => {
  const arm64Files = [
    'crates/memry-ml-worker/src/main.rs',
    'crates/memry-ml-worker/build.rs',
    'crates/memry-ml/src/runtime.rs',
    'crates/memry-media/src/lib.rs',
    'crates/Cargo.toml',
    'crates/Cargo.lock',
    'rust-toolchain.toml',
    'crates/.cargo/config.toml',
    'scripts/fetch-pdfium.mjs',
    'scripts/fetch-tesseract-sources.mjs',
    'packages/contracts/test-vectors/embeddings-text.json',
    'packages/contracts/test-vectors/pixel-tensors.json',
    'packages/contracts/test-vectors/audio-features.json',
    'apps/desktop-tauri/src-tauri/resources/tessdata/eng.traineddata.gz',
    '.github/actions/ci-tier/tier.sh',
    '.github/actions/ort-static/action.yml',
    '.github/actions/tesseract-sources/action.yml',
    '.github/workflows/rust-ci.yml'
  ]

  it('runs on a PR that touches the worker, the crates it links or their native inputs', () => {
    for (const file of arm64Files) {
      assert.equal(tier({ files: [file], patches: {} }).rust_linux_arm64, true, file)
    }
  })

  it('skips a PR that cannot change the worker', () => {
    for (const file of [
      'crates/memry-core/src/lib.rs',
      'crates/memry-desktop/src/services/file_text/worker.rs',
      'crates/memry-mlx/src/lib.rs',
      'apps/desktop-tauri/src-tauri/src/ml_worker.rs',
      'apps/desktop-tauri/src-tauri/resources/icons/icon.png',
      'packages/contracts/test-vectors/crdt-update.json',
      '.github/workflows/desktop-tauri-ci.yml',
      'apps/docs/x.md'
    ]) {
      assert.equal(tier({ files: [file], patches: {} }).rust_linux_arm64, false, file)
    }
  })

  it('runs on every full run, the schedule included', () => {
    const docs = ['apps/docs/x.md']
    assert.equal(tier({ labels: 'full-ci', files: docs }).rust_linux_arm64, true)
    assert.equal(tier({ listed: false, files: [] }).rust_linux_arm64, true)
    assert.equal(
      tier({
        event: 'schedule',
        ref: 'refs/heads/feat/tauri-v2',
        base: '',
        files: [],
        listed: false
      }).rust_linux_arm64,
      true
    )
  })

  it('starts Rust CI for every file that adds the leg', () => {
    const include = new RegExp(
      readFileSync(join(repo, '.github/workflows/rust-ci.yml'), 'utf8').match(
        /include: '([^']+)'/
      )[1]
    )
    for (const file of arm64Files) assert.match(file, include, file)
  })
})

// The e2e model leg builds the app and the ML worker and seeds ~700 MB of models: it runs only where a
// diff can change what its specs read, and every 6 hours on feat/tauri-v2.
describe('ci tier e2e model leg', () => {
  const touching = [
    'crates/memry-ml/src/lib.rs',
    'crates/memry-ml-worker/src/main.rs',
    'crates/memry-media/src/lib.rs',
    'crates/memry-core/src/semantic/mod.rs',
    'crates/memry-desktop/src/embedding/worker.rs',
    'crates/memry-desktop/src/search/mod.rs',
    'crates/memry-desktop/src/services/voice/model.rs',
    'crates/memry-desktop/src/services/inbox_jobs/transcription.rs',
    'crates/memry-desktop/src/services/inbox_items/voice.rs',
    'crates/Cargo.lock',
    'apps/desktop-tauri/src-tauri/src/ml_worker.rs',
    'apps/desktop-tauri/src-tauri/src/commands/search.rs',
    'apps/desktop-tauri/src-tauri/src/commands/voice.rs',
    'apps/desktop-tauri/src-tauri/src/commands/voice/memo.rs',
    'apps/desktop-tauri/src-tauri/src/commands/inbox_capture_voice.rs',
    'apps/desktop-tauri/src/renderer/src/components/search/search-palette.tsx',
    'apps/desktop-tauri/src/renderer/src/hooks/use-voice-capture.ts',
    'apps/desktop-tauri/e2e/specs/notes/semantic-search.e2e.ts',
    'apps/desktop-tauri/e2e/specs/voice-capture.e2e.ts',
    'apps/desktop-tauri/e2e/harness/embedding-model.ts',
    'apps/desktop-tauri/e2e/harness/pw-compat/page.ts',
    'apps/desktop-tauri/e2e/harness/app-process.ts',
    'apps/desktop-tauri/e2e/harness/app-ready.ts',
    'apps/desktop-tauri/e2e/wdio.shared.ts',
    'apps/desktop-tauri/e2e/fixtures/record.html',
    'apps/desktop-tauri/e2e/fixtures/record.tsx',
    'apps/desktop-tauri/vite.config.ts',
    'apps/desktop-tauri/e2e/models.lock',
    '.github/actions/ort-static/action.yml',
    '.github/actions/apt-install/action.yml',
    '.github/actions/free-disk/action.yml',
    '.github/actions/libsodium-dist/action.yml',
    '.github/actions/sccache/action.yml',
    '.github/actions/setup-pnpm/action.yml',
    '.github/actions/tesseract-sources/action.yml',
    '.github/workflows/desktop-tauri-ci.yml'
  ]
  const unrelated = [
    'apps/desktop-tauri/src/renderer/src/components/tasks/task-row.tsx',
    'apps/desktop-tauri/e2e/specs/tasks/tasks.e2e.ts',
    'apps/desktop-tauri/e2e/harness/tasks.ts',
    'crates/memry-desktop-kernel/src/tasks/mod.rs',
    'apps/docs/src/contribute/testing.md'
  ]

  // The schedule runs the leg on the branch HEAD (#7681), so a fast-tier PR adds it only for a diff
  // it can change.
  it('runs on an e2e-only fast-tier PR only for a diff that can change search, embeddings or voice', () => {
    for (const file of touching.filter((f) => f.startsWith('apps/desktop-tauri/e2e/'))) {
      assert.equal(tier({ files: [file], patches: {} }).e2e_models, true, file)
    }
    for (const file of unrelated) {
      assert.equal(tier({ files: [file], patches: {} }).e2e_models, false, file)
    }
  })

  // A fast-tier PR runs no e2e leg unless its diff is e2e-only (#3517): the schedule runs the rest.
  it('runs on a fast-tier PR only for an e2e-only diff that can change what its specs read', () => {
    for (const file of touching) {
      const e2eOnly = file.startsWith('apps/desktop-tauri/e2e/')
      assert.equal(tier({ files: [file], patches: {} }).e2e_models, e2eOnly, file)
    }
    const spec = 'apps/desktop-tauri/e2e/specs/notes/semantic-search.e2e.ts'
    const code = 'crates/memry-desktop/src/search/mod.rs'
    assert.equal(tier({ files: [spec, code], patches: {} }).e2e_models, false)
    assert.equal(tier({ files: [code], patches: {}, labels: 'full-ci' }).e2e_models, true)
  })

  it('runs with full-ci, for an unreadable list and on the schedule, never on a covered run', () => {
    const file = unrelated[0]
    assert.equal(tier({ files: [file], patches: {}, labels: 'full-ci' }).e2e_models, true)
    assert.equal(tier({ files: [], listed: false }).e2e_models, true)
    const schedule = { event: 'schedule', ref: 'refs/heads/feat/tauri-v2', base: '', files: [] }
    assert.equal(tier({ ...schedule, listed: false }).e2e_models, true)
    assert.equal(tier({ ...schedule, listed: false, scheduleTested: true }).e2e_models, false)
    const push = { event: 'push', ref: 'refs/heads/feat/tauri-v2', base: '', files: [file] }
    assert.equal(tier(push).e2e_models, false)
  })

  it('starts Desktop Tauri CI for every file that adds the leg', () => {
    const tauri = readFileSync(join(repo, '.github/workflows/desktop-tauri-ci.yml'), 'utf8')
    const include = tauri.match(/include: '([^']+)'/)[1]
    for (const file of touching) assert.equal(pathsChanged([file], include), 'true', file)
  })
})

describe('ci tier for a PR stacked on another PR', () => {
  it('tiers a PR into a stacked branch like a PR into feat/tauri-v2', () => {
    const files = ['crates/memry-desktop-kernel/src/vault/mod.rs']
    const patches = { [files[0]]: hunk('+    let b = 2;') }
    const stacked = tier({ base: 'feat/3542-b-images', files, patches })
    assert.deepEqual(stacked, tier({ files, patches }))
    assert.equal(stacked.full, false)
    assert.equal(stacked.intel, false)
  })

  it('keeps a PR into main untiered', () => {
    const out = tier({ base: 'main', files: ['apps/docs/x.md'], patches: {} })
    assert.equal(out.full, true)
    assert.equal(out.intel, true)
    assert.deepEqual(osLegs(out), allOsLegs)
  })
})

describe('ci tier OS legs for a fast-tier PR', () => {
  const core = 'crates/memry-core/src/paths.rs'
  const shell = 'crates/memry-desktop-kernel/src/shell/paths.rs'

  it('runs a plain Rust change on Linux only', () => {
    assert.deepEqual(legsOf(shell, '-    let b = 1;', '+    let b = 2;'), noOsLegs)
  })

  it('runs a renderer-only change on Linux only', () => {
    const file = 'apps/desktop-tauri/src/renderer/src/App.tsx'
    const out = tier({ files: [file], patches: { [file]: hunk('+  const windows = 2') } })
    assert.equal(out.tauri, true)
    assert.deepEqual(osLegs(out), noOsLegs)
  })

  it('adds the Windows and macOS checks for an OS cfg line, and the Tauri debug builds in Tauri code', () => {
    const line = ['+#[cfg(windows)]', '+use std::path::Prefix;']
    assert.deepEqual(legsOf(core, ...line), legs('checks', 'checks', 'none', 'none'))
    assert.deepEqual(legsOf(shell, ...line), legs('checks', 'checks', 'checks', 'checks'))
  })

  it('counts every OS cfg form on both OSes, a Linux-only one and a removed one included', () => {
    const both = legs('checks', 'checks', 'none', 'none')
    for (const line of [
      '-#[cfg(target_os = "windows")]',
      '+#[cfg(target_os = "linux")]',
      '+#[cfg(target_os = "macos")]',
      '+#[cfg(unix)]',
      '+#[cfg(not(target_os = "linux"))]',
      '+#[cfg_attr(target_env = "msvc", allow(dead_code))]',
      '+#[cfg(target_family = "unix")]',
      '+    if cfg!(windows) {'
    ]) {
      assert.deepEqual(legsOf(core, line), both, line)
    }
    assert.deepEqual(legsOf(core, '+#[cfg(not(test))]'), noOsLegs)
    assert.deepEqual(legsOf(core, '+#[cfg(feature = "markdown")]'), noOsLegs)
  })

  it('counts an OS cfg in the hunk context and a multi-line cfg', () => {
    const both = legs('checks', 'checks', 'none', 'none')
    assert.deepEqual(
      legsOf(core, ' #[cfg(windows)]', ' fn drive() {', '-    old();', '+    new();'),
      both
    )
    assert.deepEqual(
      legsOf(
        core,
        '+#[cfg(any(',
        '+    target_os = "windows",',
        '+    target_os = "macos"',
        '+))]'
      ),
      both
    )
    assert.deepEqual(
      legsOf(core, ' #[cfg(any(', '     windows,', '-    unix', '+    target_family = "wasm"'),
      both
    )
  })

  it('counts an OS API on a changed line, not in the context', () => {
    const both = legs('checks', 'checks', 'none', 'none')
    assert.deepEqual(legsOf(core, '+use std::os::windows::fs::MetadataExt;'), both)
    assert.deepEqual(legsOf(core, '+    windows_sys::Win32::Foundation::CloseHandle(h);'), both)
    assert.deepEqual(legsOf(core, '+    let app = objc2_app_kit::NSApp();'), both)
    assert.deepEqual(
      legsOf(core, ' use std::os::unix::fs::PermissionsExt;', '+    let b = 2;'),
      noOsLegs
    )
  })

  it('adds the whole OS leg for OS-specific tests', () => {
    const tests = legs('tests', 'tests', 'none', 'none')
    assert.deepEqual(
      legsOf(core, '+    #[cfg(windows)]', '+    #[test]', '+    fn drive_letter() {}'),
      tests
    )
    assert.deepEqual(
      legsOf(core, '+    #[cfg(unix)]', '+    #[tokio::test]', '+    async fn mode() {}'),
      tests
    )
    assert.deepEqual(legsOf('crates/memry-core/src/paths_test.rs', '+#[cfg(windows)]'), tests)
    assert.deepEqual(
      legsOf('crates/memry-desktop/tests/windows_paths.rs', '+    let b = 2;'),
      legs('tests', 'none', 'tests', 'none')
    )
  })

  it('adds the OS a path names', () => {
    const win = legs('checks', 'none', 'checks', 'none')
    const mac = legs('none', 'checks', 'none', 'checks')
    for (const file of [
      'apps/desktop-tauri/src-tauri/src/windows/chrome.rs',
      'apps/desktop-tauri/src-tauri/src/tray/win.rs',
      'apps/desktop-tauri/src-tauri/src/x/win32_menu.rs',
      'crates/memry-desktop/src/x/msvc.rs'
    ]) {
      assert.deepEqual(legsOf(file, '+ let b = 2;'), win, file)
    }
    for (const file of [
      'apps/desktop-tauri/src-tauri/src/tray/mac.rs',
      'apps/desktop-tauri/src-tauri/src/x/macos/menu.rs',
      'apps/desktop-tauri/src-tauri/src/x/darwin.rs',
      'apps/desktop-tauri/src-tauri/src/x/apple_events.rs',
      'apps/desktop-tauri/src-tauri/Info.plist'
    ]) {
      assert.deepEqual(legsOf(file, '+ x'), mac, file)
    }
  })

  it('adds the OS of a module only that OS compiles', () => {
    const body = ['-    old();', '+    new();']
    const src = 'apps/desktop-tauri/src-tauri/src'
    const win = legs('checks', 'none', 'checks', 'none')
    assert.deepEqual(legsOf(`${src}/power/win.rs`, ...body), win)
    assert.deepEqual(legsOf(`${src}/updater/webview2.rs`, ...body), win)
    assert.deepEqual(legsOf(`${src}/updater/webview2/registry.rs`, ...body), win)
    assert.deepEqual(
      legsOf(`${src}/power/mac.rs`, ...body),
      legs('none', 'checks', 'none', 'checks')
    )
    assert.deepEqual(legsOf(`${src}/power/linux.rs`, ...body), noOsLegs)
    assert.deepEqual(legsOf(`${src}/power/common.rs`, ...body), noOsLegs)
    assert.deepEqual(
      legsOf('crates/memry-core/src/desktop_only.rs', ...body),
      legs('checks', 'checks', 'none', 'none')
    )
    assert.deepEqual(
      legsOf('crates/memry-desktop/tests/trash/mod.rs', ...body),
      legs('tests', 'none', 'tests', 'none')
    )
  })

  it('adds the OS of an inline module for any change to the file that holds it', () => {
    const body = ['-    old();', '+    new();']
    assert.deepEqual(
      legsOf('apps/desktop-tauri/src-tauri/src/shell/permissions.rs', ...body),
      legs('checks', 'none', 'checks', 'none')
    )
    assert.deepEqual(
      legsOf('crates/memry-desktop/tests/live.rs', ...body),
      legs('none', 'tests', 'none', 'tests')
    )
    assert.deepEqual(legsOf('crates/memry-desktop/src/plain.rs', ...body), noOsLegs)
  })

  it('reads a one-line cfg, a cfg followed by another attribute and a trailing comment', () => {
    const forms = osModules(source)
      .filter(([, , at]) => at.startsWith('crates/memry-core/src/forms.rs:'))
      .map(([prefix, os]) => `${prefix} ${os}`)
    const dir = 'crates/memry-core/src/forms'
    assert.deepEqual(forms, [
      `${dir}/one_line win`,
      `${dir}/after_one_line mac`,
      `${dir}/with_feature win`,
      `${dir}/commented mac`
    ])
  })

  it('judges a rename by its old name too, and a pure rename of plain code adds nothing', () => {
    const src = 'apps/desktop-tauri/src-tauri/src'
    const moved = `${src}/power/common.rs`
    const fromWin = tier({
      files: [moved],
      patches: { [moved]: { previous_filename: `${src}/power/win.rs`, changes: 0 } }
    })
    assert.deepEqual(osLegs(fromWin), legs('checks', 'none', 'checks', 'none'))
    const plain = tier({
      files: [shell],
      patches: { [shell]: { previous_filename: core, changes: 0 } }
    })
    assert.deepEqual(osLegs(plain), noOsLegs)
  })

  it('adds every OS for build scripts, cargo config, the toolchain and the CI definitions a workflow uses', () => {
    for (const file of [
      'apps/desktop-tauri/src-tauri/build.rs',
      'crates/.cargo/config.toml',
      'rust-toolchain.toml',
      '.github/actions/ci-tier/tier.sh',
      '.github/actions/libsodium-dist/action.yml',
      '.github/actions/setup-pnpm/action.yml'
    ]) {
      assert.deepEqual(legsOf(file, '+x'), allOsLegs, file)
    }
    assert.deepEqual(
      legsOf('crates/memry-ml-worker/build.rs', '+x'),
      legs('tests', 'tests', 'none', 'none')
    )
    assert.deepEqual(
      legsOf('.github/actions/ort-static/action.yml', '+x'),
      legs('tests', 'tests', 'none', 'none')
    )
    assert.deepEqual(
      legsOf('.github/workflows/rust-ci.yml', '+x'),
      legs('tests', 'tests', 'none', 'none')
    )
    assert.deepEqual(
      legsOf('.github/workflows/desktop-tauri-ci.yml', '+x'),
      legs('none', 'none', 'tests', 'tests')
    )
    // Linux-only actions and the Electron workflow add no OS.
    assert.deepEqual(legsOf('.github/actions/apt-install/action.yml', '+x'), noOsLegs)
    assert.deepEqual(legsOf('.github/workflows/desktop-ci.yml', '+x'), noOsLegs)
  })

  it('adds the OS checks for a Cargo manifest or lock change', () => {
    assert.deepEqual(
      legsOf('crates/Cargo.lock', '+x'),
      legs('checks', 'checks', 'checks', 'checks')
    )
    assert.deepEqual(
      legsOf('crates/memry-core/Cargo.toml', '+x'),
      legs('checks', 'checks', 'none', 'none')
    )
  })

  it('fails the OS legs open without a patch for a changed Rust file, the patch list or the sources', () => {
    const noPatch = tier({ files: [shell], patches: {} })
    assert.equal(noPatch.full, false)
    assert.deepEqual(osLegs(noPatch), allOsLegs)
    assert.deepEqual(osLegs(tier({ files: [shell] })), allOsLegs)
    const patches = { [shell]: hunk('+    let b = 2;') }
    assert.deepEqual(osLegs(tier({ files: [shell], patches, sourceRoot: '' })), allOsLegs)
    assert.deepEqual(
      osLegs(tier({ files: [shell], patches, sourceRoot: join(scratch, 'empty') })),
      allOsLegs
    )
  })

  it('runs every leg with the full-ci label', () => {
    const file = 'apps/docs/x.md'
    assert.deepEqual(osLegs(tier({ labels: 'full-ci', files: [file], patches: {} })), allOsLegs)
  })

  it('sees a cfg line in a PR with thousands of files', () => {
    const files = largeDiff(core)
    const out = tier({ files, patches: { [core]: hunk('+#[cfg(windows)]') } })
    assert.equal(out.full, false)
    assert.equal(out.rust_windows, 'checks')
  })

  it('runs everything for a list of 3000 files, where the API stops', () => {
    const out = tier({ files: largeDiff('apps/docs/x.md', 3000), patches: {} })
    assert.equal(out.full, true)
    assert.deepEqual(osLegs(out), allOsLegs)
  })
})

describe('ci tier on the repo itself', () => {
  const gated = osModules(repo)

  it('finds the Windows-only and macOS-only modules', () => {
    const found = Object.fromEntries(gated)
    const src = 'apps/desktop-tauri/src-tauri/src'
    for (const name of [
      'power/win',
      'autostart/win',
      'spell/win',
      'updater/webview2',
      'updater/nsis_host'
    ]) {
      assert.equal(found[`${src}/${name}`], 'win', name)
    }
    for (const name of ['power/mac', 'autostart/mac', 'notifications/mac', 'shutdown/mac_quit']) {
      assert.equal(found[`${src}/${name}`], 'mac', name)
    }
    // tier.sh reads only the prefix and the OS; the `<file>:<line>` field names the declaration. It
    // is checked against the file itself, so an unrelated edit that moves the module passes.
    for (const [file, mod, os] of [
      [`${src}/shell/permissions.rs`, 'windows_impl', 'win'],
      ['crates/memry-desktop/tests/move_dir.rs', 'windows_holds', 'win'],
      ['crates/memry-desktop/tests/electron_secrets_live.rs', 'macos', 'mac'],
      ['crates/memry-desktop/tests/electron_secrets_live.rs', 'windows_live', 'win']
    ]) {
      const lines = readFileSync(join(repo, file), 'utf8').split('\n')
      const decls = gated
        .filter(([prefix, gatedOs]) => prefix === file && gatedOs === os)
        .map(([, , at]) => Number(at.slice(file.length + 1)))
        .filter((n) => new RegExp(`^\\s*mod\\s+${mod}\\b`).test(lines[n - 1] ?? ''))
      assert.equal(decls.length, 1, `${file} mod ${mod} ${os}`)
      assert.match(lines[decls[0] - 2], /#\[cfg\(/, `${file}:${decls[0] - 1} holds the cfg`)
    }
  })

  // An independent read of the same sources: every `mod x;` or `mod x {` whose attributes, back to
  // the previous item, carry an OS cfg (one only Linux satisfies excepted, as the scanner does).
  it('lists every OS-gated module declaration a plain grep finds', () => {
    const expected = []
    const walk = (dir) => {
      for (const entry of readdirSync(join(repo, dir), { withFileTypes: true })) {
        const path = `${dir}/${entry.name}`
        if (entry.isDirectory() && entry.name !== 'target') walk(path)
        else if (entry.name.endsWith('.rs')) {
          const lines = readFileSync(join(repo, path), 'utf8')
            .split('\n')
            .map((l) => l.replace(/\/\/.*$/, ''))
          lines.forEach((line, i) => {
            const decl = /^\s*((?:#\[[^\]]*\]\s*)*)(pub(\([^)]*\))?\s+)?mod\s+\w+\s*(;|\{|$)/.exec(
              line
            )
            if (!decl) return
            let attrs = decl[1] ?? ''
            for (let j = i - 1; j >= 0 && !/[;{}]\s*$/.test(lines[j]); j--) attrs = lines[j] + attrs
            const cfgs = attrs.match(/#\[cfg\s*\([^\]]*\]/g)?.join(' ') ?? ''
            const os =
              /\b(windows|unix|macos|ios|apple|darwin|msvc)\b/.test(cfgs) ||
              (/target_(os|family|env)/.test(cfgs) && /not\s*\(/.test(cfgs))
            if (os) expected.push(`${path}:${i + 1}`)
          })
        }
      }
    }
    walk('crates')
    walk('apps/desktop-tauri/src-tauri')
    assert.deepEqual(new Set(gated.map(([, , at]) => at)), new Set(expected))
  })

  it('adds its OS for an edit inside every cfg-gated module of the repo', () => {
    for (const [prefix, os] of gated) {
      const file = prefix.endsWith('.rs')
        ? prefix
        : [`${prefix}.rs`, `${prefix}/mod.rs`].find((f) => existsSync(join(repo, f)))
      if (!file) continue
      const patches = { [file]: hunk('-    old();', '+    new();') }
      const out = tier({ files: [file], patches, sourceRoot: repo })
      if (os !== 'mac') assert.notEqual(out.rust_windows, 'none', file)
      if (os !== 'win') assert.notEqual(out.rust_macos, 'none', file)
    }
  })
})

// The matrices the workflows build from the tier outputs (rust-legs.jq, tauri-builds.jq).
function rustLegEntries(out, warm = false) {
  const result = spawnSync(
    'jq',
    [
      '-cn',
      '--arg',
      'full',
      String(out.full),
      '--arg',
      'macos',
      String(out.macos),
      '--arg',
      'intel',
      String(out.intel),
      '--arg',
      'post_merge',
      String(out.post_merge),
      '--arg',
      'win',
      out.rust_windows,
      '--arg',
      'mac',
      out.rust_macos,
      '--arg',
      'models',
      String(out.rust_models),
      '--arg',
      'event',
      out.event,
      '--arg',
      'base',
      out.base,
      '--arg',
      'ref',
      out.ref ?? '',
      '--arg',
      'budget',
      String(out.rust_budget),
      ...(warm ? ['--arg', 'warm', 'true'] : []),
      '-f',
      join(tierDir, 'rust-legs.jq')
    ],
    { encoding: 'utf8' }
  )
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

const legName = (l) =>
  `${l.os} ${l.part}${l.group ? ` ${l.group}` : ''}${l.partition ? ` ${l.partition}` : ''}`
const rustLegs = (out, warm = false) => rustLegEntries(out, warm).map(legName)
// The jobs that run the ML model steps (`models: true`).
const modelLegs = (out) =>
  rustLegEntries(out)
    .filter((l) => l.models)
    .map(legName)

function tauriMatrix(out) {
  const result = spawnSync(
    'jq',
    [
      '-cn',
      '--arg',
      'full',
      String(out.full),
      '--arg',
      'macos',
      String(out.macos),
      '--arg',
      'intel',
      String(out.intel),
      '--arg',
      'post_merge',
      String(out.post_merge),
      '--arg',
      'e2e_only',
      String(out.e2e_only),
      '--arg',
      'win',
      out.tauri_windows,
      '--arg',
      'mac',
      out.tauri_macos,
      '--arg',
      'event',
      out.event,
      '-f',
      join(tierDir, 'tauri-builds.jq')
    ],
    { encoding: 'utf8' }
  )
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}

const tauriBuilds = (out) =>
  JSON.parse(tauriMatrix(out)).include.map(
    (b) =>
      `${b.platform} ${b.variant}${b.multi ? ` multi ${b.multi}` : b.shard ? ` ${b.shard}` : ''}`
  )

// Desktop Tauri CI's build, e2e_build and e2e matrices (tauri-split.jq).
function tauriSplit(matrix) {
  const result = spawnSync('jq', ['-c', '-f', join(tierDir, 'tauri-split.jq')], {
    input: matrix,
    encoding: 'utf8'
  })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

const linuxRust = [
  'ubuntu-22.04 lint',
  'ubuntu-22.04 seams',
  // The sync harness, out of seams (#7745).
  'ubuntu-22.04 harness',
  'ubuntu-22.04 budget',
  // One job per package group, building and testing it (#7683): core, desktop in eight slices, app.
  'ubuntu-22.04 tests core 1/1',
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `ubuntu-22.04 tests desktop ${n}/8`),
  'ubuntu-22.04 tests app 1/1'
]
// A fast-tier PR whose diff does not touch what the calendar range budget times (tier.sh rust_budget).
const fastLinuxRust = linuxRust.filter((leg) => leg !== 'ubuntu-22.04 budget')
// windows-2022 splits its suite in ten partitions, windows-11-arm in six (rust-legs.jq).
const windowsRust = [
  'windows-2022 lint',
  'windows-2022 seams',
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `windows-2022 tests ${n}/10`)
]
// Apple Silicon on a PR into any base but main: the suite in four partitions beside lint and seams.
const macRust = [
  'macos-15 lint',
  'macos-15 seams',
  'macos-15 tests 1/4',
  'macos-15 tests 2/4',
  'macos-15 tests 3/4',
  'macos-15 tests 4/4'
]
// Off the fast-tier PR path: the 6-hourly schedule, PRs into main, `full-ci` and dispatch.
const perfRust = ['ubuntu-22.04 perf']
const armRust = [
  'windows-11-arm lint',
  'windows-11-arm seams',
  'windows-11-arm tests 1/6',
  'windows-11-arm tests 2/6',
  'windows-11-arm tests 3/6',
  'windows-11-arm tests 4/6',
  'windows-11-arm tests 5/6',
  'windows-11-arm tests 6/6',
  'windows-11-arm models'
]
// Every platform runs its e2e specs in eight LPT-balanced shards, plus parallel multi legs: four,
// and one on windows-arm64.
const e2eShards = (platform, shards = 8, multis = 4) => [
  ...Array.from({ length: shards }, (_, i) => `${platform} e2e ${i + 1}`),
  ...Array.from({ length: multis }, (_, i) => `${platform} e2e multi ${i + 1}`)
]
const macE2e = e2eShards('macos-arm64')
const linuxTauri = ['linux-x64 debug', ...e2eShards('linux-x64')]
// Every Tauri leg but Intel: the full tier of feat/tauri-v2 (`full-ci`, the schedule).
const fullTauri = [
  'macos-arm64 debug',
  ...macE2e,
  'windows-x64 debug',
  ...e2eShards('windows-x64'),
  'windows-arm64 debug',
  ...e2eShards('windows-arm64', 8, 1),
  ...linuxTauri,
  'linux-arm64 debug',
  'linux-arm64 e2e'
]
// The 6-hourly run of feat/tauri-v2 (#7681): the full matrix on HEAD, `covered` once a scheduled
// run passed the SHA.
const scheduled = (scheduleTested = false) =>
  tier({
    event: 'schedule',
    ref: 'refs/heads/feat/tauri-v2',
    base: '',
    files: [],
    listed: false,
    scheduleTested
  })
// Every Rust leg of the schedule: Apple Silicon stays one `all` job off a PR.
const scheduledRust = [
  ...linuxRust,
  'ubuntu-22.04 models',
  'macos-15 all',
  ...windowsRust,
  'windows-2022 models',
  ...armRust,
  ...perfRust
]
// The cache-warm legs (rust-legs.jq warm_legs): the writers of the three Linux entries PRs restore,
// and of the windows-2022 and macos-15 checks entries and (partition 1 brings in their test-archive
// job) archive entries (#7734).
const warmed = [
  'ubuntu-22.04 seams',
  'ubuntu-22.04 budget',
  'ubuntu-22.04 tests app 1/1',
  'windows-2022 seams',
  'macos-15 seams',
  'windows-2022 tests 1/10',
  'macos-15 tests 1/4'
]

describe('ci matrices', () => {
  const shell = 'crates/memry-desktop-kernel/src/shell/paths.rs'
  const pr = (...lines) => tier({ files: [shell], patches: { [shell]: hunk(...lines) } })

  // Slice 1 covers every former lint crate once, plus media for the core build’s feature set.
  it('runs each Linux doctest crate in one group leg', () => {
    const prLegs = rustLegEntries(tier({ files: [shell], patches: {} }))
    const doc = prLegs.filter((l) => l.doc)
    assert.deepEqual(doc.map(legName), [
      'ubuntu-22.04 tests core 1/1',
      'ubuntu-22.04 tests desktop 1/8',
      'ubuntu-22.04 tests app 1/1'
    ])
    const crates = doc.flatMap((l) => l.doc.split(/\s*-p\s+/).filter(Boolean))
    assert.deepEqual(crates.toSorted(), [
      'memry-core',
      'memry-desktop',
      'memry-desktop-kernel',
      'memry-media',
      'memry-tauri',
      'memry-web'
    ])
    for (const l of doc)
      for (const crate of l.doc.split(/\s*-p\s+/).filter(Boolean))
        assert.ok(l.packages.split(/\s+/).includes(crate), `${legName(l)} ${crate}`)
  })

  // The sync harness left `seams` for a leg of its own (#7745): every run that has a seams leg on an
  // OS that ran the harness (Linux) has a harness leg, and no other OS gets one.
  it('runs the harness leg wherever the Linux seams leg runs', () => {
    const shapes = [
      tier({ files: [shell], patches: {} }),
      tier({ labels: 'full-ci', files: [shell], patches: {} }),
      tier({ base: 'main', files: [shell], patches: {} }),
      { ...tier({ files: [shell], patches: {} }), rust_windows: 'tests', rust_macos: 'tests' },
      { ...tier({ files: [shell], patches: {} }), rust_windows: 'checks', rust_macos: 'checks' },
      tier({ event: 'push', ref: 'refs/heads/main', base: '', listed: false, files: [] }),
      scheduled(),
      scheduled(true)
    ]
    for (const out of shapes)
      for (const warm of [false, true]) {
        const run = rustLegEntries(out, warm)
        const seams = run.filter((l) => l.os === 'ubuntu-22.04' && l.seams)
        const harness = run.filter((l) => l.harness)
        assert.equal(seams.length > 0, harness.length > 0, JSON.stringify(run.map(legName)))
        assert.ok(harness.every((l) => l.os === 'ubuntu-22.04' && !l.partition))
      }
  })

  it('runs the model steps in their own job on Linux/Windows on every full run, the schedule included', () => {
    const out = tier({ event: 'push', ref: 'refs/heads/main', base: '', listed: false, files: [] })
    assert.deepEqual(modelLegs(out), [
      'ubuntu-22.04 models',
      'macos-15 all',
      'macos-15-intel all',
      'windows-2022 models',
      'windows-11-arm models'
    ])
    assert.deepEqual(modelLegs(scheduled()), [
      'ubuntu-22.04 models',
      'macos-15 all',
      'windows-2022 models',
      'windows-11-arm models'
    ])
  })

  it('runs no model steps on the fast tier', () => {
    assert.deepEqual(modelLegs(pr('+#[cfg(windows)]', '+#[test]')), [])
  })

  it('builds Linux only for a fast-tier PR without OS changes', () => {
    const out = pr('+    let b = 2;')
    assert.deepEqual(rustLegs(out), fastLinuxRust)
    assert.deepEqual(tauriBuilds(out), ['linux-x64 debug'])
  })

  it('adds the Windows and Apple Silicon checks and debug builds for an OS cfg', () => {
    const out = pr('+#[cfg(windows)]')
    assert.deepEqual(rustLegs(out), [
      ...fastLinuxRust,
      'windows-2022 lint',
      'windows-2022 seams',
      'macos-15 checks'
    ])
    assert.deepEqual(tauriBuilds(out), [
      'macos-arm64 debug',
      'windows-x64 debug',
      'linux-x64 debug'
    ])
  })

  it('adds the whole Windows and Apple Silicon legs for OS-specific tests', () => {
    const out = pr('+#[cfg(windows)]', '+#[test]')
    assert.deepEqual(rustLegs(out), [...fastLinuxRust, ...windowsRust, ...macRust])
    assert.deepEqual(tauriBuilds(out), [
      'macos-arm64 debug',
      ...macE2e,
      'windows-x64 debug',
      'linux-x64 debug'
    ])
  })

  // The 6-hourly schedule runs the Linux and Windows e2e matrix on the branch HEAD (#7681); the PR
  // run once repeated it while runners queued (#3517). A PR whose diff can break macOS keeps its macOS
  // e2e (#7001). A PR that changes only e2e files still runs them: its new spec must not merge
  // untried.
  it('runs no Linux or Windows e2e leg on a fast-tier PR unless its diff is e2e-only', () => {
    const e2eLegs = (out) => {
      const split = tauriSplit(tauriMatrix(out))
      return [split.e2e_linux_any, split.e2e_windows_any, split.e2e_macos_any]
    }
    // No macOS trigger (plain code, or an OS cfg without tests): no e2e at all.
    for (const out of [pr('+    let b = 2;'), pr('+#[cfg(windows)]')]) {
      assert.deepEqual(e2eLegs(out), [false, false, false])
      assert.ok(tauriBuilds(out).every((b) => b.endsWith(' debug')))
      assert.equal(out.e2e_models, false)
    }
    // A macOS-triggering diff (tauri_macos=tests): macOS e2e only, no Linux or Windows e2e.
    const macTrigger = pr('+#[cfg(windows)]', '+#[test]')
    assert.equal(macTrigger.tauri_macos, 'tests')
    assert.equal(macTrigger.tauri_windows, 'tests')
    assert.deepEqual(e2eLegs(macTrigger), [false, false, true])
    assert.deepEqual(
      tauriBuilds(macTrigger).filter((b) => !b.endsWith(' debug')),
      macE2e
    )
    assert.equal(macTrigger.e2e_models, false)
    for (const files of [
      ['apps/desktop-tauri/e2e/specs/tasks/tasks.e2e.ts'],
      ['apps/desktop-tauri/e2e/harness/app-helpers.ts', 'apps/desktop/tests/e2e/tasks.e2e.ts']
    ]) {
      const out = tier({ files, patches: {} })
      assert.equal(out.full, false)
      assert.deepEqual(tauriBuilds(out), linuxTauri)
      assert.deepEqual(e2eLegs(out), [true, false, false])
    }
    const osTests = pr('+#[cfg(windows)]', '+#[test]')
    assert.deepEqual(tauriBuilds({ ...osTests, e2e_only: true }), [
      'macos-arm64 debug',
      ...macE2e,
      'windows-x64 debug',
      ...e2eShards('windows-x64'),
      ...linuxTauri
    ])
    // Mixed with app code, a spec waits for the schedule (macOS e2e only when the code triggers
    // macOS); `full-ci` and the schedule run every e2e leg.
    const spec = 'apps/desktop-tauri/e2e/specs/tasks/tasks.e2e.ts'
    const mixed = tier({ files: [spec, shell], patches: { [shell]: hunk('+    let b = 2;') } })
    assert.deepEqual(e2eLegs(mixed), [false, false, false])
    const mixedMac = tier({ files: [spec, shell], patches: {} })
    assert.deepEqual(e2eLegs(mixedMac), [false, false, true])
    assert.deepEqual(e2eLegs(tier({ labels: 'full-ci', files: [shell], patches: {} })), [
      true,
      true,
      true
    ])
    assert.deepEqual(e2eLegs(scheduled()), [true, true, true])
  })

  it('builds everything but Intel for a full-ci PR and the schedule', () => {
    const fullCi = tier({ labels: 'full-ci', files: [shell], patches: {} })
    // The PR splits its Apple Silicon leg; the schedule keeps it one job.
    for (const [out, mac] of [
      [fullCi, macRust],
      [scheduled(), ['macos-15 all']]
    ]) {
      assert.deepEqual(rustLegs(out), [
        ...linuxRust,
        'ubuntu-22.04 models',
        ...mac,
        ...windowsRust,
        'windows-2022 models',
        ...armRust,
        ...perfRust
      ])
      assert.deepEqual(tauriBuilds(out), fullTauri)
    }
  })

  it('runs the steps of the Apple Silicon `all` job in its split legs, the suite once', () => {
    const fullCi = tier({ labels: 'full-ci', files: [shell], patches: {} })
    const schedule = scheduled()
    const mac = (out) => rustLegEntries(out).filter((l) => l.os === 'macos-15')
    const groups = (ls) =>
      ['lint', 'seams', 'tests', 'models'].filter((g) => ls.some((l) => l[g])).join(' ')
    const fast = pr('+#[cfg(windows)]', '+#[test]')
    // The same step groups as the one job: the full tier's (the schedule) with the model steps, the
    // fast tier's without.
    assert.equal(groups(mac(schedule)), 'lint seams tests models')
    assert.equal(groups(mac(fullCi)), groups(mac(schedule)))
    assert.equal(groups(mac(fast)), 'lint seams tests')
    for (const split of [mac(fullCi), mac(fast)]) {
      const tests = split.filter((l) => l.tests)
      assert.deepEqual(
        tests.map((l) => l.partition),
        ['1/4', '2/4', '3/4', '4/4']
      )
      assert.ok(tests.every((l) => !l.lint && !l.seams && !l.models))
    }
  })

  // No schedule covers main, so a PR into main (the final feat/tauri-v2 one included) runs them.
  it('runs the windows-11-arm Rust legs and the perf budgets on a PR into main', () => {
    const out = tier({ base: 'main', files: [shell], patches: {} })
    assert.deepEqual(rustLegs(out), [
      ...linuxRust,
      'ubuntu-22.04 models',
      'macos-15 all',
      'macos-15-intel all',
      ...windowsRust,
      'windows-2022 models',
      ...armRust,
      ...perfRust
    ])
  })

  // A push to feat/tauri-v2 tests nothing (#7681); Desktop Tauri CI builds only its sccache writer.
  it('builds no Rust leg on a push to feat/tauri-v2, only the warm legs for a cache-key change', () => {
    const push = (files) =>
      tier({ event: 'push', ref: 'refs/heads/feat/tauri-v2', base: '', files })
    const out = push([shell])
    assert.equal(out.warm, false)
    assert.deepEqual(rustLegs(out, out.warm), [])
    assert.deepEqual(tauriBuilds(out), ['linux-x64 debug'])
    const key = push([shell, 'crates/Cargo.lock'])
    assert.equal(key.warm, true)
    assert.deepEqual(rustLegs(key, key.warm), warmed)
  })

  it('adds Intel on a push to main', () => {
    const out = tier({ event: 'push', ref: 'refs/heads/main', base: '', listed: false, files: [] })
    assert.deepEqual(rustLegs(out), [
      ...linuxRust,
      'ubuntu-22.04 models',
      'macos-15 all',
      'macos-15-intel all',
      ...windowsRust,
      'windows-2022 models',
      ...armRust,
      ...perfRust
    ])
    assert.deepEqual(tauriBuilds(out), [
      'macos-arm64 debug',
      ...macE2e,
      'macos-x64 debug',
      ...fullTauri.slice(1 + macE2e.length)
    ])
  })

  // feat-ci.sh dispatches the full run on feat/tauri-v2. As one job each, Apple Silicon ran 77 minutes
  // and Intel 75 while every other leg ended by 37 (run 47541696952). Nightly proptest runs the Intel
  // suite on feat/tauri-v2; the Tauri macos-x64 build stays.
  it('splits Apple Silicon and leaves Intel to the nightly on a dispatch of feat/tauri-v2', () => {
    const dispatch = (ref) =>
      tier({ event: 'workflow_dispatch', ref, base: '', listed: false, files: [] })
    const feat = dispatch('refs/heads/feat/tauri-v2')
    assert.equal(feat.intel, true)
    assert.deepEqual(rustLegs(feat), [
      ...linuxRust,
      'ubuntu-22.04 models',
      ...macRust,
      ...windowsRust,
      'windows-2022 models',
      ...armRust,
      ...perfRust
    ])
    assert.ok(tauriBuilds(feat).includes('macos-x64 debug'))
    const mac = rustLegEntries(feat).filter((l) => l.os === 'macos-15')
    assert.deepEqual(mac.filter((l) => l.models).map(legName), ['macos-15 seams'])
    assert.ok(mac.filter((l) => l.tests).every((l) => l.partition && !l.lint && !l.seams))
    // A dispatch of any other branch keeps its Intel leg.
    assert.deepEqual(
      rustLegs(dispatch('refs/heads/main')).filter((l) => l.startsWith('macos-15-intel')),
      ['macos-15-intel all']
    )
  })

  // The budget leg times calendar_get_range in release. A fast-tier PR runs it only for a diff that
  // can change that time; the schedule and every other full run keep it.
  it('runs the calendar range budget on a fast-tier PR only for a diff it times', () => {
    const budget = (out) => rustLegs(out).includes('ubuntu-22.04 budget')
    for (const file of [
      'apps/desktop-tauri/src-tauri/src/commands/calendar.rs',
      'apps/desktop-tauri/src-tauri/tests/calendar.rs',
      'crates/memry-desktop/src/calendar/service.rs',
      'crates/memry-desktop-kernel/src/settings.rs',
      'crates/memry-core/src/domain/calendar_items/projection.rs',
      'crates/memry-core/src/storage/pragmas.rs',
      'crates/Cargo.lock',
      '.github/workflows/rust-ci.yml'
    ]) {
      assert.equal(budget(tier({ files: [file], patches: {} })), true, file)
    }
    for (const file of [shell, 'crates/memry-core/src/sync/pull.rs', 'apps/docs/x.md']) {
      assert.equal(budget(tier({ files: [file], patches: {} })), false, file)
    }
    assert.equal(budget(tier({ labels: 'full-ci', files: [shell], patches: {} })), true)
    assert.equal(budget(scheduled()), true)
    assert.equal(budget(tier({ base: 'main', files: [shell], patches: {} })), true)
  })
})

// CodeQL is not a required check anywhere. It skips PRs into any base but main
// (feat/tauri-v2 and PRs stacked on it); the weekly schedule and a dispatch analyse feat/tauri-v2.
describe('ci CodeQL triggers', () => {
  it('analyses PRs into main, pushes, the schedule and dispatch only', () => {
    const text = readFileSync(join(repo, '.github/workflows/security-ci.yml'), 'utf8')
    const expression = text
      .match(/^ {2}codeql:\n {4}name: CodeQL\n {4}if: \$\{\{(.+)\}\}$/m)[1]
      .replaceAll("'", '"')
    const runs = (event_name, base_ref = '') =>
      runInNewContext(expression, { github: { event_name, base_ref } })
    assert.deepEqual(
      [
        runs('pull_request', 'main'),
        runs('pull_request', 'feat/tauri-v2'),
        runs('pull_request', 'feat/1-stacked'),
        runs('push'),
        runs('schedule'),
        runs('workflow_dispatch')
      ],
      [true, false, false, true, true, true]
    )
  })
})

// A file that adds an OS leg must also start the workflow: its `paths` gate (the plan job's include
// regex and the push filter) and, for Tauri, the `tauri` output.
describe('ci tier and the workflow path gates agree', () => {
  const workflows = {
    rust: '.github/workflows/rust-ci.yml',
    tauri: '.github/workflows/desktop-tauri-ci.yml'
  }
  const text = Object.fromEntries(
    Object.entries(workflows).map(([k, f]) => [k, readFileSync(join(repo, f), 'utf8')])
  )
  const include = Object.fromEntries(
    Object.entries(text).map(([k, t]) => [k, new RegExp(t.match(/include: '([^']+)'/)[1])])
  )

  for (const [key, workflow] of Object.entries(text)) {
    it(`admits every base push to the ${key} clock`, () => {
      const trigger = workflow.match(/^  push:\n((?:    .*\n)+)/m)[1]
      assert.match(trigger, /^      - feat\/tauri-v2$/m)
      assert.doesNotMatch(trigger, /^    paths(?:-ignore)?:/m)
      assert.equal(trigger.includes('- main'), key === 'rust')
      const record = workflow.match(/- name: Record full post-merge matrix\n((?:        .*\n)+)/)[1]
      assert.match(record, /if: steps\.tier\.outputs\.post_merge == 'true'/)
      assert.match(record, /name: \$\{\{ steps\.tier\.outputs\.marker \}\}/)
    })
  }

  it('starts each workflow for a change to every composite action it uses', () => {
    for (const [k, t] of Object.entries(text)) {
      for (const [, action] of t.matchAll(/uses: \.\/\.github\/actions\/([a-z0-9-]+)/g)) {
        assert.match(
          `.github/actions/${action}/action.yml`,
          include[k],
          `${workflows[k]}: ${action}`
        )
        // Desktop Tauri CI's push runs only the sccache writers (#7682): its push paths list
        // their Rust inputs, not every action.
        if (k === 'rust') {
          assert.ok(
            t.includes(`            .github/actions/${action}/**\n`),
            `${workflows[k]} push paths: ${action}`
          )
        }
      }
    }
  })

  // The TS side of the Tauri app is Desktop Tauri CI's: no Rust job reads it (#5035).
  it('leaves the renderer side of the Tauri app to Desktop Tauri CI', () => {
    const pattern = (k) => text[k].match(/include: '([^']+)'/)[1]
    const changed = (files, k) => pathsChanged(files, pattern(k))
    const rustSide = [
      'apps/desktop-tauri/src-tauri/src/main.rs',
      'apps/desktop-tauri/src-tauri/tauri.conf.json',
      'apps/desktop-tauri/src-tauri/Cargo.toml',
      'apps/desktop-tauri/rust-toolchain',
      'apps/desktop-tauri/rust-toolchain.toml',
      'apps/desktop-tauri/scripts/generate-menu-table.mjs'
    ]
    const tsSide = [
      'apps/desktop-tauri/src/app.tsx',
      'apps/desktop-tauri/src/generated/bindings.ts',
      'apps/desktop-tauri/e2e/specs/smoke.e2e.ts',
      'apps/desktop-tauri/tests/setup.ts',
      'apps/desktop-tauri/package.json',
      'apps/desktop-tauri/vite.config.ts'
    ]
    for (const file of rustSide) {
      assert.equal(changed([file], 'rust'), 'true', file)
      assert.equal(changed([file], 'tauri'), 'true', file)
    }
    for (const file of tsSide) {
      assert.equal(changed([file], 'rust'), 'false', file)
      assert.equal(changed([file], 'tauri'), 'true', file)
    }
    assert.ok(text.rust.includes('            apps/desktop-tauri/src-tauri/**\n'))
    assert.ok(text.rust.includes('            apps/desktop-tauri/scripts/**\n'))
    assert.ok(!text.rust.includes('            apps/desktop-tauri/**\n'))
  })

  it('starts the workflow for every file that adds one of its OS legs', () => {
    for (const file of [
      'apps/desktop-tauri/src-tauri/build.rs',
      'apps/desktop-tauri/src-tauri/src/power/win.rs',
      'crates/.cargo/config.toml',
      'rust-toolchain.toml',
      'crates/Cargo.lock',
      'crates/memry-core/src/paths.rs',
      '.github/actions/ci-tier/tier.sh',
      '.github/actions/libsodium-dist/action.yml',
      '.github/actions/setup-pnpm/action.yml',
      '.github/actions/ort-static/action.yml',
      '.github/workflows/rust-ci.yml',
      '.github/workflows/desktop-tauri-ci.yml'
    ]) {
      const out = tier({ files: [file], patches: { [file]: hunk('+#[cfg(windows)]') } })
      if (out.rust_windows !== 'none' || out.rust_macos !== 'none')
        assert.match(file, include.rust, file)
      if (out.tauri_windows !== 'none' || out.tauri_macos !== 'none') {
        assert.match(file, include.tauri, file)
        assert.equal(out.tauri, true, file)
      }
    }
  })
})

describe('paths-changed', () => {
  it('reports a change only for an included, non-excluded file', () => {
    assert.equal(pathsChanged(['apps/sync-server/src/index.ts'], '^apps/sync-server/'), 'true')
    assert.equal(pathsChanged(['apps/docs/x.md'], '^apps/sync-server/'), 'false')
    assert.equal(pathsChanged(['apps/docs/x.md'], '.', '^apps/(docs|landing)/'), 'false')
  })

  it('sees an included file in a PR with thousands of files', () => {
    assert.equal(pathsChanged(largeDiff('crates/memry-core/src/lib.rs'), '^crates/'), 'true')
  })

  it('counts both paths of a rename', () => {
    const moved = { filename: 'docs/old-lib.rs', previous_filename: 'crates/memry-core/src/lib.rs' }
    assert.equal(pathsChanged([moved], '^crates/'), 'true')
    const docsOnly = { ...moved, previous_filename: 'apps/docs/old-lib.rs' }
    assert.equal(pathsChanged([docsOnly], '^crates/'), 'false')
  })

  it('reports a change for a list of 3000 files, where the API stops', () => {
    assert.equal(pathsChanged(largeDiff('apps/docs/x.md', 3000), '^crates/'), 'true')
    assert.equal(pathsChanged(largeDiff('apps/docs/x.md'), '^crates/'), 'false')
  })

  // The action's run block, run as the step runs it. A stray merge_group (no workflow listens to one
  // since #7681) and every other event but a pull request fail open: the gated jobs run.
  it('outputs true for every event but a pull request, a stray merge_group included', () => {
    const action = readFileSync(join(pathsAction, 'action.yml'), 'utf8')
    const script = action.match(/ {6}run: \|\n([\s\S]*)$/)[1].replace(/^ {8}/gm, '')
    for (const event of ['merge_group', 'push', 'schedule', 'workflow_dispatch']) {
      const output = join(scratch, `paths-${event}`)
      const result = spawnSync('bash', ['-c', script], {
        env: { PATH: process.env.PATH, EVENT: event, GITHUB_OUTPUT: output, INCLUDE: '^crates/' },
        encoding: 'utf8'
      })
      assert.equal(result.status, 0, result.stderr)
      assert.equal(readFileSync(output, 'utf8'), 'changed=true\n', event)
    }
  })

  // The merge queue is gone (#7681): no workflow listens to merge_group and no action reads its
  // payload, so nothing can depend on a run that never comes.
  it('leaves no merge_group trigger or payload read in the workflows and actions', () => {
    const files = spawnSync('git', ['ls-files', '.github/workflows', '.github/actions'], {
      cwd: repo,
      encoding: 'utf8'
    })
      .stdout.split('\n')
      .filter(Boolean)
    for (const file of files) {
      const text = readFileSync(join(repo, file), 'utf8')
      assert.doesNotMatch(text, /^\s*merge_group:/m, file)
      assert.doesNotMatch(text, /github\.event\.merge_group|event_name == 'merge_group'/, file)
    }
    for (const gone of ['range.sh', 'group-base.sh']) {
      assert.equal(existsSync(join(pathsAction, gone)), false, gone)
    }
  })
})

describe('ci tier outside PRs into feat/tauri-v2', () => {
  // No workflow listens to merge_group (#7681). Were one to fire, it is an untiered event: every leg.
  it('runs a stray merge_group as a full untiered run', () => {
    const out = tier({ event: 'merge_group', base: '', files: ['apps/docs/x.md'] })
    assert.equal(out.full, true)
    assert.equal(out.macos, true)
    assert.equal(out.intel, true)
    assert.equal(out.electron, false)
    assert.equal(out.post_merge, false)
    assert.equal(out.warm, false)
  })

  it('keeps Intel Macs on a push to main', () => {
    const out = tier({ event: 'push', ref: 'refs/heads/main', base: '', listed: false, files: [] })
    assert.deepEqual(out, {
      full: true,
      tauri: true,
      swift: true,
      electron: true,
      intel: true,
      macos: true,
      ...allOsLegs,
      rust_linux_arm64: true,
      rust_models: true,
      e2e_only: false,
      post_merge: false,
      e2e_models: true,
      rust_budget: true,
      warm: false
    })
  })
})

// The PR run is the only gate before a merge (#7681). The push that follows tests nothing, and the
// 6-hourly schedule runs the full matrix on HEAD once per SHA, every leg a fast-tier PR skips. Losing a
// leg here would leave it untested everywhere.
describe('ci tier after a merge into feat/tauri-v2', () => {
  const push = (files, listed = true) =>
    tier({ event: 'push', ref: 'refs/heads/feat/tauri-v2', base: '', files, listed })
  const code = ['crates/memry-desktop-kernel/src/shell/paths.rs', 'apps/desktop-tauri/src/app.tsx']

  // Build debug (linux-x64) writes the sccache objects PRs read, with IPC bindings (#7682, #7701).
  it('runs no test leg on a push, only the sccache writer build', () => {
    const out = push(code)
    assert.equal(out.post_merge, 'covered')
    assert.equal(out.warm, false)
    assert.equal(out.macos, false)
    assert.equal(out.swift, false)
    assert.equal(out.rust_linux_arm64, false)
    assert.deepEqual(rustLegs(out, out.warm), [])
    assert.deepEqual(tauriBuilds(out), ['linux-x64 debug'])
    assert.equal(tauriSplit(tauriMatrix(out)).e2e_linux_any, false)
  })

  it('runs the full matrix on the schedule, once per SHA', () => {
    const out = scheduled()
    assert.equal(out.post_merge, true)
    assert.equal(out.macos, true)
    assert.equal(out.swift, true)
    assert.equal(out.intel, false)
    assert.equal(out.rust_linux_arm64, true)
    assert.equal(out.rust_budget, true)
    assert.equal(out.e2e_models, true)
    assert.deepEqual(rustLegs(out), scheduledRust)
    assert.deepEqual(modelLegs(out), [
      'ubuntu-22.04 models',
      'macos-15 all',
      'windows-2022 models',
      'windows-11-arm models'
    ])
    assert.deepEqual(tauriBuilds(out), fullTauri)
    const again = scheduled(true)
    assert.equal(again.post_merge, 'covered')
    assert.deepEqual(rustLegs(again), [])
    assert.deepEqual(tauriBuilds(again), [])
  })

  // Criterion 3 of #7681: what `full-ci` would run on a PR, the schedule runs after the merge. Only the
  // Apple Silicon split differs: a PR splits it, the schedule keeps it one job with the same steps.
  it('runs every leg of the full tier on the schedule', () => {
    const fullCi = tier({ labels: 'full-ci', files: code, patches: {} })
    const unsplit = (names) => [
      ...new Set(names.map((n) => (n.startsWith('macos-15 ') ? 'macos-15 all' : n)))
    ]
    const sorted = (names) => names.toSorted((a, b) => a.localeCompare(b))
    assert.deepEqual(sorted(unsplit(rustLegs(fullCi))), sorted(rustLegs(scheduled())))
    assert.deepEqual(tauriBuilds(scheduled()), tauriBuilds(fullCi))
    for (const key of ['swift', 'rust_linux_arm64', 'rust_models', 'rust_budget', 'e2e_models']) {
      assert.equal(scheduled()[key], fullCi[key], key)
    }
  })

  // The push is the clock (#7739): a push that finds no full-matrix run started in the last 6 hours
  // (post-merge.sh FULL_DUE) runs exactly the schedule's legs, as a post_merge=true run.
  it("runs the schedule's full matrix on a push that is due one", () => {
    const due = tier({
      event: 'push',
      ref: 'refs/heads/feat/tauri-v2',
      base: '',
      files: code,
      fullDue: true
    })
    assert.equal(due.post_merge, true)
    assert.equal(due.warm, false)
    assert.deepEqual(rustLegs(due), scheduledRust)
    assert.deepEqual(rustLegs(due), rustLegs(scheduled()))
    assert.deepEqual(tauriBuilds(due), fullTauri)
    assert.deepEqual(tauriBuilds(due), tauriBuilds(scheduled()))
    // Every other output but `electron`, which only Desktop CI reads, from the push's own file list.
    const others = ({ warm: _warm, electron: _electron, ...rest }) => rest
    assert.deepEqual(others(due), others(scheduled()))
    // A promoted push keeps its own cache-warm legs.
    const dueWarm = tier({
      event: 'push',
      ref: 'refs/heads/feat/tauri-v2',
      base: '',
      files: [...code, 'crates/Cargo.lock'],
      fullDue: true
    })
    assert.equal(dueWarm.post_merge, true)
    assert.deepEqual(rustLegs(dueWarm, dueWarm.warm), [...scheduledRust, ...warmed])
    // Read on a push to feat/tauri-v2 only.
    for (const args of [
      { files: code, patches: {} },
      { event: 'push', ref: 'refs/heads/main', base: '', files: code },
      { event: 'schedule', ref: 'refs/heads/feat/tauri-v2', base: '', files: [], listed: false },
      { event: 'push', ref: 'refs/heads/feat/tauri-v2', base: '', files: code, postMerge: false }
    ]) {
      assert.deepEqual(tier({ ...args, fullDue: true }), tier(args))
    }
  })

  it('runs the warm legs on a push that changes a cache-key input or cannot be listed', () => {
    const cacheInputs = [
      'crates/Cargo.lock',
      'crates/memry-core/Cargo.toml',
      'apps/desktop-tauri/src-tauri/Cargo.toml',
      'rust-toolchain.toml',
      'crates/.cargo/config.toml',
      'pnpm-lock.yaml',
      'scripts/fetch-tesseract-sources.mjs',
      'crates/memry-ml-worker/build.rs',
      '.github/actions/libsodium-dist/action.yml',
      '.github/actions/setup-pnpm/action.yml',
      '.github/workflows/rust-ci.yml'
    ]
    for (const out of [push(code, false), ...cacheInputs.map((file) => push([...code, file]))]) {
      assert.equal(out.post_merge, 'covered')
      assert.equal(out.warm, true)
      assert.equal(out.full, true)
      assert.deepEqual(rustLegs(out, out.warm), warmed)
      assert.deepEqual(tauriBuilds(out), ['linux-x64 debug'])
    }
    // Desktop Tauri CI saves no cargo entry: its own definitions are no Rust CI cache-key input.
    assert.equal(push([...code, '.github/workflows/desktop-tauri-ci.yml']).warm, false)
  })

  // An evicted entry: no run saves it again until a schedule fires, 6-24 h later (#7682).
  it('runs the warm legs on a push that finds a Linux cache entry missing', () => {
    const out = tier({
      event: 'push',
      ref: 'refs/heads/feat/tauri-v2',
      base: '',
      files: code,
      cacheMissing: true
    })
    assert.equal(out.post_merge, 'covered')
    assert.equal(out.warm, true)
    assert.deepEqual(rustLegs(out, out.warm), warmed)
    assert.equal(push(code).warm, false)
    // Read on a push to feat/tauri-v2 only.
    for (const args of [
      { files: code, patches: {} },
      { event: 'push', ref: 'refs/heads/main', base: '', files: code },
      { event: 'schedule', ref: 'refs/heads/feat/tauri-v2', base: '', files: [], listed: false }
    ]) {
      assert.deepEqual(tier({ ...args, cacheMissing: true }), tier(args))
    }
  })

  // Desktop CI (Electron) reads only `electron` and passes no `post-merge` input: its path must not move.
  it('leaves the electron output as it was', () => {
    const electronFiles = ['apps/desktop/src/main/index.ts', ...code]
    for (const args of [
      { event: 'push', ref: 'refs/heads/feat/tauri-v2', base: '', files: electronFiles },
      { event: 'push', ref: 'refs/heads/feat/tauri-v2', base: '', files: code },
      { event: 'schedule', ref: 'refs/heads/feat/tauri-v2', base: '', files: [], listed: false },
      { files: electronFiles, patches: {} }
    ]) {
      const before = tier(args).electron
      assert.equal(tier({ ...args, scheduleTested: true }).electron, before)
      assert.equal(tier({ ...args, postMerge: false }).electron, before)
    }
    assert.equal(push(['apps/desktop/src/main/index.ts', ...code]).electron, true)
  })

  // Schedules fire from the default branch. Were it to move off feat/tauri-v2, the cron must not run
  // the full matrix there every 6 hours.
  it('runs nothing on a scheduled run of another ref', () => {
    const out = tier({
      event: 'schedule',
      ref: 'refs/heads/main',
      base: '',
      files: [],
      listed: false
    })
    assert.equal(out.post_merge, 'covered')
    assert.equal(out.macos, false)
    assert.equal(out.rust_linux_arm64, false)
    assert.deepEqual(rustLegs(out), [])
    assert.deepEqual(tauriBuilds(out), [])
  })

  it('applies to pushes and schedules of feat/tauri-v2 only', () => {
    for (const out of [
      tier({ event: 'merge_group', base: '', files: code }),
      tier({ event: 'push', ref: 'refs/heads/main', base: '', files: code }),
      tier({
        event: 'push',
        ref: 'refs/heads/feat/tauri-v2',
        base: '',
        files: code,
        postMerge: false
      }),
      tier({
        event: 'schedule',
        ref: 'refs/heads/feat/tauri-v2',
        base: '',
        files: [],
        listed: false,
        postMerge: false
      }),
      tier({ files: code, patches: {} })
    ]) {
      assert.equal(out.post_merge, false)
      assert.equal(out.warm, false)
    }
  })
})

// post-merge.sh asks the GitHub API through `gh`. The stub answers from canned responses, each a
// substring of the URL and the JSON body, applies the `--jq` filter, and fails like an API error for
// a URL with no response. A lookup that cannot prove a scheduled run passed must run every leg, and
// one that cannot find a push run starts the range at the push's `before`.
// The lookups' clock (post-merge.sh NOW): 16 Dec 12:00 UTC.
const now = Date.parse('2026-12-16T12:00:00Z') / 1000
const hoursAgo = (h) => new Date((now - h * 3600) * 1000).toISOString().replace('.000', '')

function lookUp(env, responses) {
  const dir = mkdtempSync(join(scratch, 'gh-'))
  writeFileSync(join(dir, 'responses.json'), JSON.stringify(responses))
  writeFileSync(
    join(dir, 'gh'),
    `#!/usr/bin/env bash
echo "$2" >> '${dir}/calls'
body=$(jq -c --arg u "$2" 'first(.[] | select(.[0] as $s | $u | contains($s)) | .[1]) // empty' '${dir}/responses.json')
[ -n "$body" ] || exit 1
s=$(jq -r 'objects | .sleep // empty' <<<"$body")
[ -z "$s" ] || exec sleep "$s"
jq -r "$4" <<<"$body"
`,
    { mode: 0o755 }
  )
  const result = spawnSync('bash', [postMergeScript], {
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      EVENT: 'push',
      REF: 'refs/heads/feat/tauri-v2',
      REPO: 'memrynote/memry',
      POST_MERGE: 'true',
      WORKFLOW_REF: 'memrynote/memry/.github/workflows/rust-ci.yml@refs/heads/feat/tauri-v2',
      SHA: 'merged',
      RUN_ID: '500',
      RUN_ATTEMPT: '1',
      MARKER: 'full-matrix-rust-ci.yml',
      NOW: String(now),
      ...env
    },
    encoding: 'utf8',
    // Fails a lookup that hangs past post-merge.sh's own time limit.
    timeout: 120_000
  })
  assert.equal(result.status, 0, result.stderr)
  const out = Object.fromEntries(
    result.stdout
      .trim()
      .split('\n')
      .map((line) => line.split('='))
  )
  const calls = join(dir, 'calls')
  return {
    ...out,
    stderr: result.stderr,
    calls: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []
  }
}

const plan = (id, attempt, full) => [
  `actions/runs/${id}/attempts/${attempt}/jobs`,
  {
    jobs: [
      {
        name: 'CI tier',
        run_attempt: attempt,
        conclusion: 'success',
        steps: [{ name: 'Record full post-merge matrix', conclusion: full ? 'success' : 'skipped' }]
      }
    ]
  }
]
const rustRun = (id, conclusion, event = 'schedule') => ({
  id,
  path: '.github/workflows/rust-ci.yml',
  event,
  conclusion,
  run_attempt: 1,
  head_branch: 'feat/tauri-v2',
  head_sha: 'merged',
  repository: { full_name: 'memrynote/memry' },
  head_repository: { full_name: 'memrynote/memry' }
})

describe('ci tier post-merge lookup', () => {
  const pushRuns = (...runs) => ['workflows/rust-ci.yml/runs', { workflow_runs: runs }]
  const earlier = pushRuns(
    { id: 600, head_sha: 'later', conclusion: 'success' },
    { id: 499, head_sha: 'superseded', conclusion: 'cancelled' },
    { id: 498, head_sha: 'base', conclusion: 'failure' },
    { id: 497, head_sha: 'older', conclusion: 'success' }
  )

  // 4353682765 changed Cargo.lock but its writers did not finish. aced80d202
  // touches only the renderer; 4265348a7a then changes Rust without changing a key.
  for (const workflow of ['rust-ci', 'desktop-tauri-ci']) {
    it(`carries unfinished Cargo warm work through a renderer push in ${workflow}`, () => {
      const dir = mkdtempSync(join(scratch, 'push-'))
      const action = readFileSync(join(tierDir, 'action.yml'), 'utf8')
        .split('      run: |\n')[1]
        .replace(/^        /gm, '')
      const yaml = readFileSync(join(repo, `.github/workflows/${workflow}.yml`), 'utf8')
      const paths = yaml
        .match(/^          push-paths: \|\n((?:            .*\n)+)/m)[1]
        .trim()
        .split(/\s+/)
      const run = (saved, before, head) => {
        const output = join(dir, head)
        writeFileSync(output, '')
        const result = spawnSync('bash', ['-c', action], {
          env: {
            PATH: `${dir}:${process.env.PATH}`,
            GITHUB_ACTION_PATH: tierDir,
            GITHUB_OUTPUT: output,
            RUNNER_TEMP: dir,
            REPO: 'memrynote/memry',
            EVENT: 'push',
            REF: 'refs/heads/feat/tauri-v2',
            WORKFLOW_REF: `memrynote/memry/.github/workflows/${workflow}.yml@refs/heads/feat/tauri-v2`,
            RUN_ID: '500',
            RUN_ATTEMPT: '1',
            POST_MERGE: 'true',
            WARM_KEYS: 'cache-',
            SAVED: saved,
            PUSH_BEFORE: before,
            PUSH_AFTER: head,
            PUSH_PATHS: paths.join('\n')
          },
          encoding: 'utf8'
        })
        assert.equal(result.status, 0, result.stderr)
        const out = readFileSync(output, 'utf8')
        assert.match(out, /^post_merge=covered$/m)
        return { eligible: !out.includes('push_paths=false'), warm: out.includes('warm=true') }
      }
      writeFileSync(
        join(dir, 'gh'),
        `#!/bin/bash
case "$2" in
  *workflows/*) echo "$SAVED" ;;
  *caches*) echo 1 ;;
  *artifacts*) printf '300\\tfull\\n' ;;
  *runs/300) printf '1\\tcompleted\\tsuccess\\n' ;;
  *) exit 1 ;;
esac
`,
        { mode: 0o755 }
      )
      writeFileSync(
        join(dir, 'git'),
        `#!/bin/bash
case "$1" in
  fetch|cat-file) exit 0 ;;
  diff)
    files=()
    if [ "$4" = 7dc18abe27 ]; then files+=(crates/Cargo.lock); fi
    if [ "$4" != aced80d202 ]; then files+=(apps/desktop-tauri/src/renderer/onboarding.ts); fi
    if [ "$5" = 4265348a7a ]; then files+=(crates/memrynote-cli/src/properties.rs); fi
    if [ "$2" = --name-only ]; then printf '%s\\n' "\${files[@]}"; exit 0; fi
    for file in "\${files[@]}"; do
      for path in "\${@:7}"; do [[ "$file" == \${path#:(glob)} ]] && exit 1; done
    done ;;
  *) exit 2 ;;
esac
exit 0
`,
        { mode: 0o755 }
      )
      assert.deepEqual(run('7dc18abe27', '4353682765', 'aced80d202'), {
        eligible: true,
        warm: true
      })
      assert.deepEqual(run('7dc18abe27', 'aced80d202', '4265348a7a'), {
        eligible: true,
        warm: true
      })
      assert.deepEqual(run('aced80d202', 'aced80d202', '4265348a7a'), {
        eligible: true,
        warm: false
      })
      assert.deepEqual(run('4353682765', '4353682765', 'aced80d202'), {
        eligible: false,
        warm: false
      })
      assert.deepEqual(run('', '4353682765', 'aced80d202'), { eligible: true, warm: true })
    })
  }

  it('starts a push range at the newest earlier push run that passed', () => {
    // A failed push run may have failed before its warm legs saved the caches.
    const out = lookUp({}, [earlier])
    assert.equal(out.from, 'older')
    assert.equal(out.schedule_tested, 'false')
    assert.equal(out.queue_tested, undefined)
  })

  it('leaves the range at `before` when no earlier push run passed or the lookup fails', () => {
    for (const responses of [
      [pushRuns({ id: 499, head_sha: 'superseded', conclusion: 'cancelled' })],
      [pushRuns({ id: 498, head_sha: 'base', conclusion: 'failure' })],
      [pushRuns({ id: 600, head_sha: 'later', conclusion: 'success' })],
      [pushRuns()],
      []
    ]) {
      assert.equal(lookUp({}, responses).from, '', JSON.stringify(responses))
    }
  })

  // A failed scheduled run re-run with "Re-run all jobs" must test again: a later run on the SHA that
  // skipped its legs, or one that failed, does not cover it.
  const scheduleRuns = (...runs) => ['runs?head_sha=merged', { workflow_runs: runs }]

  const lookUpScheduled = (env, responses) =>
    lookUp({ EVENT: 'schedule', ...env }, [
      ...responses,
      ['artifacts?name=', { artifacts: [] }],
      plan(400, 1, true)
    ])

  it('covers a scheduled run only when an earlier scheduled run passed the SHA', () => {
    assert.equal(
      lookUpScheduled({}, [scheduleRuns(rustRun(400, 'success'))]).schedule_tested,
      'true'
    )
    for (const responses of [
      [scheduleRuns(rustRun(400, 'failure'))],
      [scheduleRuns(rustRun(400, 'cancelled'))],
      [scheduleRuns(rustRun(600, 'success'))],
      [
        scheduleRuns({
          id: 400,
          path: '.github/workflows/desktop-tauri-ci.yml',
          conclusion: 'success'
        })
      ],
      []
    ]) {
      assert.equal(
        lookUpScheduled({}, responses).schedule_tested,
        'false',
        JSON.stringify(responses)
      )
    }
  })

  it('runs the legs again on a re-run attempt', () => {
    const out = lookUpScheduled({ RUN_ATTEMPT: '2' }, [
      scheduleRuns(rustRun(400, 'success'), rustRun(600, 'success'))
    ])
    assert.equal(out.schedule_tested, 'false')
    assert.deepEqual(out.calls, [])
  })

  // rust-ci.yml's warm-keys: the two Linux entries PRs restore (#7682).
  const archive = 'v0-rust-ubuntu-22.04-tests-groups-Linux-x64-'
  const checks = 'v0-rust-ubuntu-22.04-checks-lint-lint-and-test-Linux-x64-'
  const warmKeys = { WARM_KEYS: `${archive}\n${checks}\n` }
  const entries = (key, count) => [
    `caches?ref=refs/heads/feat/tauri-v2&key=${key}`,
    { total_count: count }
  ]

  it('finds a Linux cache entry missing on a push only when feat/tauri-v2 holds none of its prefix', () => {
    const present = lookUp(warmKeys, [earlier, entries(archive, 1), entries(checks, 2)])
    assert.equal(present.cache_missing, 'false')
    assert.equal(present.from, 'older')
    assert.deepEqual(
      present.calls.filter((call) => call.includes('/caches?')),
      [archive, checks].map(
        (key) => `repos/memrynote/memry/actions/caches?ref=refs/heads/feat/tauri-v2&key=${key}`
      )
    )
    for (const responses of [
      [earlier, entries(archive, 0), entries(checks, 2)],
      [earlier, entries(archive, 1), entries(checks, 0)]
    ]) {
      const out = lookUp(warmKeys, responses)
      assert.equal(out.cache_missing, 'true', JSON.stringify(responses))
      assert.match(out.stderr, /^::warning::post-merge: no cache entry /m)
    }
  })

  it('counts a hung cache lookup as a missing entry', () => {
    // The stub sleeps past post-merge.sh's 30 s limit; the plan job's 5-minute timeout must not fire.
    const out = lookUp(warmKeys, [earlier, entries(archive, 1), [`key=${checks}`, { sleep: 600 }]])
    assert.equal(out.cache_missing, 'true')
  })

  it('counts a failed cache lookup as a missing entry', () => {
    // No response for the checks prefix: the stub fails like an API error.
    assert.equal(lookUp(warmKeys, [earlier, entries(archive, 1)]).cache_missing, 'true')
    assert.equal(lookUp(warmKeys, []).cache_missing, 'true')
    // A count that is not a number.
    assert.equal(
      lookUp(warmKeys, [earlier, entries(archive, 1), entries(checks, null)]).cache_missing,
      'true'
    )
  })

  it('asks for no cache entry without warm-keys', () => {
    const out = lookUp({}, [earlier])
    assert.equal(out.cache_missing, 'false')
    assert.ok(
      out.calls.every((call) => !call.includes('/caches?')),
      out.calls.join('\n')
    )
  })

  it('asks nothing outside an opted-in push to feat/tauri-v2', () => {
    for (const env of [
      { POST_MERGE: 'false' },
      { EVENT: 'merge_group' },
      { REF: 'refs/heads/main' },
      { EVENT: 'pull_request', REF: 'refs/pull/1/merge' },
      { EVENT: 'schedule', REF: 'refs/heads/main' },
      { EVENT: 'schedule', POST_MERGE: 'false' }
    ]) {
      const out = lookUp({ ...warmKeys, ...env }, [earlier, scheduleRuns(rustRun(400, 'success'))])
      assert.equal(out.from, '')
      assert.equal(out.schedule_tested, 'false')
      assert.equal(out.cache_missing, 'false')
      assert.equal(out.full_due, 'false')
      assert.deepEqual(out.calls, [])
    }
  })
})

// The push is the clock (#7739). A full-matrix run uploads the artifact `full-matrix-<workflow file>`
// from its plan job (ci-tier), and a push runs the full matrix when no such run of feat/tauri-v2
// started in the last 6 hours and is still open or ended in success or failure.
describe('ci tier full-matrix clock', () => {
  // An artifact as the API lists it, with its run.
  const marker = (runId, age, fields = {}) => ({
    name: 'full-matrix-rust-ci.yml',
    expired: false,
    created_at: hoursAgo(age),
    workflow_run: {
      id: runId,
      repository_id: 1,
      head_repository_id: 1,
      head_branch: 'feat/tauri-v2',
      head_sha: `sha-${runId}`
    },
    ...fields
  })
  const artifacts = (...list) => ['artifacts?name=full-matrix-rust-ci.yml', { artifacts: list }]
  const run = (id, status, conclusion = null, fields = {}) => [
    `actions/runs/${id}`,
    { ...rustRun(id, conclusion, 'push'), status, head_sha: `sha-${id}`, ...fields }
  ]
  const due = (responses, env = {}) => lookUp(env, responses).full_due

  it('keeps a push as it is when the last full run is under 6 hours old', () => {
    assert.equal(due([artifacts(marker(400, 5)), run(400, 'completed', 'success')]), 'false')
  })

  it('runs the full matrix when the last full run is older than 6 hours, or there is none', () => {
    assert.equal(due([artifacts(marker(400, 7)), run(400, 'completed', 'success')]), 'true')
    assert.equal(due([artifacts()]), 'true')
    // Expired, another branch, or a fork's branch of the same name: no full run of feat/tauri-v2.
    for (const other of [
      marker(400, 1, { expired: true }),
      marker(400, 1, { workflow_run: { ...marker(400, 1).workflow_run, head_branch: 'ci/x' } }),
      marker(400, 1, { workflow_run: { ...marker(400, 1).workflow_run, head_repository_id: 2 } })
    ]) {
      assert.equal(due([artifacts(other), run(400, 'completed', 'success')]), 'true')
    }
  })

  it('runs the full matrix when the lookup fails or hangs, with a warning', () => {
    for (const responses of [
      [],
      [['artifacts?name=', { sleep: 600 }]],
      // The run behind a marker cannot be read.
      [artifacts(marker(400, 1))],
      [artifacts(marker(400, 1)), ['actions/runs/400', { sleep: 600 }]]
    ]) {
      const out = lookUp({}, responses)
      assert.equal(out.full_due, 'true', JSON.stringify(responses))
      assert.match(out.stderr, /^::warning::post-merge: could not read /m)
    }
  })

  // Push A is the full run; push B, 2 minutes later, finds A's marker while A runs.
  it('does not promote two pushes in a row, also while the first still runs', () => {
    assert.equal(due([artifacts()], { RUN_ID: '400' }), 'true')
    for (const status of ['queued', 'in_progress']) {
      assert.equal(due([artifacts(marker(400, 2 / 60)), run(400, status)]), 'false', status)
    }
    assert.equal(due([artifacts(marker(400, 2 / 60)), run(400, 'completed', 'success')]), 'false')
  })

  // A failed full run counts on the clock: its report job opens the post-merge-ci issue (#5173), and
  // re-promoting every push while the branch is red would run the full matrix on every merge. A
  // cancelled one ran no full matrix: the next push is the full run, unless an older one counts.
  it('counts a failed full run on the clock and skips a cancelled one', () => {
    assert.equal(due([artifacts(marker(400, 1)), run(400, 'completed', 'failure')]), 'false')
    assert.equal(due([artifacts(marker(400, 1)), run(400, 'completed', 'cancelled')]), 'true')
    assert.equal(
      due([
        artifacts(marker(300, 4), marker(400, 1)),
        run(400, 'completed', 'cancelled'),
        run(300, 'completed', 'success')
      ]),
      'false'
    )
  })

  it('keeps a seven-hour-old promotion on rerun-all despite a newer failed schedule', () => {
    const newer = run(600, 'completed', 'failure', { event: 'schedule', head_sha: 'merged' })
    const sameSha = (id, age) =>
      marker(id, age, { workflow_run: { ...marker(id, age).workflow_run, head_sha: 'merged' } })
    assert.equal(
      due(
        [
          ['runs/500/artifacts', { artifacts: [sameSha(500, 7)] }],
          artifacts(sameSha(600, 1)),
          newer
        ],
        { RUN_ATTEMPT: '2' }
      ),
      'true'
    )
  })

  it('does not promote a warm rerun when a different run holds the clock', () => {
    assert.equal(
      due(
        [
          ['runs/500/artifacts', { artifacts: [] }],
          artifacts(marker(400, 1)),
          run(400, 'completed', 'success')
        ],
        { RUN_ATTEMPT: '2' }
      ),
      'false'
    )
  })

  it('rejects foreign marker origins for the clock and SHA coverage', () => {
    const m = marker(400, 1)
    for (const fields of [
      { path: '.github/workflows/other.yml' },
      { event: 'workflow_dispatch' },
      { event: 'pull_request' },
      { head_branch: 'main' },
      { head_sha: 'other' },
      { repository: { full_name: 'other/repo' } },
      { head_repository: { full_name: 'fork/repo' } }
    ]) {
      const candidate = run(400, 'completed', 'success', fields)
      const responses = [
        artifacts(m),
        plan(400, 1, true),
        candidate,
        ['runs?head_sha=', { workflow_runs: [candidate[1]] }]
      ]
      assert.equal(due(responses), 'true', JSON.stringify(fields))
      assert.equal(
        lookUp({ EVENT: 'schedule', SHA: 'sha-400' }, responses).schedule_tested,
        'false',
        JSON.stringify(fields)
      )
    }
  })

  it('requires the successful attempt’s full plan, including a reused plan on rerun-failed-jobs', () => {
    const candidate = run(400, 'completed', 'success', { run_attempt: 2 })
    const responses = [
      artifacts(marker(400, 1)),
      candidate,
      ['runs?head_sha=', { workflow_runs: [candidate[1]] }]
    ]
    const tested = (...jobs) =>
      lookUp({ EVENT: 'schedule', SHA: 'sha-400' }, [...jobs, ...responses]).schedule_tested
    assert.equal(tested(plan(400, 2, false)), 'false')
    assert.equal(tested(plan(400, 1, true)), 'false')
    assert.equal(tested(plan(400, 2, true)), 'true')
    assert.equal(due([plan(400, 2, false), ...responses]), 'true')
  })

  // "Re-run all jobs" on a promoted run finds its own marker from the first attempt.
  it('keeps a re-run of a promoted push run promoted', () => {
    assert.equal(
      due([artifacts(marker(500, 1)), run(500, 'in_progress')], { RUN_ATTEMPT: '2' }),
      'true'
    )
  })

  // The schedule skips a SHA a full run already passed, whichever trigger ran it.
  it('counts a promoted push run that passed the SHA as tested for the schedule', () => {
    const tested = (responses) =>
      lookUp({ EVENT: 'schedule' }, [...responses, plan(400, 1, true)]).schedule_tested
    const pushRun = (id, conclusion) => rustRun(id, conclusion, 'push')
    const onSha = (id) =>
      marker(id, 1, { workflow_run: { ...marker(id, 1).workflow_run, head_sha: 'merged' } })
    const runs = (...list) => ['runs?head_sha=merged', { workflow_runs: list }]
    assert.equal(tested([artifacts(onSha(400)), runs(pushRun(400, 'success'))]), 'true')
    // Failed, or a push run without the marker (one that only warmed the caches), or the markers
    // cannot be read: not tested.
    assert.equal(tested([artifacts(onSha(400)), runs(pushRun(400, 'failure'))]), 'false')
    assert.equal(tested([artifacts(marker(400, 1)), runs(pushRun(400, 'success'))]), 'false')
    assert.equal(tested([runs(pushRun(400, 'success'))]), 'false')
  })
})

// A failed promoted push run is as visible as a failed scheduled run: the report job opens or
// comments on the post-merge-ci issue (#5173) for both, and for no other run.
describe('ci report of a failed full-matrix run', () => {
  const reports = (workflow, { event_name, post_merge, failed }) => {
    const job = readFileSync(join(repo, workflow), 'utf8').match(
      /^ {2}report:\n((?: {4}.*\n)+)/m
    )[1]
    assert.match(job, /^ {4}needs: \[plan, /m)
    const expression = job
      .match(/^ {4}if: \$\{\{(.+)\}\}$/m)[1]
      .replaceAll('needs.*.result', 'results')
    const result = failed ? 'failure' : 'success'
    return runInNewContext(expression, {
      github: { event_name },
      needs: { plan: { outputs: { post_merge } }, gate: { result } },
      results: ['success', result],
      always: () => true,
      contains: (list, item) => list.includes(item)
    })
  }
  for (const workflow of [
    '.github/workflows/rust-ci.yml',
    '.github/workflows/desktop-tauri-ci.yml'
  ]) {
    it(`reports a failed scheduled or promoted push run (${workflow})`, () => {
      assert.equal(
        reports(workflow, { event_name: 'push', post_merge: 'true', failed: true }),
        true
      )
      assert.equal(
        reports(workflow, { event_name: 'schedule', post_merge: 'true', failed: true }),
        true
      )
      assert.equal(
        reports(workflow, { event_name: 'push', post_merge: 'true', failed: false }),
        false
      )
      assert.equal(
        reports(workflow, { event_name: 'push', post_merge: 'covered', failed: true }),
        false
      )
      assert.equal(
        reports(workflow, { event_name: 'pull_request', post_merge: 'false', failed: true }),
        false
      )
    })
  }
})

// A feat/tauri-v2 push run finishes: post-merge.sh starts the next push's cache-key range at the last
// push run that passed, so a cancelled full run made the next push run every leg (#5035).
// Every other event keeps the cancel behavior #3649 set. The expression is GitHub's, evaluated as JS:
// it uses only ==, !=, &&, || and ! on strings.
describe('ci concurrency of the feat/tauri-v2 push runs', () => {
  const cancels = (workflow, [event_name, ref]) => {
    const value = readFileSync(join(repo, workflow), 'utf8').match(
      /^ {2}cancel-in-progress: (.+)$/m
    )[1]
    const expression = value.match(/^\$\{\{(.+)\}\}$/)?.[1] ?? value
    return runInNewContext(expression, { github: { event_name, ref } })
  }
  const events = {
    pushFeat: ['push', 'refs/heads/feat/tauri-v2'],
    pushMain: ['push', 'refs/heads/main'],
    pr: ['pull_request', 'refs/pull/1/merge'],
    schedule: ['schedule', 'refs/heads/feat/tauri-v2'],
    dispatch: ['workflow_dispatch', 'refs/heads/feat/tauri-v2']
  }
  const table = (workflow, names = Object.keys(events)) =>
    Object.fromEntries(names.map((k) => [k, cancels(workflow, events[k])]))

  it('lets a feat/tauri-v2 push run finish and cancels as before everywhere else', () => {
    const others = { pr: true, schedule: true, dispatch: true }
    assert.deepEqual(table('.github/workflows/rust-ci.yml'), {
      pushFeat: false,
      pushMain: true,
      ...others
    })
    // Desktop Tauri CI runs on pushes to feat/tauri-v2 only (its sccache writers, #7682).
    assert.deepEqual(
      table('.github/workflows/desktop-tauri-ci.yml', ['pushFeat', ...Object.keys(others)]),
      { pushFeat: false, ...others }
    )
  })

  const group = (workflow, github) => {
    const expression = readFileSync(join(repo, workflow), 'utf8')
      .match(/^ {2}group: (.+)$/m)[1]
      .replaceAll('labels.*.name', 'labelNames')
      .replace(/\$\{\{(.+?)\}\}/g, (_, e) => `\${${e}}`)
    return runInNewContext(`\`${expression}\``, {
      github: {
        workflow: 'W',
        run_id: '1',
        base_ref: '',
        event: { pull_request: { labelNames: [] } },
        ...github
      },
      format: (f, ...args) => f.replace(/\{(\d+)\}/g, (_, i) => args[i]),
      contains: (list, item) => list.includes(item)
    })
  }

  it('isolates a main Cargo push from the following Electron-only push before path filtering', () => {
    const main = (run_id) =>
      group('.github/workflows/rust-ci.yml', { event_name: 'push', ref: 'refs/heads/main', run_id })
    assert.notEqual(main('bbbabc24e0'), main('a8ff776351'))
  })

  // Push A is the promoted full run; push B lands 2 minutes later. B joins A's group and waits as its
  // one pending run (a later push C replaces B, never A), so A is not cancelled; the schedule keeps
  // its own group (#7739).
  it('does not cancel a promoted push run for the next push', () => {
    for (const workflow of [
      '.github/workflows/rust-ci.yml',
      '.github/workflows/desktop-tauri-ci.yml'
    ]) {
      const push = (run_id) =>
        group(workflow, { event_name: 'push', ref: 'refs/heads/feat/tauri-v2', run_id })
      assert.equal(push('101'), push('102'), workflow)
      assert.notEqual(
        group(workflow, {
          event_name: 'schedule',
          ref: 'refs/heads/feat/tauri-v2',
          event: { schedule: '41 */6 * * *' }
        }),
        push('101')
      )
      assert.equal(cancels(workflow, events.pushFeat), false)
    }
  })
})

// Swatinem/rust-cache saves by default, and an entry saved on a PR's merge ref is scoped to that ref:
// no other run restores it, and its gigabytes evict the feat/tauri-v2 entries every run restores
// (#5321). So every rust-cache step turns saving off or ANDs the feat/tauri-v2 ref guard into save-if.
describe('ci rust-cache saves', () => {
  const guard = "github.ref == 'refs/heads/feat/tauri-v2'"

  // The top-level `&&` operands of a GitHub expression, or null when a top-level `||` can bypass them.
  function conjuncts(expression) {
    const parts = []
    let depth = 0
    let quoted = false
    let start = 0
    for (let i = 0; i < expression.length; i++) {
      const c = expression[i]
      if (c === "'") quoted = !quoted
      if (quoted) continue
      if (c === '(') depth++
      if (c === ')') depth--
      if (depth !== 0) continue
      const pair = expression.slice(i, i + 2)
      if (pair === '||') return null
      if (pair === '&&') {
        parts.push(expression.slice(start, i).trim())
        start = i + 2
      }
    }
    parts.push(expression.slice(start).trim())
    return parts
  }

  // Every rust-cache step under .github, as `path:line` and its save-if value (undefined when unset).
  function rustCacheSteps() {
    const files = readdirSync(join(repo, '.github/workflows'))
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => `.github/workflows/${name}`)
    for (const name of readdirSync(join(repo, '.github/actions'))) {
      const action = `.github/actions/${name}/action.yml`
      if (existsSync(join(repo, action))) files.push(action)
    }
    const steps = []
    for (const file of files) {
      const lines = readFileSync(join(repo, file), 'utf8').split('\n')
      lines.forEach((line, i) => {
        const uses = line.match(/^( *)(- )?uses: Swatinem\/rust-cache@/)
        if (!uses) return
        const indent = uses[1].length + (uses[2] ? 2 : 0)
        let saveIf
        for (let j = i + 1; j < lines.length; j++) {
          if (lines[j].trim() === '') continue
          if (lines[j].length - lines[j].trimStart().length < indent) break
          saveIf ??= lines[j].match(/^ *save-if: (.+)$/)?.[1]
        }
        steps.push({ at: `${file}:${i + 1}`, saveIf })
      })
    }
    return steps
  }

  it('saves only on feat/tauri-v2 or never', () => {
    const steps = rustCacheSteps()
    assert.ok(steps.length > 0)
    for (const { at, saveIf } of steps) {
      if (saveIf === 'false') continue
      const expression = saveIf?.match(/^\$\{\{(.+)\}\}$/)?.[1]
      assert.ok(conjuncts(expression ?? '')?.includes(guard), `${at}: save-if ${saveIf}`)
    }
  })
})

// The daily cache-warm run of rust-ci.yml, a warm dispatch and a push to feat/tauri-v2 that changes a
// cache-key input or finds an entry missing add the Linux `seams` leg and the Linux `app` test leg
// (#7682, #7683), with the steps a fast-tier PR gives them: the entry a warm leg saves is the one the
// PR's legs restore, and a leg with fewer steps would save an entry that lacks what the PR builds (an
// exact hit saves nothing). The app leg is the tests entry's writer and also builds the core and
// desktop groups (`fill`), so its entry serves all ten Linux test legs.
describe('ci tier cache-warm legs', () => {
  it('runs the warm legs on a scheduled SHA that already passed, and beside the full matrix otherwise', () => {
    const covered = scheduled(true)
    assert.equal(covered.post_merge, 'covered')
    assert.deepEqual(rustLegs(covered, true), warmed)
    assert.deepEqual(rustLegs(scheduled(false), true), [...scheduledRust, ...warmed])
  })

  it('gives each warm leg exactly the fast-tier PR leg it warms', () => {
    const shell = 'crates/memry-desktop-kernel/src/shell/paths.rs'
    const pr = {
      ...tier({ files: [shell], patches: {} }),
      event: 'pull_request',
      base: 'feat/tauri-v2',
      rust_windows: 'tests',
      rust_macos: 'tests',
      rust_budget: true
    }
    const prLegs = rustLegEntries(pr).filter((leg) => leg.os === 'ubuntu-22.04')
    const prLeg = (name) => prLegs.find((leg) => legName(leg) === name)
    const [seams, budget, app, ...others] = rustLegEntries(scheduled(true), true)
    // windows-2022 and macos-15: the PR's own seams leg and partition 1, marked `writer` (#7734).
    const all = rustLegEntries(pr)
    for (const { writer: otherWriter, ...leg } of others) {
      assert.equal(otherWriter, true)
      assert.deepEqual(
        leg,
        all.find((l) => legName(l) === legName(leg)),
        legName(leg)
      )
    }
    // The checks entry serves the harness leg too, so its writer runs the harness steps.
    const { writer: seamsWriter, harness, ...seamsLeg } = seams
    assert.equal(seamsWriter, true)
    assert.equal(harness, true)
    assert.deepEqual(seamsLeg, prLeg('ubuntu-22.04 seams'))
    const { writer: budgetWriter, ...budgetLeg } = budget
    assert.equal(budgetWriter, true)
    assert.deepEqual(budgetLeg, prLeg('ubuntu-22.04 budget'))
    const { writer, fill, ...appLeg } = app
    assert.equal(writer, true)
    assert.deepEqual(appLeg, prLeg('ubuntu-22.04 tests app 1/1'))
    // `fill`: every other group's packages and features, as their PR legs run them.
    const groups = prLegs.filter((leg) => leg.group && leg.group !== 'app')
    assert.deepEqual(fill, [
      ...new Set(groups.map((leg) => `${leg.packages} --features ${leg.features}`))
    ])
  })

  it('adds nothing to a run that is not the warm run', () => {
    assert.deepEqual(rustLegs(scheduled(true)), [])
    assert.deepEqual(rustLegs(scheduled(false)), scheduledRust)
  })

  it('names a cron that rust-ci.yml schedules', () => {
    const text = readFileSync(join(repo, '.github/workflows/rust-ci.yml'), 'utf8')
    const crons = [...text.matchAll(/- cron: '([^']+)'/g)].map((m) => m[1])
    const named = [...text.matchAll(/github\.event\.schedule == '([^']+)'/g)].map((m) => m[1])
    assert.ok(named.length >= 2, 'the plan job and the concurrency group both name the warm cron')
    assert.equal(new Set(named).size, 1)
    assert.ok(crons.includes(named[0]), `${named[0]} is not in ${crons}`)
    assert.ok(crons.length >= 2, 'the warm cron is not the 6-hourly one')
  })
})

describe('tauri e2e split', () => {
  const shell = 'crates/memry-desktop-kernel/src/shell/paths.rs'
  const key = (b) => `${b.platform} ${b.variant}`
  const tiers = {
    'full-ci PR': [tier({ labels: 'full-ci', files: [shell], patches: {} })],
    schedule: [scheduled()],
    'main push': [
      tier({ event: 'push', ref: 'refs/heads/main', base: '', listed: false, files: [] })
    ]
  }

  for (const [name, [out]] of Object.entries(tiers)) {
    it(`puts every leg of a ${name} in build or per-OS e2e_build once, and runs each shard and multi once`, () => {
      const matrix = tauriMatrix(out)
      const split = tauriSplit(matrix)
      const byName = (a, b) => a.localeCompare(b)
      const planned = [...new Set(JSON.parse(matrix).include.map(key))].toSorted(byName)
      const e2eBuilds = [
        ...split.e2e_build_linux.include,
        ...split.e2e_build_windows.include,
        ...split.e2e_build_windows_arm64.include,
        ...split.e2e_build_macos.include
      ]
      const e2eRuns = [
        ...split.e2e_linux.include,
        ...split.e2e_windows.include,
        ...split.e2e_windows_arm64.include,
        ...split.e2e_macos.include
      ]
      const built = [...split.build.include, ...e2eBuilds].map(key).toSorted(byName)
      assert.deepEqual(built, planned)
      assert.ok(
        split.build.include.every(
          (b) => b.shard === undefined && b.shards === undefined && b.multi === undefined
        )
      )
      assert.equal(split.e2e_linux_any, true)
      assert.equal(split.e2e_windows_any, true)
      // Every full tier shards windows-arm64 and Apple Silicon.
      assert.equal(split.e2e_windows_arm64_any, true)
      assert.equal(split.e2e_build_windows_arm64.include.length, 1)
      assert.equal(split.e2e_macos_any, true)
      assert.equal(split.e2e_build_macos.include.length, 1)
      for (const b of e2eBuilds) {
        assert.equal(b.shard, undefined)
        const platformLegs = e2eRuns.filter((e) => e.platform === b.platform)
        const shards = platformLegs.filter((e) => e.shard !== undefined)
        const multis = platformLegs.filter((e) => e.multi !== undefined)
        assert.deepEqual(
          shards.map((e) => e.shard),
          Array.from({ length: b.shards }, (_, i) => i + 1)
        )
        assert.ok(multis.length >= 1)
        assert.deepEqual(
          multis.map((e) => e.multi),
          Array.from({ length: multis.length }, (_, i) => i + 1)
        )
        assert.ok(multis.every((e) => e.multis === multis.length))
        assert.ok(shards.every((e) => e.multis === undefined))
        assert.equal(b.multis, undefined)
        assert.ok(platformLegs.every((e) => e.shards === b.shards && e.variant === 'e2e'))
      }
    })
  }

  it('splits linux-x64 and windows-x64 into independent e2e build/run chains', () => {
    const linuxE2e = {
      platform: 'linux-x64',
      os: 'ubuntu-22.04',
      variant: 'e2e',
      shards: 1,
      shard: 1
    }
    const linuxMulti = {
      platform: 'linux-x64',
      os: 'ubuntu-22.04',
      variant: 'e2e',
      shards: 1,
      multis: 1,
      multi: 1
    }
    const split = tauriSplit(
      JSON.stringify({
        include: [{ platform: 'linux-x64', variant: 'debug' }, linuxE2e, linuxMulti]
      })
    )
    assert.deepEqual(split.build.include, [{ platform: 'linux-x64', variant: 'debug' }])
    assert.deepEqual(split.e2e_build_linux.include, [
      { platform: 'linux-x64', os: 'ubuntu-22.04', variant: 'e2e', shards: 1 }
    ])
    assert.deepEqual(split.e2e_linux.include, [linuxE2e, linuxMulti])
    assert.equal(split.e2e_linux_any, true)
    assert.deepEqual(split.e2e_build_windows.include, [])
    assert.deepEqual(split.e2e_windows.include, [])
    assert.equal(split.e2e_windows_any, false)
    assert.deepEqual(split.e2e_build_windows_arm64.include, [])
    assert.deepEqual(split.e2e_windows_arm64.include, [])
    assert.equal(split.e2e_windows_arm64_any, false)
    assert.deepEqual(split.e2e_build_macos.include, [])
    assert.deepEqual(split.e2e_macos.include, [])
    assert.equal(split.e2e_macos_any, false)
  })

  it('builds the macos-arm64 e2e app once in e2e_build_macos and runs its shards in e2e_macos', () => {
    const out = tier({ labels: 'full-ci', files: [shell], patches: {} })
    const split = tauriSplit(tauriMatrix(out))
    const mac = { platform: 'macos-arm64', os: 'macos-15', triple: 'aarch64-apple-darwin' }
    assert.deepEqual(split.e2e_build_macos.include, [{ ...mac, variant: 'e2e', shards: 8 }])
    assert.deepEqual(split.e2e_macos.include, [
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((shard) => ({ ...mac, variant: 'e2e', shards: 8, shard })),
      ...[1, 2, 3, 4].map((multi) => ({ ...mac, variant: 'e2e', shards: 8, multis: 4, multi }))
    ])
    assert.equal(split.e2e_macos_any, true)
    assert.deepEqual(
      split.build.include.filter((b) => b.platform === 'macos-arm64'),
      [{ ...mac, variant: 'debug' }]
    )
  })

  it('builds the windows-arm64 e2e app once in e2e_build_windows_arm64 and runs its 8 shards in e2e_windows_arm64', () => {
    const out = tier({ labels: 'full-ci', files: [shell], patches: {} })
    const split = tauriSplit(tauriMatrix(out))
    const arm = {
      platform: 'windows-arm64',
      os: 'windows-11-arm',
      triple: 'aarch64-pc-windows-msvc'
    }
    assert.deepEqual(split.e2e_build_windows_arm64.include, [{ ...arm, variant: 'e2e', shards: 8 }])
    assert.deepEqual(split.e2e_windows_arm64.include, [
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((shard) => ({ ...arm, variant: 'e2e', shards: 8, shard })),
      { ...arm, variant: 'e2e', shards: 8, multis: 1, multi: 1 }
    ])
    assert.equal(split.e2e_windows_arm64_any, true)
    assert.deepEqual(
      split.build.include.filter((b) => b.platform === 'windows-arm64'),
      [{ ...arm, variant: 'debug' }]
    )
    assert.ok(split.e2e_windows.include.every((b) => b.platform === 'windows-x64'))
  })

  it('has no e2e leg when nothing is sharded', () => {
    const split = tauriSplit(
      JSON.stringify({ include: [{ platform: 'windows-arm64', variant: 'e2e' }] })
    )
    assert.deepEqual(split.e2e_build_linux.include, [])
    assert.deepEqual(split.e2e_linux.include, [])
    assert.equal(split.e2e_linux_any, false)
    assert.deepEqual(split.e2e_build_windows.include, [])
    assert.deepEqual(split.e2e_windows.include, [])
    assert.equal(split.e2e_windows_any, false)
    assert.deepEqual(split.e2e_build_windows_arm64.include, [])
    assert.deepEqual(split.e2e_windows_arm64.include, [])
    assert.equal(split.e2e_windows_arm64_any, false)
    assert.deepEqual(split.e2e_build_macos.include, [])
    assert.deepEqual(split.e2e_macos.include, [])
    assert.equal(split.e2e_macos_any, false)
  })

  // The gate's rule for e2e-build and its e2e shards (e2e-gate.sh).
  const gate = (build, specs) =>
    spawnSync('bash', [join(tierDir, 'e2e-gate.sh'), build, specs], { encoding: 'utf8' }).status
  for (const [build, specs, status] of [
    ['skipped', 'skipped', 0],
    ['success', 'success', 0],
    ['success', 'skipped', 1],
    ['success', 'cancelled', 1],
    ['success', 'failure', 1],
    ['failure', 'skipped', 1],
    ['cancelled', 'skipped', 1]
  ]) {
    it(`gate: e2e-build ${build}, e2e ${specs} ${status ? 'fails' : 'passes'}`, () => {
      assert.equal(gate(build, specs), status)
    })
  }
})

// The i18n check reads source outside the Electron app (#6707: a Tauri renderer diff dropped a key's
// last caller, Desktop CI skipped it as electron=false, and feat/tauri-v2 went red on the next
// Electron diff). Every file the check reads must start a Static checks job that runs it.
describe('ci tier runs the i18n check for every diff that can change its result', () => {
  const check = 'node apps/desktop/scripts/i18n/check.mjs --max-todo 0'
  const checkTest = 'node --test apps/desktop/scripts/i18n/check.test.mjs'
  const job = (file, start, end) => {
    const text = readFileSync(join(repo, file), 'utf8')
    return {
      text,
      steps: text.slice(text.indexOf(`\n  ${start}:\n`), text.indexOf(`\n  ${end}:\n`))
    }
  }
  const tauri = job('.github/workflows/desktop-tauri-ci.yml', 'static', 'renderer-tests')
  const electron = job('.github/workflows/desktop-ci.yml', 'static', 'unit')
  const tauriInclude = tauri.text.match(/include: '([^']+)'/)[1]
  const scanSource = readFileSync(join(repo, 'apps/desktop/scripts/i18n/scan-source.mjs'), 'utf8')
  const scanRoots = [
    ...scanSource
      .match(/const DEFAULT_SCAN_PATHS = \[([\s\S]*?)\n\]/)[1]
      .replace(/\/\/.*$/gm, '')
      .matchAll(/'([^']+)'/g)
  ].map(([, root]) => root)

  // Desktop CI's Static checks run when the tier says `electron`; Desktop Tauri CI's when its
  // paths gate fires (true on every non-PR event, the schedule included).
  function runsI18nCheck(files) {
    const pr = tier({ files, patches: {} })
    const schedule = tier({
      event: 'schedule',
      ref: 'refs/heads/feat/tauri-v2',
      base: '',
      files,
      listed: false
    })
    const desktop = electron.steps.includes(check)
    const desktopTauri =
      tauri.steps.includes(check) &&
      tauri.steps.includes(checkTest) &&
      pathsChanged(files, tauriInclude) === 'true'
    return {
      pr: (pr.electron && desktop) || desktopTauri,
      schedule: (schedule.electron && desktop) || desktopTauri
    }
  }

  it('runs it for a #6707-shaped diff (Tauri renderer and i18n strings only)', () => {
    const renderer = [
      'apps/desktop-tauri/src/renderer/src/components/note/backlinks/index.ts',
      'apps/desktop-tauri/src/renderer/src/components/note/backlinks/types.ts',
      'apps/desktop-tauri/src/renderer/src/lib/task-utils/task-view-helpers.ts'
    ]
    assert.equal(tier({ files: renderer, patches: {} }).electron, false)
    assert.deepEqual(runsI18nCheck(renderer), { pr: true, schedule: true })
    const withStrings = [...renderer, 'packages/i18n/src/locales/en/notes.json']
    assert.deepEqual(runsI18nCheck(withStrings), { pr: true, schedule: true })
  })

  it('runs it for a change under every root the check reads', () => {
    assert.ok(scanRoots.includes('apps/desktop-tauri/src/renderer/src'), scanRoots.join(','))
    const files = [
      ...scanRoots.map((root) => (/\.[a-z]+$/.test(root) ? root : `${root}/x.ts`)),
      'packages/i18n/src/shared/config.ts',
      'packages/i18n/src/locales/de/common.json',
      'apps/desktop/scripts/i18n/scan-source.mjs'
    ]
    for (const file of files)
      assert.deepEqual(runsI18nCheck([file]), { pr: true, schedule: true }, file)
  })
})
