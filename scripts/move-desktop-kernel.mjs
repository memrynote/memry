#!/usr/bin/env node
/**
 * Moves the kernel of memry-desktop into its own crate, `crates/memry-desktop-kernel` (#7714; plan
 * in #7684, section 4, cut 1). The kernel modules are the `KERNEL` list of
 * `crates/memry-desktop/tests/kernel_boundary.rs`, which never name a feature module, so they move
 * by `git mv` alone: memry-desktop's `lib.rs` re-exports them and every `crate::<kernel module>`
 * and `memry_desktop::<kernel module>` path keeps resolving.
 *
 * 20-60 PRs a day touch memry-desktop, so the move is never a hand-made branch: run this on a fresh
 * `origin/feat/tauri-v2` in a worktree, check it, and merge the result in the same hour. Every step
 * converges, so a second run on the committed move changes nothing. A step whose anchor is gone
 * stops the run with the file and the text it looked for: update the step, never the output.
 *
 * Usage: node scripts/move-desktop-kernel.mjs [--root <worktree>], in a worktree with
 * `pnpm install` done (it runs oxfmt). It moves the files, widens the kernel items the features
 * use (`widenPrivate`, which runs `cargo check -p memry-desktop` until no privacy error is left),
 * then formats what it touched with `cargo fmt` and oxfmt. It refuses a main checkout, a path below
 * the worktree root and a tree with uncommitted changes.
 *
 * Tests: `node --test scripts/move-desktop-kernel.test.mjs` (pure, in CI) and, by hand after every
 * change to this script, `node --test scripts/move-desktop-kernel.e2e.mjs`, which runs the move on
 * a scratch worktree of HEAD. It stays out of CI because its anchors name text other PRs edit.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, posix, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const CRATE = 'memry-desktop-kernel'
const LIB_NAME = 'memry_desktop_kernel'
const DESKTOP = 'crates/memry-desktop'
const KERNEL = `crates/${CRATE}`
const GUARD = `${DESKTOP}/tests/kernel_boundary.rs`
// This script and its test name the old paths as data: the rewrites leave them alone.
const SELF = new Set([
  'scripts/move-desktop-kernel.mjs',
  'scripts/move-desktop-kernel.test.mjs',
  'scripts/move-desktop-kernel.e2e.mjs'
])

/** The kernel modules: the `KERNEL` list of the guard test, the one record of the kernel. */
export function kernelModules(root) {
  const list = read(root, GUARD).match(/const KERNEL: &\[&str\] = &\[([^\]]*)\];/)
  if (!list) throw new Error(`${GUARD}: no \`const KERNEL\` list`)
  return [...list[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1])
}

