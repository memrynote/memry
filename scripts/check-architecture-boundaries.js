const fs = require('fs/promises')
const fsSync = require('fs')
const path = require('path')
const { builtinModules } = require('module')

const repoRoot = process.cwd()
const packagesRoot = path.resolve(repoRoot, 'packages')
const nodeBuiltins = new Set(builtinModules)
const clientSkippedDirs = new Set(['node_modules', 'assets', 'scripts', 'dist', 'generated'])

// Seeds for the non-Node reachability walk. Each root is a client that has no
// `node:` runtime and no electron, so nothing it reaches — including
// transitively through workspace packages — may import either.
//
// The browser extension and the landing site are the remaining seeds. The
// extension pulls in packages/article-extract, which the iOS app also bundles
// for JavaScriptCore (scripts/generate-ios-article-extract.mjs), so a node
// builtin there breaks two clients. The rule has outlived two seeds already
// (the React Native shell and the WebView editor bundle), which is why the walk
// is seeded by list and each root is skipped when absent.
const nonNodeClientRoots = [
  { label: 'apps/extension', dir: path.resolve(repoRoot, 'apps/extension/src') },
  { label: 'apps/landing', dir: path.resolve(repoRoot, 'apps/landing/src') }
]
const desktopRoot = path.resolve(repoRoot, 'apps/desktop')
const mainRoot = path.resolve(desktopRoot, 'src/main')
// Both copies of the renderer, until the Tauri cutover deletes the Electron one.
const rendererRoots = [
  path.resolve(desktopRoot, 'src/renderer/src'),
  path.resolve(repoRoot, 'apps/desktop-tauri/src/renderer/src')
]
const ipcRoot = path.resolve(mainRoot, 'ipc')
const generatedIpcInvokeMapPath = path.resolve(ipcRoot, 'generated-ipc-invoke-map.ts')
const databaseRoot = path.resolve(mainRoot, 'database')
const queriesRoot = path.resolve(databaseRoot, 'queries')
const notesQueriesRoot = path.resolve(queriesRoot, 'notes')
const mainSyncRoot = path.resolve(mainRoot, 'sync')
const blockedFeatureSyncImports = [
  path.resolve(mainSyncRoot, 'offline-clock'),
  path.resolve(mainSyncRoot, 'task-sync'),
  path.resolve(mainSyncRoot, 'project-sync'),
  path.resolve(mainSyncRoot, 'inbox-sync'),
  path.resolve(mainSyncRoot, 'filter-sync'),
  path.resolve(mainSyncRoot, 'canvas-sync'),
  path.resolve(mainSyncRoot, 'note-sync'),
  path.resolve(mainSyncRoot, 'journal-sync'),
  path.resolve(mainSyncRoot, 'settings-sync'),
  path.resolve(mainSyncRoot, 'tag-definition-sync')
]
const projectionsRoot = path.resolve(mainRoot, 'projections')
const notesFeatureRoot = path.resolve(mainRoot, 'notes')
const journalFeatureRoot = path.resolve(mainRoot, 'journal')
const noteSyncPath = path.resolve(mainRoot, 'vault/note-sync')
const notesStorePath = path.resolve(mainRoot, 'notes/store')
const noteCrudPath = path.resolve(queriesRoot, 'notes/note-crud')
const notePropertyQueriesPath = path.resolve(queriesRoot, 'notes/property-queries')
const noteTagQueriesPath = path.resolve(queriesRoot, 'notes/tag-queries')
const noteLinkQueriesPath = path.resolve(queriesRoot, 'notes/link-queries')
const canonicalWriteFeatureRoots = [ipcRoot, notesFeatureRoot, journalFeatureRoot]
const syncBoundaryExemptIpcFiles = new Set([
  'apps/desktop/src/main/ipc/account-handlers.ts',
  'apps/desktop/src/main/ipc/crypto-handlers.ts',
  // Phase 2 split: these four files compose what sync-handlers.ts used to
  // register. They legitimately drive the sync runtime from the IPC boundary
  // (OAuth loopback, OTP flows, attachment chunking, sync engine control),
  // so they inherit the exemption the old god-module held.
  'apps/desktop/src/main/ipc/sync-core-handlers.ts',
  'apps/desktop/src/main/ipc/auth-oauth-handlers.ts',
  'apps/desktop/src/main/ipc/auth-device-handlers.ts',
  'apps/desktop/src/main/ipc/sync-attachment-handlers.ts',
  // Thin IPC wrapper that registers crdt:* handlers at app bootstrap. Handlers
  // delegate to getCrdtProvider() lazily so they survive sign-out teardown
  // (provider destroy + reset) without unregistering.
  'apps/desktop/src/main/ipc/crdt-handlers.ts',
  // Posts feedback straight to the sync server via postToServer; no sync
  // runtime involvement beyond the shared HTTP client.
  'apps/desktop/src/main/ipc/feedback-handlers.ts'
])
// Single imports allowed past the IPC sync rule, by `file -> specifier`. The
// account vault directory handlers have lazy-loaded it since #510; the scanner
// only saw dynamic imports from #3517 on, and Electron is frozen until cutover.
const allowedIpcSyncImports = new Set([
  'apps/desktop/src/main/ipc/vault-handlers.ts -> ../sync/vault-directory'
])
const dataOnlySchemaSpecifiers = new Map([
  ['@memry/db-schema/schema/tag-definitions', 'data-db schema import'],
  ['@memry/db-schema/schema/note-positions', 'data-db schema import']
])
const dataOnlyQueryTargets = [
  path.resolve(queriesRoot, 'tasks'),
  path.resolve(queriesRoot, 'projects'),
  path.resolve(queriesRoot, 'note-positions')
]
const databaseModuleTargets = [
  databaseRoot,
  path.resolve(databaseRoot, 'index'),
  path.resolve(databaseRoot, 'client')
]

