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
const desktopSrcRoot = path.resolve(desktopRoot, 'src')
const desktopGeneratedRoot = path.resolve(desktopSrcRoot, 'generated')
const rendererRoots = [path.resolve(desktopSrcRoot, 'renderer/src')]

// Renderer files explicitly permitted to import `@tauri-apps/api/*` directly
// (streaming Channels, binary invokes, current webview window handle, bootstrap).
// All other renderer code goes through `src/generated/bindings.ts`.
const allowedTauriApiFiles = new Set([
  'apps/desktop/src/renderer/src/agent-mcp/agent-requests.ts',
  'apps/desktop/src/renderer/src/hooks/use-large-file-search.ts',
  'apps/desktop/src/renderer/src/hooks/use-large-file-session.ts',
  'apps/desktop/src/renderer/src/lib/ai/provider-fetch.ts',
  'apps/desktop/src/renderer/src/lib/ipc-binary.ts',
  'apps/desktop/src/renderer/src/main.tsx',
  'apps/desktop/src/renderer/src/services/agent-service.ts',
  'apps/desktop/src/renderer/src/services/sticky-service.ts',
  'apps/desktop/src/renderer/src/sync/yjs-ipc-provider.ts'
])

function normalizeRepoPath(filePath) {
  return filePath.replace(/\\/g, '/')
}