/** Runs the whole move in the worktree at `root`. Returns the paths it renamed and edited. */
export function moveKernel(root) {
  const git = (...args) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 256 << 20 })
  const [top, gitDir, commonDir] = git(
    'rev-parse',
    '--path-format=absolute',
    '--show-toplevel',
    '--git-dir',
    '--git-common-dir'
  )
    .trim()
    .split('\n')
    .map((path) => realpathSync(path))
  if (realpathSync(root) !== top) {
    throw new Error(`${root} is not the top of its worktree (${top}): pass the worktree root`)
  }
  if (gitDir === commonDir) {
    throw new Error(`${root} is a main checkout: run the move in a worktree (AGENTS.md, Git)`)
  }
  // The move commit holds the move alone: a stray edit would ride along in 750 files.
  if (git('status', '--porcelain').trim()) {
    throw new Error(`${root} has uncommitted changes: run the move on a clean worktree`)
  }
  const modules = kernelModules(root)
  const edited = new Set()
  const write = (path, text) => {
    if (existsSync(join(root, path)) && read(root, path) === text) return
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
    edited.add(path)
  }
  const desktopLib = read(root, `${DESKTOP}/src/lib.rs`)
  const kernelLibPath = `${KERNEL}/src/lib.rs`
  const kernelLib = existsSync(join(root, kernelLibPath)) ? read(root, kernelLibPath) : ''

  // 1. Renames: each kernel module, and the proptest seeds its tests replay
  //    (`proptest-regressions/<path under src>.txt`, beside the crate root).
  const renamed = []
  const lower = new Map()
  for (const mod of modules) {
    const own = [`src/${mod}.rs`, `src/${mod}`, `proptest-regressions/${mod}.txt`]
      .concat(`proptest-regressions/${mod}`)
      .filter((path) => existsSync(join(root, DESKTOP, path)))
    for (const path of own) {
      mkdirSync(dirname(join(root, KERNEL, path)), { recursive: true })
      git('mv', `${DESKTOP}/${path}`, `${KERNEL}/${path}`)
      renamed.push(`${KERNEL}/${path}`)
    }
    if (own.some((path) => path.startsWith('src/'))) continue
    if (['.rs', ''].some((ext) => existsSync(join(root, KERNEL, `src/${mod}${ext}`)))) continue
    // A kernel module that already lives in a lower crate (memry-web's `web` and `uri`): the
    // kernel re-exports it as memry-desktop did, so kernel files keep their `crate::` paths.
    const use = reexportOf(desktopLib, mod) ?? reexportOf(kernelLib, mod)
    if (!use) throw new Error(`kernel module \`${mod}\`: no file in ${DESKTOP}/src or re-export`)
    lower.set(use.text, use)
  }

  // 2. Paths that reach out of a moved file (`include_bytes!("../../resources/…")`) still name
  //    the file they named before the move.
  for (const file of rustFiles(join(root, KERNEL, 'src'))) {
    const text = readFileSync(file, 'utf8')
    const next = text.replace(/(include(?:_str|_bytes)?!\(\s*")([^"]+)"/g, (all, head, lit) => {
      if (lit.startsWith('/') || existsSync(resolve(dirname(file), lit))) return all
      const before = resolve(dirname(file.replace(join(root, KERNEL), join(root, DESKTOP))), lit)
      if (!existsSync(before)) throw new Error(`${relative(root, file)}: ${lit} not found`)
      return `${head}${relative(dirname(file), before).split('\\').join('/')}"`
    })
    write(relative(root, file), next)
  }

  // 3. The new crate: its manifest, built from memry-desktop's, and its root.
  if (!existsSync(join(root, KERNEL, 'Cargo.toml'))) {
    write(`${KERNEL}/Cargo.toml`, kernelManifest(read(root, `${DESKTOP}/Cargo.toml`)))
  }
  // Every lower-crate re-export of memry-desktop (#7710's `pub use memry_web::{uri, web};`) is
  // the kernel's too, since kernel files name those modules through `crate::`.
  const lowerUses = [desktopLib, kernelLib].flatMap((text) =>
    reexports(text).filter((u) => u.crate !== LIB_NAME)
  )
  const lowerText = [...new Set(lowerUses.map((u) => u.text))].toSorted((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  )
  const own = modules.filter((mod) => !lowerUses.some((u) => u.names.includes(mod)))
  write(
    kernelLibPath,
    [
      '//! The kernel of the desktop services: the storage layer (vault, notes, session, sync, shell,',
      '//! …) every app feature stands on. It never names a feature module; memry-desktop holds the',
      '//! features and re-exports every module here, so `memry_desktop::<module>` paths resolve.',
      '',
      ...own.map((mod) => `pub mod ${mod};`),
      ...(lowerText.length ? ['', ...lowerText] : []),
      ''
    ].join('\n')
  )

  // 4. memry-desktop: the kernel modules leave `lib.rs` for one re-export, and its manifest
  //    depends on the kernel and passes each feature on.
  let lib = desktopLib
  for (const mod of modules) {
    const decl = new RegExp(`^((?:#\\[[^\\n]*\\]\\n)*)(?:pub(?:\\([^)]*\\))? )?mod ${mod};\\n`, 'm')
    const found = lib.match(decl)
    if (found?.[1]) throw new Error(`${DESKTOP}/src/lib.rs: \`mod ${mod}\` has attributes`)
    lib = lib.replace(decl, '')
  }
  for (const text of lower.keys())
    lib = lib.replace(new RegExp(`(?:^//[^\\n]*\\n)*${esc(text)}\\n`, 'm'), '')
  const kernelUse = reexportStatement(
    LIB_NAME,
    modules.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  )
  lib = lib.replace(new RegExp(`(?:^//[^\\n]*\\n)*^pub use ${LIB_NAME}::\\{[^}]*\\};\\n`, 'm'), '')
  lib = `${lib.trimEnd()}\n\n// The kernel lives in its own crate (#7714); every \`crate::<kernel module>\` and\n// \`memry_desktop::<kernel module>\` path resolves through this re-export.\n${kernelUse}\n`
  write(`${DESKTOP}/src/lib.rs`, lib.replace(/\n{3,}/g, '\n\n'))
  write(`${DESKTOP}/Cargo.toml`, desktopManifest(read(root, `${DESKTOP}/Cargo.toml`)))

  // 5. The workspace and its lockfile.
  patch(
    root,
    write,
    'crates/Cargo.toml',
    '    "memry-desktop",\n',
    `    "memry-desktop",\n    "${CRATE}",\n`
  )
  write('crates/Cargo.lock', lockfile(read(root, 'crates/Cargo.lock')))

  // 6. Every other file that names the kernel's paths or memry-desktop's package list.
  const tracked = git('ls-files', '-z').split('\0').filter(Boolean)
  for (const path of tracked) {
    if (path === 'crates/Cargo.lock' || SELF.has(path) || !existsSync(join(root, path))) continue
    if (statSync(join(root, path)).size > 4 << 20) continue
    const text = readFileSync(join(root, path), 'utf8')
    if (text.includes('\0')) continue
    write(path, rewriteReferences(text, modules))
  }
  for (const [path, from, to] of ANCHORED) patch(root, write, path, from, to)
  write(GUARD, guardAfterMove(read(root, GUARD)))

  return { renamed, edited: [...edited].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)) }
}