function normalizeRepoPath(filePath) {
  return filePath.replace(/\\/g, '/')
}

async function walk(dir) {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true })
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.join(entry.parentPath, entry.name))
}

function isSourceFile(filePath) {
  if (filePath.endsWith('.d.ts')) {
    return false
  }

  return /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(filePath)
}

// Test-only code, by either convention this repo uses: a `.test.`/`.spec.` suffix
// or any file under a `__tests__` / `__mocks__` directory. Both are excluded from
// every boundary walk below, because the rules are about what SHIPS. A shared
// test harness under `__tests__` is not shipped, and it may reach for a node
// builtin such as `node:sqlite` on purpose.
function isTestFile(filePath) {
  if (/\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(filePath)) return true
  return filePath
    .split(path.sep)
    .some((segment) => segment === '__tests__' || segment === '__mocks__')
}

function stripSourceExtension(filePath) {
  return filePath.replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/, '')
}

function isInside(targetPath, rootPath) {
  const normalizedTarget = stripSourceExtension(targetPath)
  const normalizedRoot = stripSourceExtension(rootPath)
  return (
    normalizedTarget === normalizedRoot ||
    normalizedTarget.startsWith(`${normalizedRoot}${path.sep}`)
  )
}

function matchesTarget(targetPath, candidatePath) {
  return stripSourceExtension(targetPath) === stripSourceExtension(candidatePath)
}

function resolveImport(fromFile, specifier) {
  if (specifier.startsWith('.')) {
    return path.resolve(path.dirname(fromFile), specifier)
  }

  if (specifier.startsWith('@main/')) {
    return path.resolve(mainRoot, specifier.slice('@main/'.length))
  }

  return null
}

// `from` clauses, then side-effect `import 'x'` and dynamic `import('x')`, then
// `require('x')`. Only the `from` statement names symbols for the symbol rules.
const importPatterns = [
  /\b(?:import|export)\b[\s\S]*?\bfrom\s+['"]([^'"]+)['"]/g,
  /\bimport\s*\(?\s*['"]([^'"]+)['"]/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]/g
]

function scanImports(source) {
  return importPatterns.flatMap((pattern) =>
    Array.from(source.matchAll(pattern), (match) => ({ statement: match[0], specifier: match[1] }))
  )
}

function getFilesForRoot(rootPath) {
  return walk(rootPath).then((files) =>
    files.filter(isSourceFile).filter((filePath) => !isTestFile(filePath))
  )
}

function formatViolation(filePath, specifier, reason) {
  return `${normalizeRepoPath(path.relative(repoRoot, filePath))} -> ${specifier} (${reason})`
}