async function walk(dir) {
  let entries
  try {
    entries = await fs.readdir(dir, { recursive: true, withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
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

// Test-only code, by either convention this repo uses: a `.test.`/`.spec.`/`.test-helper.`
// suffix or any file under a `__tests__` / `__mocks__` / `test-support` directory.
function isTestFile(filePath) {
  if (/\.(test|spec|test-helper)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(filePath)) return true
  return filePath
    .split(path.sep)
    .some(
      (segment) => segment === '__tests__' || segment === '__mocks__' || segment === 'test-support'
    )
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

// `from` clauses, then side-effect `import 'x'` and dynamic `import('x')`, then
// `require('x')`.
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

// Build-time configs (vite, vitest, wxt) run under Node by definition and never
// reach a client bundle, so a node builtin there is tooling,
// not a reachability violation.
function isToolingConfig(filePath) {
  return /\.config\.[cm]?[jt]s$/.test(path.basename(filePath))
}

function getFilesForRoot(rootPath) {
  return walk(rootPath).then((files) =>
    files
      .filter(isSourceFile)
      .filter((filePath) => !isTestFile(filePath) && !isToolingConfig(filePath))
  )
}

function formatViolation(filePath, specifier, reason) {
  return `${normalizeRepoPath(path.relative(repoRoot, filePath))} -> ${specifier} (${reason})`
}

function isNodeBuiltinSpecifier(specifier) {
  return specifier.startsWith('node:') || nodeBuiltins.has(specifier.split('/')[0])
}
const isElectronSpecifier = (s) => s === 'electron' || s.startsWith('electron/')
const isBetterSqliteSpecifier = (s) => s === 'better-sqlite3' || s.startsWith('better-sqlite3/')
const isTauriApiSpecifier = (s) => s === '@tauri-apps/api' || s.startsWith('@tauri-apps/api/')

let workspacePackageDirsCache = null

async function getWorkspacePackageDirs() {
  if (workspacePackageDirsCache) {
    return workspacePackageDirsCache
  }

  const dirs = new Map()
  let entries
  try {
    entries = await fs.readdir(packagesRoot, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return dirs
    throw error
  }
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

function enqueueReachable(filePath, specifier, resolved, queue, blockingViolations) {
  if (!isTestFile(resolved)) {
    queue.push(resolved)
    return
  }
  blockingViolations.add(
    formatViolation(filePath, specifier, 'test-only module reachable from shipping code')
  )
}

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
const iosAppRoot = path.resolve(repoRoot, 'apps/ios/Memry')
const iosTransportSeamRoot = path.resolve(iosAppRoot, 'Seams')
const iosSwiftRoots = [
  iosAppRoot,
  path.resolve(repoRoot, 'apps/ios/MemryWidgets'),
  path.resolve(repoRoot, 'apps/ios/MemryWidgetsShared')
]
const iosNetworkSymbols = ['URLSessionWebSocketTask', 'URLSession']
const iosNetworkPatterns = [...iosNetworkSymbols]
  .toSorted((a, b) => b.length - a.length)
  .map((symbol) => ({ symbol, pattern: new RegExp(`(?<![A-Za-z0-9_])${symbol}(?![A-Za-z0-9_])`) }))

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

// --- Android shell boundaries (ADR 0002 / #4554 / #4556) --------------------
const androidSrcRoot = path.resolve(repoRoot, 'apps/android/app/src')
const androidMainRoot = path.resolve(androidSrcRoot, 'main')
const androidSeamRoot = path.resolve(androidMainRoot, 'kotlin/com/memrynote/app/seams')
const androidDesignRoots = ['main', 'debug', 'release'].map((dir) =>
  path.resolve(androidSrcRoot, dir, 'kotlin/com/memrynote/app/design')
)
const androidLogFile = path.resolve(androidMainRoot, 'kotlin/com/memrynote/app/core/Log.kt')
const androidProdRoots = ['main', 'debug', 'release'].map((dir) =>
  path.resolve(androidSrcRoot, dir)
)

const androidBannedLogPatterns = [
  ['android.util.Log', /(?<![A-Za-z0-9_])android\.util\.Log(?![A-Za-z0-9_])/],
  ['println(', /(?<![A-Za-z0-9_])println\s*\(/],
  ['printStackTrace(', /(?<![A-Za-z0-9_])printStackTrace\s*\(/],
  ['.localizedMessage', /\.localizedMessage(?![A-Za-z0-9_])/],
  ['stackTraceToString(', /(?<![A-Za-z0-9_])stackTraceToString\s*\(/]
].map(([symbol, pattern]) => ({ symbol, pattern }))

const androidLogCallPattern =
  /(?<![A-Za-z0-9_])Log\.(?:app|core|auth|secureStore|storage|sync|transport|capture|`interface`)\.(?:debug|info|notice|error|fault)\s*\(/g
const androidErrorCodeCallPattern = /(?<![A-Za-z0-9_])ErrorCode\s*\(/g
const androidTrackCallPattern = /(?<![A-Za-z0-9_])track\s*\(/g

function stripKotlinComments(source) {
  let out = ''
  let blockDepth = 0
  let quote = null
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    const next = source[i + 1]
    if (blockDepth > 0) {
      if (ch === '/' && next === '*') {
        blockDepth += 1
        out += '  '
        i += 1
      } else if (ch === '*' && next === '/') {
        blockDepth -= 1
        out += '  '
        i += 1
      } else out += ch === '\n' ? '\n' : ' '
    } else if (quote === '"""') {
      if (ch === '"' && next === '"' && source[i + 2] === '"') {
        quote = null
        out += '"""'
        i += 2
      } else out += ch
    } else if (quote) {
      out += ch
      if (ch === '\\' && i + 1 < source.length) {
        out += next
        i += 1
      } else if (ch === quote) quote = null
    } else if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') {
        out += ' '
        i += 1
      }
      if (i < source.length) out += '\n'
    } else if (ch === '/' && next === '*') {
      blockDepth = 1
      out += '  '
      i += 1
    } else if (ch === '"' && next === '"' && source[i + 2] === '"') {
      quote = '"""'
      out += '"""'
      i += 2
    } else if (ch === '"' || ch === "'") {
      quote = ch
      out += ch
    } else out += ch
  }
  return out
}

const PLAIN_KT_LITERAL = /^"(?:[^"\\$]|\\.)*"$/
const isPlainKotlinStringLiteral = (expr) => PLAIN_KT_LITERAL.test(expr.trim())

function extractCallArguments(code, openParen) {
  const args = []
  let depth = 0
  let quote = null
  let start = openParen + 1
  for (let i = openParen + 1; i < code.length; i += 1) {
    const ch = code[i]
    if (quote === '"""') {
      if (ch === '"' && code[i + 1] === '"' && code[i + 2] === '"') {
        quote = null
        i += 2
      }
    } else if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
    } else if (ch === '"' && code[i + 1] === '"' && code[i + 2] === '"') {
      quote = '"""'
      i += 2
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0 && ch === ')') {
        const tail = code.slice(start, i).trim()
        if (tail) args.push(tail)
        return args
      }
      depth -= 1
    } else if (ch === ',' && depth === 0) {
      args.push(code.slice(start, i).trim())
      start = i + 1
    }
  }
  return null
}

function parseKotlinArg(raw) {
  const m = raw.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/)
  return m ? { name: m[1], value: m[2].trim() } : { name: null, value: raw.trim() }
}

function scanAndroidLoggingIssues(source, isLogFile = false) {
  const stripped = stripKotlinComments(source)
  const issues = []
  const lineAt = (idx) => stripped.slice(0, idx).split('\n').length
  const prevWord = (idx) =>
    stripped.slice(Math.max(0, idx - 24), idx).match(/([A-Za-z_]\w*)\s*$/)?.[1]

  if (!isLogFile) {
    stripped.split('\n').forEach((line, idx) => {
      for (const { symbol, pattern } of androidBannedLogPatterns) {
        if (pattern.test(line)) {
          issues.push({
            line: idx + 1,
            symbol,
            reason: 'banned logging or raw exception call outside core/Log.kt'
          })
        }
      }
    })
  }
  for (const m of stripped.matchAll(androidLogCallPattern)) {
    const args = extractCallArguments(stripped, m.index + m[0].length - 1)?.map(parseKotlinArg)
    const msg = args?.find((a) => a.name === 'message') ?? args?.[0]
    if (msg && !isPlainKotlinStringLiteral(msg.value)) {
      issues.push({
        line: lineAt(m.index),
        symbol: m[0].trim(),
        reason: 'Log message must be a plain string literal'
      })
    }
  }
  for (const m of stripped.matchAll(androidErrorCodeCallPattern)) {
    if (prevWord(m.index) === 'class') continue
    const args = extractCallArguments(stripped, m.index + m[0].length - 1)?.map(parseKotlinArg)
    const arg = args?.find((a) => a.name === 'text') ?? args?.[0]
    if (arg && !isPlainKotlinStringLiteral(arg.value)) {
      issues.push({
        line: lineAt(m.index),
        symbol: 'ErrorCode(',
        reason: 'ErrorCode argument must be a plain string literal'
      })
    }
  }
  for (const m of stripped.matchAll(androidTrackCallPattern)) {
    if (prevWord(m.index) === 'fun') continue
    const args = extractCallArguments(stripped, m.index + m[0].length - 1)?.map(parseKotlinArg)
    if (!args?.length) continue
    const pos = args.filter((a) => a.name === null).map((a) => a.value)
    for (const [name, idx, req] of [
      ['action', 2, true],
      ['objectType', 3, false],
      ['source', 4, false]
    ]) {
      const val = args.find((a) => a.name === name)?.value ?? pos[idx]
      if (val === undefined ? req : (req || val !== 'null') && !isPlainKotlinStringLiteral(val)) {
        issues.push({
          line: lineAt(m.index),
          symbol: `track(${name})`,
          reason: `telemetry track() ${name} must be a plain string literal`
        })
      }
    }
  }
  return issues
}

const wordPatterns = (symbols, dotted = false) =>
  symbols
    .toSorted((a, b) => b.length - a.length)
    .map((symbol) => ({
      symbol,
      pattern: new RegExp(
        `(?<![A-Za-z0-9_${dotted ? '.' : ''}])${symbol.replaceAll('.', '\\.')}(?![A-Za-z0-9_])`
      )
    }))

const androidNetworkPatterns = wordPatterns(
  'HttpsURLConnection HttpURLConnection openConnection okhttp3'.split(' ')
)
const androidGooglePatterns = wordPatterns(
  'com.google.android.gms com.google.mlkit com.android.billingclient com.google.android.libraries.identity com.google.android.play androidx.credentials'.split(
    ' '
  ),
  true
)
const androidStoragePatterns = wordPatterns(
  'EncryptedSharedPreferences getSharedPreferences SharedPreferences PreferenceManager'.split(' ')
)
const androidDirectBootPatterns = wordPatterns(['createDeviceProtectedStorageContext'])

const androidDesignRules = [
  [
    /(?<![A-Za-z0-9_])dynamic(?:Light|Dark)ColorScheme(?![A-Za-z0-9_])/,
    null,
    'Material dynamic color scheme is disallowed in apps/android: use MemryTheme',
    false
  ],
  [
    /(?<![A-Za-z0-9_])Color\s*\(\s*0[xX]/,
    'Color(0x',
    'raw Color(0x...) literal outside apps/android/.../design/: use Tokens',
    true
  ],
  [
    /(?<![A-Za-z0-9_])fontSize\s*=\s*\d+(?:\.\d+)?\.sp(?![A-Za-z0-9_])/,
    'fontSize = <number>.sp',
    'hardcoded fontSize = <number>.sp outside apps/android/.../design/: use Tokens.Typography',
    true
  ]
]

function scanAndroidDesignIssues(source, inDesign = false) {
  const issues = []
  stripKotlinComments(source)
    .split('\n')
    .forEach((line, idx) => {
      for (const [pattern, label, reason, allowInDesign] of androidDesignRules) {
        if (inDesign && allowInDesign) continue
        const match = line.match(pattern)
        if (match) issues.push({ line: idx + 1, symbol: label ?? match[0], reason })
      }
    })
  return issues
}

const androidMatchFor = (line, patterns) =>
  patterns.find(({ pattern }) => pattern.test(codeOnly(line)))?.symbol ?? null

const failSelfTest = (msg) => {
  throw new Error(`architecture checker self-test failed: ${msg}`)
}

function assertAndroidMatcher() {
  const mustCatch = [
    ['import okhttp3.OkHttpClient', androidNetworkPatterns, 'okhttp3'],
    ['val c: okhttp3.Call', androidNetworkPatterns, 'okhttp3'],
    ['URL(u).openConnection() as HttpURLConnection', androidNetworkPatterns, 'HttpURLConnection'],
    ['import com.google.android.gms.tasks.Task', androidGooglePatterns, 'com.google.android.gms'],
    ['context.getSharedPreferences("x", 0)', androidStoragePatterns, 'getSharedPreferences'],
    [
      'ctx.createDeviceProtectedStorageContext()',
      androidDirectBootPatterns,
      'createDeviceProtectedStorageContext'
    ]
  ]
  for (const [line, patterns, expected] of mustCatch) {
    const actual = androidMatchFor(line, patterns)
    if (actual !== expected)
      failSelfTest(`expected ${expected} in ${JSON.stringify(line)}, got ${actual}`)
  }
  const allAndroidPatterns = [
    androidNetworkPatterns,
    androidGooglePatterns,
    androidStoragePatterns,
    androidDirectBootPatterns
  ]
  for (const line of [
    'OkHttpTransport(hold)',
    '// OkHttp lives in seams/',
    'val okhttp3Like = 1',
    'openConnectionSheet()'
  ]) {
    for (const patterns of allAndroidPatterns) {
      const actual = androidMatchFor(line, patterns)
      if (actual !== null) failSelfTest(`${JSON.stringify(line)} should be allowed, got ${actual}`)
    }
  }
  for (const [sample, expected] of [
    ['Log.core.error("failed: $reason")', 'Log.core.error('],
    ['Log.app.debug("a" + "b")', 'Log.app.debug('],
    ['ErrorCode("api.$v")', 'ErrorCode('],
    ['telemetry.track(E, S, actionVar)', 'track(action)'],
    ['telemetry.track(E, S, "v", objectType = obj)', 'track(objectType)'],
    ['telemetry.track(E, S, "v", source = src)', 'track(source)'],
    ['import android.util.Log', 'android.util.Log'],
    ['println("x")', 'println('],
    ['e.printStackTrace()', 'printStackTrace('],
    ['val m = e.localizedMessage', '.localizedMessage'],
    ['val s = e.stackTraceToString()', 'stackTraceToString(']
  ]) {
    if (!scanAndroidLoggingIssues(sample).some((hit) => hit.symbol === expected)) {
      failSelfTest(`expected ${expected} in ${sample}`)
    }
  }
  for (const ok of [
    'Log.core.fault("uncaught core error", LogDetail.Code(code))',
    'ErrorCode("api.rateLimited")',
    'value class ErrorCode(val text: String)',
    'fun track(name: TelemetryEventName, surface: TelemetrySurface, action: String) {}',
    'telemetry.track(PAGE_VIEWED, HOME, "viewed", objectType = "home")',
    '// Log.core.error("ignored $x") println("x") e.localizedMessage'
  ]) {
    if (scanAndroidLoggingIssues(ok).length > 0) failSelfTest(`${ok} should be allowed`)
  }
  for (const [sample, inDesign, expected] of [
    ['val c = Color(0xFF123456)', false, 'Color(0x'],
    ['Text("hi", fontSize = 14.sp)', false, 'fontSize = <number>.sp'],
    ['Text("hi", fontSize = 14.5.sp)', false, 'fontSize = <number>.sp'],
    ['val cs = dynamicLightColorScheme(ctx)', false, 'dynamicLightColorScheme'],
    ['val cs = dynamicDarkColorScheme(ctx)', true, 'dynamicDarkColorScheme']
  ]) {
    if (!scanAndroidDesignIssues(sample, inDesign).some((hit) => hit.symbol === expected)) {
      failSelfTest(`expected ${expected} in ${sample}`)
    }
  }
  for (const [sample, inDesign] of [
    ['val c = Tokens.Text.primary.color', false],
    ['Text("hi", style = Tokens.Typography.body.style)', false],
    ['// Color(0xFF000000) fontSize = 12.sp dynamicLightColorScheme(ctx)', false],
    ['val c = Color(0xFF123456)', true],
    ['Text("hi", fontSize = 14.sp)', true]
  ]) {
    if (scanAndroidDesignIssues(sample, inDesign).length > 0) {
      failSelfTest(`${sample} should be allowed`)
    }
  }
}

async function collectKotlinFiles(root, out = []) {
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
      if (entry.name !== 'build') await collectKotlinFiles(full, out)
    } else if (entry.name.endsWith('.kt')) out.push(full)
  }
  return out
}

const androidLineRules = [
  [androidNetworkPatterns, true, 'network access outside apps/android/.../seams/'],
  [androidGooglePatterns, true, 'Google service API outside apps/android/.../seams/'],
  [
    androidStoragePatterns,
    false,
    "SharedPreferences in apps/android: use core/DevicePrefs.kt or the feature's DataStore"
  ],
  [
    androidDirectBootPatterns,
    false,
    'createDeviceProtectedStorageContext in apps/android: use credential encrypted storage via StoragePaths'
  ]
]

async function findAndroidBoundaryViolations() {
  assertAndroidMatcher()
  const violations = []
  const files = (await Promise.all(androidProdRoots.map((root) => collectKotlinFiles(root)))).flat()
  for (const filePath of files) {
    const inSeams = filePath.startsWith(`${androidSeamRoot}${path.sep}`)
    const inDesign = androidDesignRoots.some((root) => filePath.startsWith(`${root}${path.sep}`))
    const source = await fs.readFile(filePath, 'utf8')
    source.split('\n').forEach((line, index) => {
      for (const [patterns, allowInSeams, reason] of androidLineRules) {
        if (inSeams && allowInSeams) continue
        const hit = androidMatchFor(line, patterns)
        if (hit) violations.push(formatViolation(`${filePath}:${index + 1}`, hit, reason))
      }
    })
    const issues = [
      ...scanAndroidLoggingIssues(source, path.resolve(filePath) === androidLogFile),
      ...scanAndroidDesignIssues(source, inDesign)
    ]
    for (const issue of issues) {
      violations.push(formatViolation(`${filePath}:${issue.line}`, issue.symbol, issue.reason))
    }
  }
  return violations
}

async function main() {
  const blockingViolations = new Set()

  await checkNonNodeReachability(blockingViolations)

  // Tauri desktop boundary rules over apps/desktop/src (non-test, non-config):
  // 1. No electron, better-sqlite3, or Node builtins anywhere under apps/desktop/src.
  // 2. No direct @tauri-apps/api imports outside src/generated/** + explicit allowlist.
  const desktopFiles = await getFilesForRoot(desktopSrcRoot)
  for (const filePath of desktopFiles) {
    const source = await fs.readFile(filePath, 'utf8')
    const relativeFilePath = normalizeRepoPath(path.relative(repoRoot, filePath))
    const inGenerated = isInside(filePath, desktopGeneratedRoot)

    for (const { specifier } of scanImports(source)) {
      if (isElectronSpecifier(specifier)) {
        blockingViolations.add(
          formatViolation(filePath, specifier, 'electron import is not allowed in desktop src')
        )
        continue
      }

      if (isBetterSqliteSpecifier(specifier)) {
        blockingViolations.add(
          formatViolation(
            filePath,
            specifier,
            'better-sqlite3 import is not allowed in desktop src'
          )
        )
        continue
      }

      if (isNodeBuiltinSpecifier(specifier)) {
        blockingViolations.add(
          formatViolation(filePath, specifier, 'node builtin import is not allowed in desktop src')
        )
        continue
      }

      if (
        !inGenerated &&
        isTauriApiSpecifier(specifier) &&
        !allowedTauriApiFiles.has(relativeFilePath)
      ) {
        blockingViolations.add(
          formatViolation(
            filePath,
            specifier,
            'direct @tauri-apps/api import outside src/generated/** or allowlist'
          )
        )
      }
    }
  }

  // Keep renderer free of stale @main/* imports.
  const rendererFiles = (await Promise.all(rendererRoots.map(getFilesForRoot))).flat()
  for (const filePath of rendererFiles) {
    const source = await fs.readFile(filePath, 'utf8')
    for (const { specifier } of scanImports(source)) {
      if (specifier.startsWith('@main/')) {
        blockingViolations.add(
          formatViolation(filePath, specifier, 'renderer import of @main/* is not allowed')
        )
      }
    }
  }

  for (const violation of await findIosTransportViolations()) {
    blockingViolations.add(violation)
  }

  for (const violation of await findAndroidBoundaryViolations()) {
    blockingViolations.add(violation)
  }

  if (blockingViolations.size === 0) {
    console.log('architecture boundary check passed')
    return
  }

  console.error('architecture boundary check failed:')
  for (const violation of Array.from(blockingViolations).toSorted((a, b) => a.localeCompare(b))) {
    console.error(`- ${violation}`)
  }
  process.exit(1)
}

main().catch((/** @type {unknown} */ error) => {
  console.error(error)
  process.exit(1)
})