/**
 * Widens the kernel items memry-desktop's features use from `pub(crate)` to `pub`, which the move
 * needs and nothing else does: rustc names each one (E0603, E0616, E0624), so the set is exact and
 * follows the code. Checks every target with every feature; repeats until the check has no privacy
 * error, since a widened item can expose the next. Returns the widened lines, `path:line`.
 */
export function widenPrivate(root) {
  const widened = []
  for (let round = 0; round < 8; round++) {
    const check = spawnSync(
      'cargo',
      [
        'check',
        '-p',
        'memry-desktop',
        '--all-targets',
        '--all-features',
        '--message-format',
        'json'
      ],
      {
        cwd: join(root, 'crates'),
        encoding: 'utf8',
        maxBuffer: 256 << 20
      }
    )
    const messages = check.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    const diagnostics = messages
      .filter((m) => m.reason === 'compiler-message')
      .map((m) => m.message)
    const privacy = diagnostics.filter((d) => ['E0603', 'E0616', 'E0624'].includes(d.code?.code))
    const sites = new Set()
    // `pub use m::x` of a `pub(crate)` item: the item, in the module the path names.
    for (const d of diagnostics.filter((diag) => diag.code?.code === 'E0364')) {
      const span = d.spans.find((s) => s.is_primary)
      sites.add(reexportedSite(root, `crates/${span.file_name}`, span.text[0].text, d.message))
    }
    for (const d of privacy) {
      const spans = [
        ...d.spans,
        ...d.children.flatMap((c) => c.spans.map((s) => ({ ...s, label: c.message })))
      ]
      const def = spans.find(
        (s) => /defined here/.test(s.label ?? '') && s.file_name.startsWith(`${CRATE}/`)
      )
      sites.add(def ? `crates/${def.file_name}:${def.line_start}` : fieldSite(root, d.message))
    }
    if (!sites.size) {
      const errors = diagnostics.filter((d) => d.level === 'error')
      if (errors.length || check.status !== 0) {
        throw new Error(
          `cargo check -p memry-desktop fails:\n${errors.map((d) => d.rendered).join('\n') || check.stderr}`
        )
      }
      return widened
    }
    for (const site of sites) {
      const [path, line] = site.split(':')
      const lines = readFileSync(join(root, path), 'utf8').split('\n')
      if (!lines[line - 1].includes('pub(crate) '))
        throw new Error(`${site}: no \`pub(crate)\` to widen: ${lines[line - 1]}`)
      lines[line - 1] = lines[line - 1].replace('pub(crate) ', 'pub ')
      writeFileSync(join(root, path), lines.join('\n'))
      widened.push(`${site} ${lines[line - 1].trim()}`)
    }
  }
  throw new Error('the privacy errors did not converge in 8 rounds')
}