function isBlockedDataSchemaImport(specifier) {
  for (const [blockedSpecifier, reason] of dataOnlySchemaSpecifiers) {
    if (specifier === blockedSpecifier || specifier.startsWith(`${blockedSpecifier}/`)) {
      return reason
    }
  }

  return null
}

function isDataOnlyQueryImport(specifier, resolvedPath) {
  if (
    specifier === '@main/database/queries/tasks' ||
    specifier.startsWith('@main/database/queries/tasks/')
  ) {
    return 'data-db task query import'
  }

  if (
    specifier === '@main/database/queries/projects' ||
    specifier.startsWith('@main/database/queries/projects/')
  ) {
    return 'data-db project query import'
  }

  if (
    specifier === '@main/database/queries/note-positions' ||
    specifier.startsWith('@main/database/queries/note-positions/')
  ) {
    return 'data-db note-position query import'
  }

  if (!resolvedPath) {
    return null
  }

  if (matchesTarget(resolvedPath, dataOnlyQueryTargets[0])) {
    return 'data-db task query import'
  }

  if (matchesTarget(resolvedPath, dataOnlyQueryTargets[1])) {
    return 'data-db project query import'
  }

  if (matchesTarget(resolvedPath, dataOnlyQueryTargets[2])) {
    return 'data-db note-position query import'
  }

  return null
}

function isGetDatabaseImport(statement, specifier, resolvedPath) {
  if (!/\bgetDatabase\b/.test(statement)) {
    return false
  }

  if (specifier === '@main/database') {
    return true
  }

  if (!resolvedPath) {
    return false
  }

  return databaseModuleTargets.some((targetPath) => matchesTarget(resolvedPath, targetPath))
}

function matchesAnyImportedSymbol(statement, symbols) {
  return symbols.some((symbol) => new RegExp(`\\b${symbol}\\b`).test(statement))
}

function getCanonicalIndexWriteImportReason(statement, resolvedPath) {
  if (!resolvedPath) {
    return null
  }

  if (matchesTarget(resolvedPath, noteSyncPath)) {
    return 'canonical index write import'
  }

  if (
    matchesTarget(resolvedPath, notesStorePath) &&
    matchesAnyImportedSymbol(statement, [
      'updateNoteCache',
      'insertPropertyDefinition',
      'updatePropertyDefinition',
      'deletePropertyDefinition'
    ])
  ) {
    return 'canonical index write import'
  }

  if (
    matchesTarget(resolvedPath, noteCrudPath) &&
    matchesAnyImportedSymbol(statement, ['insertNoteCache', 'updateNoteCache', 'deleteNoteCache'])
  ) {
    return 'canonical index write import'
  }

  if (
    matchesTarget(resolvedPath, notePropertyQueriesPath) &&
    matchesAnyImportedSymbol(statement, [
      'setNoteProperties',
      'deleteNoteProperties',
      'insertPropertyDefinition',
      'updatePropertyDefinition',
      'deletePropertyDefinition',
      'ensurePropertyDefinition'
    ])
  ) {
    return 'canonical index write import'
  }

  if (
    matchesTarget(resolvedPath, noteTagQueriesPath) &&
    matchesAnyImportedSymbol(statement, ['setNoteTags'])
  ) {
    return 'canonical index write import'
  }

  if (
    matchesTarget(resolvedPath, noteLinkQueriesPath) &&
    matchesAnyImportedSymbol(statement, ['setNoteLinks', 'deleteLinksToNote'])
  ) {
    return 'canonical index write import'
  }

  return null
}

function isBlockedFeatureSyncImport(resolvedPath) {
  if (!resolvedPath) {
    return false
  }

  return blockedFeatureSyncImports.some((targetPath) => matchesTarget(resolvedPath, targetPath))
}

function isNodeBuiltinSpecifier(specifier) {
  if (specifier.startsWith('node:')) {
    return true
  }

  const packageName = specifier.split('/')[0]
  return nodeBuiltins.has(packageName)
}

function isElectronSpecifier(specifier) {
  return specifier === 'electron' || specifier.startsWith('electron/')
}

let workspacePackageDirsCache = null

async function getWorkspacePackageDirs() {
  if (workspacePackageDirsCache) {
    return workspacePackageDirsCache
  }

  const dirs = new Map()
  const entries = await fs.readdir(packagesRoot, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue
    }

    const packageJsonPath = path.join(packagesRoot, entry.name, 'package.json')
    try {
      const manifest = JSON.parse(await fs.readFile(packageJsonPath, 'utf8'))
      if (manifest.name) {
        dirs.set(manifest.name, {
          dir: path.join(packagesRoot, entry.name),
          exports: manifest.exports ?? null
        })
      }
    } catch {
      // no manifest — not a workspace package
    }
  }

  workspacePackageDirsCache = dirs
  return dirs
}

function resolveSourceFile(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.jsx`,
    `${basePath}.mjs`,
    `${basePath}.cjs`,
    path.join(basePath, 'index.ts'),
    path.join(basePath, 'index.tsx'),
    path.join(basePath, 'index.js')
  ]

  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) {
      return candidate
    }
  }

  return null
}

function resolveWorkspaceImport(specifier, workspacePackages) {
  const match = specifier.match(/^(@[^/]+\/[^/]+|[^@][^/]*)(?:\/(.+))?$/)
  if (!match) {
    return null
  }

  const packageInfo = workspacePackages.get(match[1])
  if (!packageInfo) {
    return null
  }

  const subpath = match[2] ? `./${match[2]}` : '.'
  const exportsMap = packageInfo.exports
  if (exportsMap && typeof exportsMap === 'object') {
    const target = exportsMap[subpath]
    if (typeof target === 'string') {
      return resolveSourceFile(path.resolve(packageInfo.dir, target))
    }
  }

  if (subpath === '.') {
    return resolveSourceFile(path.resolve(packageInfo.dir, 'src/index'))
  }

  return resolveSourceFile(path.resolve(packageInfo.dir, 'src', match[2]))
}

// Build-time configs (vite, vitest, wxt) run under Node by definition and never
// reach a client bundle, so a node builtin there is tooling,
// not a reachability violation. Same reasoning that already skips `scripts`.
function isToolingConfig(filePath) {
  return /\.config\.[cm]?[jt]s$/.test(path.basename(filePath))
}

async function walkClientSources(dir) {
  const files = []
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (clientSkippedDirs.has(entry.name) || entry.name.startsWith('.')) {
        continue
      }
      files.push(...(await walkClientSources(path.join(dir, entry.name))))
      continue
    }

    const filePath = path.join(dir, entry.name)
    if (isSourceFile(filePath) && !isTestFile(filePath) && !isToolingConfig(filePath)) {
      files.push(filePath)
    }
  }
  return files
}

// Test-only modules are skipped as walk SEEDS, so excluding them here would be a
// hole rather than a skip: shipping code that imports one would escape the walk
// entirely, and the node builtin it reaches would go unreported. Only shipping
// files are ever walked, so anything resolving to a test file got there from
// shipping code, which is itself the violation.
function enqueueReachable(filePath, specifier, resolved, queue, blockingViolations) {
  if (!isTestFile(resolved)) {
    queue.push(resolved)
    return
  }
  blockingViolations.add(
    formatViolation(filePath, specifier, 'test-only module reachable from shipping code')
  )
}

// Non-Node reachability rule (first spec 001-mobile-app T003, Constitution I):
// nothing reachable from a non-Node client — including transitively through
// workspace packages — may import a node builtin or electron. Walks the real
// import graph: the seed roots first, then every workspace package file they
// reach. The seeds share one visited set, so a package reached from two
// clients is walked once; the violation names the file, not the seed.
async function checkNonNodeReachability(blockingViolations) {
  const roots = nonNodeClientRoots.filter((root) => fsSync.existsSync(root.dir))
  if (roots.length === 0) {
    return
  }

  const workspacePackages = await getWorkspacePackageDirs()
  const queue = []
  for (const root of roots) {
    queue.push(...(await walkClientSources(root.dir)))
  }
  const visited = new Set()

  while (queue.length > 0) {
    const filePath = queue.pop()
    const normalized = stripSourceExtension(filePath)
    if (visited.has(normalized)) {
      continue
    }
    visited.add(normalized)

    let source
    try {
      source = await fs.readFile(filePath, 'utf8')
    } catch {
      continue
    }

    for (const { specifier } of scanImports(source)) {
      if (isNodeBuiltinSpecifier(specifier)) {
        blockingViolations.add(
          formatViolation(filePath, specifier, 'node builtin reachable from a non-Node client')
        )
        continue
      }

      if (isElectronSpecifier(specifier)) {
        blockingViolations.add(
          formatViolation(filePath, specifier, 'electron reachable from a non-Node client')
        )
        continue
      }

      if (specifier.startsWith('.')) {
        const resolved = resolveSourceFile(path.resolve(path.dirname(filePath), specifier))
        if (resolved && isSourceFile(resolved)) {
          enqueueReachable(filePath, specifier, resolved, queue, blockingViolations)
        }
        continue
      }

      const workspaceResolved = resolveWorkspaceImport(specifier, workspacePackages)
      if (workspaceResolved && isSourceFile(workspaceResolved)) {
        enqueueReachable(filePath, specifier, workspaceResolved, queue, blockingViolations)
      }
    }
  }
}

// --- iOS shell reachability (spec 002, Constitution I, data-model §D.4) ------
//
// The Swift shell owns no networking of its own: the Rust core drives every
// request through the Transport foreign trait, and the ONE implementation of
// that trait lives in apps/ios/Memry/Seams/. A URLSession anywhere else is a
// second network path the core cannot see, cannot retry and cannot kill-switch.
const iosAppRoot = path.resolve(repoRoot, 'apps/ios/Memry')
const iosTransportSeamRoot = path.resolve(iosAppRoot, 'Seams')
// The widget extension and the code it shares with the app (#4920) have no
// network path at all: no folder there is a seam.
const iosSwiftRoots = [
  iosAppRoot,
  path.resolve(repoRoot, 'apps/ios/MemryWidgets'),
  path.resolve(repoRoot, 'apps/ios/MemryWidgetsShared')
]
// Matched as whole identifiers, longest first. A plain substring match is wrong
// in one specific and recurring way: the ONE permitted implementation of the
// Transport seam is a type whose own name begins with `URLSession`, so every
// composition root that merely *names* it — which is exactly what a correctly
// layered shell does — reported as a network path outside the seam. The rule is
// about reaching the platform API, not about the letters in an identifier.
// `URLSessionTransport` is a type from Seams/; `URLSession.shared` is the API.
const iosNetworkSymbols = ['URLSessionWebSocketTask', 'URLSession']

// `(?<![A-Za-z0-9_])SYMBOL(?![A-Za-z0-9_])` — a Swift identifier continuing
// past the symbol is a different identifier. Longest candidate first so
// `URLSessionWebSocketTask` is not shadowed by `URLSession`.
const iosNetworkPatterns = [...iosNetworkSymbols]
  .toSorted((a, b) => b.length - a.length)
  .map((symbol) => ({ symbol, pattern: new RegExp(`(?<![A-Za-z0-9_])${symbol}(?![A-Za-z0-9_])`) }))

// Both directions, asserted on every run. The matcher was loosened once, to
// stop a composition root that merely NAMES the seam type from reporting as a
// network path — and loosening a rule without proving it still catches the real
// thing is how a gate quietly stops gating. These run here, rather than in a
// test file, because nothing under scripts/ is wired into `pnpm test`: a test
// nobody runs is worse than none.
// A comment cannot make a network call, and prose about the seam is exactly
// what a well-documented composition root contains. Strip the comment before
// matching — but only when no string literal opens first, so a `//` inside a
// URL string cannot truncate real code out of view. Erring toward scanning more
// is the right direction for a rule about reaching the network.
function codeOnly(line) {
  const marker = line.indexOf('//')
  if (marker === -1) return line
  if (line.slice(0, marker).includes('"')) return line
  return line.slice(0, marker)
}

const symbolFor = (line) =>
  iosNetworkPatterns.find(({ pattern }) => pattern.test(codeOnly(line)))?.symbol ?? null

function assertIosNetworkMatcher() {
  const mustCatch = [
    ['let s = URLSession.shared', 'URLSession'],
    ['URLSession(configuration: cfg)', 'URLSession'],
    ['private let session: URLSession', 'URLSession'],
    ['let t = session.webSocketTask(with: r) as URLSessionWebSocketTask', 'URLSessionWebSocketTask']
  ]
  const mustAllow = [
    'URLSessionTransport(emitter: emitter)',
    'private let transport: URLSessionTransport',
    '// the seam is URLSessionTransport, defined in Seams/',
    '/// substitutes the `URLSession` configuration under the real transport',
    'makeURLSession()'
  ]

  for (const [line, expected] of mustCatch) {
    if (symbolFor(line) !== expected) {
      throw new Error(
        `architecture checker self-test failed: expected ${expected} in ${JSON.stringify(line)}, got ${symbolFor(line)}`
      )
    }
  }
  const mustStillCatchPastAnInlineSlashSlash = 'let u = "http://x"; let s = URLSession.shared'
  if (symbolFor(mustStillCatchPastAnInlineSlashSlash) !== 'URLSession') {
    throw new Error(
      'architecture checker self-test failed: a // inside a string literal must not hide real code'
    )
  }

  for (const line of mustAllow) {
    if (symbolFor(line) !== null) {
      throw new Error(
        `architecture checker self-test failed: ${JSON.stringify(line)} is not platform network access, got ${symbolFor(line)}`
      )
    }
  }
}

async function collectSwiftFiles(root, out = []) {
  let entries
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return out
    throw error
  }

  for (const entry of entries) {
    const full = path.join(root, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'Generated') continue
      await collectSwiftFiles(full, out)
    } else if (entry.name.endsWith('.swift')) {
      out.push(full)
    }
  }
  return out
}