/** The definition line of the item a `pub use <path>::{…}` line re-exports (E0364). */
function reexportedSite(root, file, line, message) {
  const name = message.match(/^`(\w+)` is only public within the crate/)?.[1]
  const path = line
    .match(/pub use ((?:\w+::)*)/)?.[1]
    .split('::')
    .filter(Boolean)
  if (!name || !path) throw new Error(`${file}: cannot follow the re-export in: ${line.trim()}`)
  let dir = /(?:mod|lib)\.rs$/.test(file) ? dirname(file) : file.replace(/\.rs$/, '')
  let module = null
  for (const segment of path) {
    if (segment === 'crate') dir = `${KERNEL}/src`
    else if (segment === 'super') dir = dirname(dir)
    else if (segment !== 'self') {
      module = [`${dir}/${segment}.rs`, `${dir}/${segment}/mod.rs`].find((p) =>
        existsSync(join(root, p))
      )
      dir = `${dir}/${segment}`
    }
  }
  module ??= file
  const lines = readFileSync(join(root, module), 'utf8').split('\n')
  const decl = new RegExp(
    `^\\s*pub\\(crate\\) (?:(?:async|const|unsafe) )*(?:(?:fn|struct|enum|const|static|type|trait|mod) ${name}\\b|use .*\\b${name}\\b)`
  )
  const at = lines.findIndex((l) => decl.test(l))
  if (at < 0) throw new Error(`${module}: no \`pub(crate)\` item \`${name}\``)
  return `${module}:${at + 1}`
}

/** The line of a `pub(crate)` field rustc reports as private (E0616 points only at the use). */
function fieldSite(root, message) {
  const [, field, struct] =
    message.match(/^field `(\w+)` of struct `(?:\w+::)*(\w+)` is private/) ?? []
  if (!field) throw new Error(`no definition site in: ${message}`)
  for (const file of rustFiles(join(root, KERNEL, 'src'))) {
    const text = readFileSync(file, 'utf8')
    const at = text.search(new RegExp(`\\bstruct ${struct}\\b[^;{]*\\{`))
    if (at < 0) continue
    const body = text.slice(at, text.indexOf('\n}', at))
    const offset = body.search(new RegExp(`\\bpub\\(crate\\) ${field}:`))
    if (offset >= 0)
      return `${relative(root, file)}:${text.slice(0, at + offset).split('\n').length}`
  }
  throw new Error(`no \`pub(crate) ${field}\` in a kernel \`struct ${struct}\``)
}