async function findIosTransportViolations() {
  assertIosNetworkMatcher()
  const violations = []
  const files = (await Promise.all(iosSwiftRoots.map((root) => collectSwiftFiles(root)))).flat()
  for (const filePath of files) {
    if (filePath.startsWith(`${iosTransportSeamRoot}${path.sep}`)) continue

    const lines = (await fs.readFile(filePath, 'utf8')).split('\n')
    lines.forEach((line, index) => {
      const hit = iosNetworkPatterns.find(({ pattern }) => pattern.test(codeOnly(line)))
      if (!hit) return
      const { symbol } = hit
      violations.push(
        formatViolation(
          `${filePath}:${index + 1}`,
          symbol,
          'network access outside apps/ios/Memry/Seams/'
        )
      )
    })
  }
  return violations
}

async function main() {
  const blockingViolations = new Set()

  await checkNonNodeReachability(blockingViolations)

  const rendererFiles = (await Promise.all(rendererRoots.map(getFilesForRoot))).flat()
  for (const filePath of rendererFiles) {
    const source = await fs.readFile(filePath, 'utf8')

    for (const { specifier } of scanImports(source)) {
      if (specifier.startsWith('@main/')) {
        blockingViolations.add(
          formatViolation(filePath, specifier, 'renderer import of @main/* is not allowed')
        )
        continue
      }

      const resolvedPath = resolveImport(filePath, specifier)
      if (!resolvedPath) {
        continue
      }

      if (isInside(resolvedPath, mainSyncRoot)) {
        blockingViolations.add(
          formatViolation(filePath, specifier, 'renderer import of main sync code is not allowed')
        )
        continue
      }

      if (isInside(resolvedPath, mainRoot)) {
        blockingViolations.add(
          formatViolation(filePath, specifier, 'renderer import of main code is not allowed')
        )
      }
    }
  }

  const ipcFiles = (await getFilesForRoot(ipcRoot)).filter(
    (filePath) => !matchesTarget(filePath, generatedIpcInvokeMapPath)
  )
  for (const filePath of ipcFiles) {
    const source = await fs.readFile(filePath, 'utf8')
    const relativeFilePath = normalizeRepoPath(path.relative(repoRoot, filePath))
    const syncBoundaryExempt = syncBoundaryExemptIpcFiles.has(relativeFilePath)

    for (const { statement, specifier } of scanImports(source)) {
      const resolvedPath = resolveImport(filePath, specifier)
      const isDirectQueryImport =
        specifier === '@main/database/queries' ||
        specifier.startsWith('@main/database/queries/') ||
        (resolvedPath ? isInside(resolvedPath, queriesRoot) : false)

      if (isDirectQueryImport) {
        blockingViolations.add(formatViolation(filePath, specifier, 'direct IPC query import'))
        continue
      }

      if (
        !syncBoundaryExempt &&
        !allowedIpcSyncImports.has(`${relativeFilePath} -> ${specifier}`) &&
        resolvedPath &&
        isInside(resolvedPath, mainSyncRoot)
      ) {
        blockingViolations.add(
          formatViolation(filePath, specifier, 'feature IPC import of sync module')
        )
        continue
      }

      if (
        !syncBoundaryExempt &&
        /\bpublishProjectionEvent\b/.test(statement) &&
        resolvedPath &&
        isInside(resolvedPath, projectionsRoot)
      ) {
        blockingViolations.add(
          formatViolation(filePath, specifier, 'feature IPC import of projection publisher')
        )
        continue
      }

      if (resolvedPath && matchesTarget(resolvedPath, noteSyncPath)) {
        blockingViolations.add(formatViolation(filePath, specifier, 'canonical write path import'))
      }
    }
  }

  const canonicalWriteFeatureFiles = [
    ...new Set(
      (
        await Promise.all(canonicalWriteFeatureRoots.map((rootPath) => getFilesForRoot(rootPath)))
      ).flat()
    )
  ].filter((filePath) => !matchesTarget(filePath, generatedIpcInvokeMapPath))

  const featureFiles = (await getFilesForRoot(mainRoot)).filter(
    (filePath) =>
      !matchesTarget(filePath, generatedIpcInvokeMapPath) && !isInside(filePath, mainSyncRoot)
  )

  for (const filePath of featureFiles) {
    const source = await fs.readFile(filePath, 'utf8')
    const relativeFilePath = normalizeRepoPath(path.relative(repoRoot, filePath))
    const syncBoundaryExempt = syncBoundaryExemptIpcFiles.has(relativeFilePath)

    for (const { specifier } of scanImports(source)) {
      const resolvedPath = resolveImport(filePath, specifier)
      if (!resolvedPath) {
        continue
      }

      if (syncBoundaryExempt && isInside(filePath, ipcRoot)) {
        continue
      }

      if (isBlockedFeatureSyncImport(resolvedPath)) {
        blockingViolations.add(
          formatViolation(filePath, specifier, 'feature import of sync adapter internals')
        )
      }
    }
  }

  for (const filePath of canonicalWriteFeatureFiles) {
    const source = await fs.readFile(filePath, 'utf8')

    for (const { statement, specifier } of scanImports(source)) {
      const resolvedPath = resolveImport(filePath, specifier)
      const canonicalWriteReason = getCanonicalIndexWriteImportReason(statement, resolvedPath)
      if (canonicalWriteReason) {
        blockingViolations.add(formatViolation(filePath, specifier, canonicalWriteReason))
      }
    }
  }

  const noteQueryFiles = await getFilesForRoot(notesQueriesRoot)
  for (const filePath of noteQueryFiles) {
    const source = await fs.readFile(filePath, 'utf8')

    for (const { statement, specifier } of scanImports(source)) {
      const resolvedPath = resolveImport(filePath, specifier)
      const blockedSchemaReason = isBlockedDataSchemaImport(specifier)
      if (blockedSchemaReason) {
        blockingViolations.add(formatViolation(filePath, specifier, blockedSchemaReason))
        continue
      }

      const blockedQueryReason = isDataOnlyQueryImport(specifier, resolvedPath)
      if (blockedQueryReason) {
        blockingViolations.add(formatViolation(filePath, specifier, blockedQueryReason))
        continue
      }

      if (isGetDatabaseImport(statement, specifier, resolvedPath)) {
        blockingViolations.add(formatViolation(filePath, specifier, 'getDatabase import'))
      }
    }
  }

  for (const violation of await findIosTransportViolations()) {
    blockingViolations.add(violation)
  }

  if (blockingViolations.size === 0) {
    console.log('architecture boundary check passed')
    return
  }

  console.error('architecture boundary check failed:')
  for (const violation of [...blockingViolations].toSorted((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  )) {
    console.error(`- ${violation}`)
  }

  process.exit(1)
}

main().catch((/** @type {unknown} */ error) => {
  console.error(error)
  process.exit(1)
})