/** Kernel paths, multi-package `-p` lists, path alternations and root lists in any text file. */
export function rewriteReferences(text, modules) {
  const mods = modules.toSorted((a, b) => b.length - a.length).join('|')
  return (
    text
      .replace(new RegExp(`memry-desktop/src/(${mods})(?![A-Za-z0-9_])`, 'g'), `${CRATE}/src/$1`)
      .replace(
        /^([ \t]*)(.*?)(['"])crates\/memry-desktop\/src\3/gm,
        (all, indent, before, q, at, whole) => {
          const after = whole.slice(at + all.length)
          // Only an entry of a list of roots: followed by another entry, the list's end, or a line end.
          const listed =
            /^(?:,\s*['"]|,?\s*\])/.test(after) || (before.trim() === '' && after.startsWith(',\n'))
          if (!listed || after.match(/^,\s*(['"])(.*?)\1/)?.[2] === `${KERNEL}/src`) {
            return all
          }
          const kernel = `${q}${KERNEL}/src${q}`
          // One root per line stays one per line (rustfmt's layout); an inline list stays inline.
          return before.trim() === '' && after.startsWith(',\n')
            ? `${all},\n${indent}${kernel}`
            : `${all}, ${kernel}`
        }
      )
      .replace(
        /crates\/memry-desktop\/\|(?!crates\/memry-desktop-kernel\/)/g,
        `crates/memry-desktop/|${KERNEL}/|`
      )
      .replace(/^.*-p memry-desktop -p .*$/gm, (line) =>
        line.includes(`-p ${CRATE}`)
          ? line
          : line.replace('-p memry-desktop -p', `-p memry-desktop -p ${CRATE} -p`)
      )
      // A tracing target is the module path, so an event a kernel module logs comes from
      // `memry_desktop_kernel::…`: tests that wait for one name it by that string.
      .replace(new RegExp(`"memry_desktop::(${mods})(?=::|")`, 'g'), `"${LIB_NAME}::$1`)
      .replaceAll(
        'cargo test -p memry-desktop --release writeback_perf',
        `cargo test -p ${CRATE} --release writeback_perf`
      )
  )
}

/**
 * The guard after the move: memry-desktop's `lib.rs` declares the features, the kernel's declares
 * the kernel, and the kernel files the scan reads are the kernel crate's. The crate boundary now
 * keeps the kernel from naming a feature, so the scan only restates what rustc enforces.
 */
export function guardAfterMove(text) {
  const kernelSrc = `fn kernel_src() -> PathBuf {\n    Path::new(env!("CARGO_MANIFEST_DIR")).join("../${CRATE}/src")\n}\n`
  if (text.includes(kernelSrc)) return text
  const anchor = (before, after) => {
    if (!text.includes(before)) throw new Error(`${GUARD}: anchor gone:\n  ${before}`)
    text = text.replace(before, after)
  }
  anchor(
    'fn src() -> PathBuf {\n    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")\n}\n',
    `fn src() -> PathBuf {\n    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")\n}\n\n/// The kernel's sources: its own crate since #7714.\n${kernelSrc}`
  )
  anchor(
    `    let lib = fs::read_to_string(src().join("lib.rs")).unwrap();
    let mut declared = declared_modules(&lib);
    declared.sort_unstable();
    let mut listed: Vec<&str> = KERNEL.iter().chain(FEATURES).copied().collect();
    listed.sort_unstable();
    assert_eq!(
        declared, listed,
        "src/lib.rs and the KERNEL / FEATURES lists of tests/kernel_boundary.rs differ: put each \\
         top-level module in exactly one list"
    );
`,
    `    for (root, list) in [(src(), FEATURES), (kernel_src(), KERNEL)] {
        let lib = fs::read_to_string(root.join("lib.rs")).unwrap();
        let mut declared = declared_modules(&lib);
        declared.sort_unstable();
        let mut listed = list.to_vec();
        listed.sort_unstable();
        assert_eq!(
            declared,
            listed,
            "{}/lib.rs and its list in tests/kernel_boundary.rs differ: memry-desktop declares the \\
             FEATURES, ${CRATE} the KERNEL; put each top-level module in exactly one list",
            root.display()
        );
    }
`
  )
  const start = text.indexOf('fn no_kernel_module_references_a_feature_module() {')
  const end = text.indexOf('\n}\n', start)
  if (start < 0 || end < 0) throw new Error(`${GUARD}: no kernel scan test`)
  return (
    text.slice(0, start) +
    text.slice(start, end).replaceAll('src()', 'kernel_src()') +
    text.slice(end)
  )
}

/**
 * Edits that need to know which side of the cut a path is on, or the shape of one file. Each is
 * `[path, before, after]`, every `before` in the file replaced; a run where neither text is there
 * stops (the file moved on: update).
 */
const ANCHORED = [
  // Host cargo check sees only one of these two definitions.
  ...[
    '#[cfg(unix)]\npub(crate) fn sync_dir(dir: &Path)',
    '#[cfg(windows)]\npub(crate) fn sync_dir(_dir: &Path)'
  ].map((signature) => [
    `${KERNEL}/src/vault/fs_atomic.rs`,
    signature,
    signature.replace('pub(crate)', 'pub')
  ]),
  [
    `${DESKTOP}/build.rs`,
    'cargo:rerun-if-changed=build.rs',
    'cargo:rerun-if-changed=../memry-desktop/build.rs'
  ],
  [
    'apps/docs/src/architecture/crdt.md',
    'Paths under `vault/`, `editor/` and `locks/` are in `crates/memry-desktop/src/`',
    'Paths under `vault/`, `editor/` and `locks/` are in `crates/memry-desktop-kernel/src/`'
  ],
  [
    'apps/docs/src/architecture/crdt.md',
    'crates/memry-desktop/src/\n├─ editor/',
    `${KERNEL}/src/\n├─ editor/`
  ],
  [
    'apps/docs/src/architecture/cryptography.md',
    'crates/memry-desktop/src/\n├─ seams/secure_store/',
    `${KERNEL}/src/\n├─ seams/secure_store/`
  ],
  [
    'apps/docs/src/architecture/cryptography.md',
    '├─ session/at_rest_key.rs\n└─ account/keys.rs',
    '└─ session/at_rest_key.rs\n\ncrates/memry-desktop/src/\n└─ account/keys.rs'
  ],
  // Scans that read "every Rust file of the crate" read both crates now.
  [
    `${KERNEL}/src/vault/consumer/tests/lane.rs`,
    'for root in [crate_src, app_src]',
    'for root in [crate_src.join("../../memry-desktop/src"), crate_src, app_src]'
  ],
  [
    `${KERNEL}/src/sync/mod.rs`,
    'rust_files(&root.join("src"), &mut files);\n',
    'rust_files(&root.join("src"), &mut files);\n        rust_files(&root.join("../memry-desktop/src"), &mut files);\n'
  ],
  // The generated menu table is in the kernel (`shell`); the OCR language table stays.
  [
    'scripts/check-staged-ipc.mjs',
    'crates\\/memry-desktop\\/src\\/(shell\\/menu_table|services\\/ocr_languages\\/data)\\.generated\\.rs$',
    'crates\\/memry-desktop-kernel\\/src\\/shell\\/menu_table\\.generated\\.rs$|crates\\/memry-desktop\\/src\\/services\\/ocr_languages\\/data\\.generated\\.rs$'
  ],
  // The calendar budget's inputs: `calendar` is a feature; `session`, `settings`, `notes` are kernel.
  [
    '.github/actions/ci-tier/tier.sh',
    'crates/memry-desktop/(src/(calendar|session|settings)(/|\\.rs$)|src/notes/property_definitions|Cargo\\.toml$)',
    'crates/memry-desktop/(src/calendar(/|\\.rs$)|Cargo\\.toml$)|crates/memry-desktop-kernel/(src/(session|settings)(/|\\.rs$)|src/notes/property_definitions|Cargo\\.toml$)'
  ],
  [
    'scripts/check-line-ceilings.mjs',
    "  { dir: 'crates/memry-desktop/src', extension: '.rs', max: 600, recursive: true },\n",
    `  { dir: 'crates/memry-desktop/src', extension: '.rs', max: 600, recursive: true },\n  { dir: '${KERNEL}/src', extension: '.rs', max: 600, recursive: true },\n`
  ],
  ['scripts/check-quarantine.mjs', "  'memry-desktop',\n", `  'memry-desktop',\n  '${CRATE}',\n`],
  [
    'crates/.config/quarantine.toml',
    '(memry-core, memry-desktop,',
    `(memry-core, memry-desktop, ${CRATE},`
  ],
  // The Linux `desktop` test group (#7742) runs the kernel's tests too, with the same features:
  // the group definition, rust-ci.yml's fallback copy of it (every slice), and its docs.
  ['.github/actions/ci-tier/rust-legs.jq', '"-p memry-desktop"', `"-p memry-desktop -p ${CRATE}"`],
  [
    'scripts/ci-tier.test.mjs',
    "      'memry-desktop',\n      'memry-media',",
    `      'memry-desktop',\n      '${CRATE}',\n      'memry-media',`
  ],
  [
    'scripts/local-build-timing.test.mjs',
    'find memry-desktop memry-core -name',
    `find ${CRATE} memry-core -name`
  ],
  ['.github/workflows/rust-ci.yml', '"-p memry-desktop"', `"-p memry-desktop -p ${CRATE}"`],
  [
    'apps/docs/src/contribute/testing.md',
    'over `memry-core`, `memry-desktop`, `memry-media`,',
    `over \`memry-core\`, \`memry-desktop\`, \`${CRATE}\`, \`memry-media\`,`
  ],
  [
    'apps/docs/src/contribute/testing.md',
    'desktop (`memry-desktop`, in eight slices)',
    `desktop (\`memry-desktop\` and \`${CRATE}\`, in eight slices)`
  ],
  [
    'apps/docs/src/contribute/testing.md',
    'Rust file under `crates/memry-desktop/src` or ',
    `Rust file under \`crates/memry-desktop/src\`, \`${KERNEL}/src\` or `
  ],
  [
    'crates/AGENTS.md',
    'CI runs memry-core, memry-desktop,',
    `CI runs memry-core, memry-desktop, ${CRATE},`
  ],
  [
    'crates/AGENTS.md',
    '- `memry-desktop` and `memry-ml` never depend on `tauri`.',
    `- \`memry-desktop\`, \`${CRATE}\` and \`memry-ml\` never depend on \`tauri\`.`
  ],
  [
    'crates/AGENTS.md',
    '`memry-desktop` holds desktop-only services and has no tauri dependency;',
    `\`memry-desktop\` holds desktop-only services and has no tauri dependency; \`${CRATE}\` holds its kernel, the storage layer (vault, notes, session, sync, shell, …) the features stand on, which never names a feature module and which \`memry-desktop\` re-exports so every \`memry_desktop::<kernel module>\` path resolves (the module lists are in \`memry-desktop/tests/kernel_boundary.rs\`);`
  ]
]

export function patch(root, write, path, before, after) {
  const text = read(root, path)
  if (text.includes(after)) return
  if (!text.includes(before))
    throw new Error(
      `${path}: neither the text to replace nor its replacement is there:\n  ${before}`
    )
  write(path, text.replaceAll(before, after))
}

/** The kernel's manifest: memry-desktop's dependency and feature tables as they are, so every
 *  dependency builds with the same features, and memry-desktop's build script, whose outputs
 *  (the i18n catalog, the `memry_perf_e2e` cfg) the kernel reads. */
export function kernelManifest(desktop) {
  const kept = sections(desktop).filter(({ header }) =>
    /^\[(dependencies|dev-dependencies|build-dependencies|features|target\..+\.(dependencies|dev-dependencies))\]$/.test(
      header
    )
  )
  const body = kept
    .map(({ header, lines }) =>
      [
        header,
        ...lines.map((line) =>
          line.replace(/^memry-desktop = \{ path = "\."/, `${CRATE} = { path = "."`)
        )
      ]
        .join('\n')
        .trimEnd()
    )
    .join('\n\n')
  return `[package]
name = "${CRATE}"
version = "0.0.0"
edition.workspace = true
rust-version.workspace = true
license.workspace = true
publish = false
description = "The kernel of the desktop services: the storage layer the app features stand on. Never depends on tauri; memry-desktop re-exports it."
# memry-desktop's: the i18n catalog and the \`memry_perf_e2e\` cfg are kernel inputs.
build = "../memry-desktop/build.rs"
autobenches = false
autoexamples = false
autotests = false

${body}
`
}

/** memry-desktop's manifest with the kernel dependency and each feature passed on to it. */
export function desktopManifest(text) {
  const dep = `${CRATE} = { path = "../${CRATE}" }`
  let out = text.includes(dep)
    ? text
    : text.replace(
        '[dependencies]\n',
        `[dependencies]\n# The kernel modules, re-exported from \`lib.rs\` (#7714).\n${dep}\n`
      )
  const features = sections(out).find(({ header }) => header === '[features]')
  for (const line of features?.lines ?? []) {
    const feature = line.match(/^([a-z0-9_-]+) = \[(.*)\]$/)
    if (!feature || feature[2].includes(`"${CRATE}/${feature[1]}"`)) continue
    const items = [
      ...(feature[2].trim() ? feature[2].split(',').map((s) => s.trim()) : []),
      `"${CRATE}/${feature[1]}"`
    ]
    out = out.replace(`${line}\n`, `${feature[1]} = [${items.join(', ')}]\n`)
  }
  return out
}

/** The lockfile entry of the kernel: the dependencies of memry-desktop's, since its manifest
 *  lists the same ones, and memry-desktop's entry gains the kernel. */
export function lockfile(text) {
  const blocks = text.split(/\n(?=\[\[package\]\]\n)/)
  const desktop = blocks.findIndex((b) => b.startsWith('[[package]]\nname = "memry-desktop"\n'))
  if (desktop < 0) throw new Error('crates/Cargo.lock: no memry-desktop package')
  if (blocks.some((b) => b.startsWith(`[[package]]\nname = "${CRATE}"\n`))) return text
  const kernel =
    blocks[desktop].replace('name = "memry-desktop"', `name = "${CRATE}"`).trimEnd() + '\n'
  const deps = blocks[desktop].match(/dependencies = \[\n([\s\S]*?)\]/)
  const names = [...deps[1].matchAll(/^ "([^"]+)",$/gm)].map((m) => m[1])
  const next = [...names, CRATE].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  blocks[desktop] = blocks[desktop].replace(deps[1], next.map((n) => ` "${n}",\n`).join(''))
  blocks.splice(desktop + 1, 0, kernel)
  return blocks.join('\n')
}

/** `pub use krate::{a, b, …};` as rustfmt lays it out: one line within 100 columns, else the
 *  names filled four columns in, as many to a line as fit. */
export function reexportStatement(krate, names) {
  const flat = `pub use ${krate}::{${names.join(', ')}};`
  if (flat.length <= 100) return flat
  const lines = ['']
  for (const name of names) {
    const next = lines.at(-1) ? `${lines.at(-1)} ${name},` : `${name},`
    if (4 + next.length > 100) lines.push(`${name},`)
    else lines[lines.length - 1] = next
  }
  return `pub use ${krate}::{\n${lines.map((l) => `    ${l}`).join('\n')}\n};`
}

function sections(toml) {
  const out = []
  for (const line of toml.split('\n')) {
    if (/^\[\[?[^\]]+\]\]?$/.test(line)) out.push({ header: line, lines: [] })
    else if (out.length) out.at(-1).lines.push(line)
  }
  return out
}

/** The `pub use <crate>::{…};` statements of a crate root, with the names each brings in. */
function reexports(lib) {
  return [...lib.matchAll(/^pub use ([a-z_]+)::(?:\{([^}]*)\}|([a-z_]+));$/gm)].map((m) => ({
    text: m[0],
    crate: m[1],
    names: (m[2] ?? m[3])
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  }))
}

function reexportOf(lib, mod) {
  return reexports(lib).find((u) => u.crate !== LIB_NAME && u.names.includes(mod))
}

function rustFiles(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? rustFiles(path) : entry.name.endsWith('.rs') ? [path] : []
  })
}

function read(root, path) {
  return readFileSync(join(root, path), 'utf8')
}

function esc(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--root')
  const root = resolve(at > 0 ? process.argv[at + 1] : process.cwd())
  const { renamed, edited } = moveKernel(root)
  console.log(`renamed ${renamed.length} paths, edited ${edited.length} files`)
  for (const path of edited) console.log(`  ${posix.normalize(path)}`)
  const widened = widenPrivate(root)
  console.log(`widened ${widened.length} kernel items from pub(crate) to pub`)
  for (const site of widened) console.log(`  ${site}`)
  // A longer crate name or path can push a line past the width: format what the move touched.
  execFileSync('cargo', ['fmt', '--all'], { cwd: join(root, 'crates'), stdio: 'inherit' })
  const text = edited.filter((path) => /\.(?:[cm]?[jt]sx?|json|jsonc|md|ya?ml)$/.test(path))
  execFileSync('pnpm', ['exec', 'oxfmt', ...text], { cwd: root, stdio: 'inherit' })
}
