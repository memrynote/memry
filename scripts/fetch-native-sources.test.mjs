import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { PINS as PDFIUM_PINS, defaultCacheDir, syncPdfium } from './fetch-pdfium.mjs'

const pdfiumScript = fileURLToPath(new URL('./fetch-pdfium.mjs', import.meta.url))
const tesseractScript = fileURLToPath(new URL('./fetch-tesseract-sources.mjs', import.meta.url))
const buildRs = readFileSync(new URL('../crates/memry-ml-worker/build.rs', import.meta.url), 'utf8')

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

// Replaces the network for a spawned script: every call is logged to STUB_FETCH_LOG and answers
// STUB_FETCH_STATUS with bytes that match no pin.
const fetchStub = `
import { appendFileSync } from 'node:fs'
globalThis.fetch = async (url) => {
  appendFileSync(process.env.STUB_FETCH_LOG, url + '\\n')
  const status = Number(process.env.STUB_FETCH_STATUS)
  return new Response(status === 200 ? 'not the pinned archive' : null, { status })
}
`

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fetch-native-sources-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** Runs `script` with fetch stubbed; returns its exit status, stderr and the URLs it fetched. */
function run(t, script, args, status = 200, extraEnv = {}) {
  const dir = tempDir(t)
  const preload = join(dir, 'fetch-stub.mjs')
  const log = join(dir, 'fetch.log')
  writeFileSync(preload, fetchStub)
  const result = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(preload).href, script, ...args],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        MEMRY_PDFIUM_CACHE_DIR: join(dir, 'pdfium-cache'),
        ...extraEnv,
        STUB_FETCH_LOG: log,
        STUB_FETCH_STATUS: String(status)
      },
      timeout: 30_000
    }
  )
  const fetched = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []
  return { status: result.status, stderr: result.stderr, fetched }
}

/**
 * Imports a script's exports without running it: `fetch-tesseract-sources.mjs` ends in a
 * top-level `await main()`, which would hit the network on import. The copy drops that one line.
 */
async function exportsOf(t, script) {
  const source = readFileSync(script, 'utf8')
  const body = source.replace(/\nawait main\(\)\n$/, '\n')
  assert.notEqual(body, source, `${script} no longer ends in \`await main()\``)
  const copy = join(tempDir(t), 'script.mjs')
  writeFileSync(copy, body)
  return import(pathToFileURL(copy).href)
}

function makeFakePdfiumArchive(t) {
  const staging = tempDir(t)
  mkdirSync(join(staging, 'lib'), { recursive: true })
  const libBytes = Buffer.from('fake-libpdfium-binary-contents')
  const licenseBytes = Buffer.from('BSD-3-Clause\n')
  writeFileSync(join(staging, 'lib', 'libpdfium.so'), libBytes)
  writeFileSync(join(staging, 'LICENSE'), licenseBytes)
  const tgzPath = join(tempDir(t), 'pdfium-linux-x64.tgz')
  execFileSync('tar', ['-czf', tgzPath, 'lib/libpdfium.so', 'LICENSE'], { cwd: staging })
  const archiveBytes = readFileSync(tgzPath)
  const pin = {
    archive: 'pdfium-linux-x64.tgz',
    sha256: sha256(archiveBytes),
    library: 'lib/libpdfium.so'
  }
  return { archiveBytes, libBytes, licenseBytes, pin }
}

describe('fetch-pdfium.mjs', () => {
  const target = 'linux-x64'

  it('pins a 64-hex sha256 for every target', () => {
    assert.ok(Object.keys(PDFIUM_PINS).length > 0)
    for (const [name, pin] of Object.entries(PDFIUM_PINS)) {
      assert.match(pin.sha256, /^[0-9a-f]{64}$/, name)
    }
  })

  it('rejects bytes that do not match the pin and writes nothing', (t) => {
    const out = join(tempDir(t), 'pdfium')
    const result = run(t, pdfiumScript, ['--target', target, '--out', out])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /sha256 [0-9a-f]{64} does not match the pin/)
    assert.ok(result.stderr.includes(PDFIUM_PINS[target].sha256))
    assert.equal(result.fetched.length, 1)
    assert.equal(existsSync(out), false)
  })

  it('fails on an HTTP error with the archive name', (t) => {
    const out = join(tempDir(t), 'pdfium')
    const result = run(t, pdfiumScript, ['--target', target, '--out', out], 404)
    assert.notEqual(result.status, 0)
    assert.ok(result.stderr.includes(`${PDFIUM_PINS[target].archive}: HTTP 404`), result.stderr)
    assert.equal(existsSync(out), false)
  })

  it('downloads nothing when the library and its .pin are current', (t) => {
    const out = tempDir(t)
    const library = Buffer.from('fetched library')
    writeFileSync(join(out, 'libpdfium.so'), library)
    writeFileSync(join(out, '.pin'), `${PDFIUM_PINS[target].sha256} ${sha256(library)}`)
    const result = run(t, pdfiumScript, ['--target', target, '--out', out])
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.fetched, [])
  })

  it('resolves defaultCacheDir from MEMRY_PDFIUM_CACHE_DIR and OS conventions, ignoring empty or relative env vars', (t) => {
    const override = join(tempDir(t), 'custom-cache')
    assert.equal(
      defaultCacheDir({ MEMRY_PDFIUM_CACHE_DIR: override }, 'darwin', '/home/u'),
      override
    )
    assert.equal(
      defaultCacheDir({}, 'darwin', '/Users/test'),
      join('/Users/test', 'Library', 'Caches', 'memry-pdfium')
    )
    assert.equal(
      defaultCacheDir({}, 'linux', '/home/test'),
      join('/home/test', '.cache', 'memry-pdfium')
    )
    assert.equal(
      defaultCacheDir({ XDG_CACHE_HOME: '' }, 'linux', '/home/test'),
      join('/home/test', '.cache', 'memry-pdfium')
    )
    assert.equal(
      defaultCacheDir({ XDG_CACHE_HOME: 'relative/cache' }, 'linux', '/home/test'),
      join('/home/test', '.cache', 'memry-pdfium')
    )
    assert.equal(
      defaultCacheDir({ XDG_CACHE_HOME: '/xdg' }, 'linux', '/home/test'),
      join('/xdg', 'memry-pdfium')
    )
    assert.equal(
      defaultCacheDir({ LOCALAPPDATA: '/local-app-data' }, 'win32', '/home/test'),
      join('/local-app-data', 'memry-pdfium')
    )
    assert.equal(
      defaultCacheDir({ LOCALAPPDATA: '' }, 'win32', '/home/test'),
      join('/home/test', 'AppData', 'Local', 'memry-pdfium')
    )
  })

  it('caches a verified archive after download and extracts into a second out dir with zero fetches', async (t) => {
    const { archiveBytes, libBytes, licenseBytes, pin } = makeFakePdfiumArchive(t)
    const cacheDir = join(tempDir(t), 'cache')
    const out1 = join(tempDir(t), 'wt1-pdfium')
    const out2 = join(tempDir(t), 'wt2-pdfium')
    let fetchCount = 0
    const fetchImpl = async () => {
      fetchCount += 1
      return new Response(archiveBytes, { status: 200 })
    }

    const first = await syncPdfium({ target, pin, out: out1, cacheDir, fetchImpl })
    assert.equal(first.source, 'network')
    assert.equal(fetchCount, 1)
    assert.equal(existsSync(join(cacheDir, `${pin.sha256}-${pin.archive}`)), true)
    assert.deepEqual(readFileSync(join(out1, 'libpdfium.so')), libBytes)
    assert.deepEqual(readFileSync(join(out1, 'LICENSE')), licenseBytes)
    assert.equal(readFileSync(join(out1, '.pin'), 'utf8'), `${pin.sha256} ${sha256(libBytes)}`)

    const second = await syncPdfium({ target, pin, out: out2, cacheDir, fetchImpl })
    assert.equal(second.source, 'cache')
    assert.equal(fetchCount, 1)
    assert.deepEqual(readFileSync(join(out2, 'libpdfium.so')), libBytes)
    assert.deepEqual(readFileSync(join(out2, 'LICENSE')), licenseBytes)
    assert.equal(readFileSync(join(out2, '.pin'), 'utf8'), `${pin.sha256} ${sha256(libBytes)}`)
  })

  it('discards a corrupt cached archive, repairs the cache on valid network re-fetch, and serves the next run from cache', async (t) => {
    const { archiveBytes, libBytes, pin } = makeFakePdfiumArchive(t)
    const cacheDir = tempDir(t)
    const cached = join(cacheDir, `${pin.sha256}-${pin.archive}`)
    writeFileSync(cached, 'corrupt cached bytes')
    const out1 = join(tempDir(t), 'out1')
    const out2 = join(tempDir(t), 'out2')
    let fetchCount = 0
    const fetchImpl = async () => {
      fetchCount += 1
      return new Response(archiveBytes, { status: 200 })
    }

    const first = await syncPdfium({ target, pin, out: out1, cacheDir, fetchImpl })
    assert.equal(first.source, 'network')
    assert.equal(fetchCount, 1)
    assert.deepEqual(readFileSync(join(out1, 'libpdfium.so')), libBytes)

    const second = await syncPdfium({ target, pin, out: out2, cacheDir, fetchImpl })
    assert.equal(second.source, 'cache')
    assert.equal(fetchCount, 1)
    assert.deepEqual(readFileSync(join(out2, 'libpdfium.so')), libBytes)
  })

  it('discards a corrupt cached archive via CLI and fails closed when network bytes mismatch', (t) => {
    const cacheDir = tempDir(t)
    const cached = join(cacheDir, `${PDFIUM_PINS[target].sha256}-${PDFIUM_PINS[target].archive}`)
    writeFileSync(cached, 'corrupt cached bytes')
    const out = join(tempDir(t), 'pdfium')

    const result = run(t, pdfiumScript, ['--target', target, '--out', out], 200, {
      MEMRY_PDFIUM_CACHE_DIR: cacheDir
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /discarding/)
    assert.equal(existsSync(cached), false)
    assert.equal(result.fetched.length, 1)
    assert.equal(existsSync(out), false)
  })

  it('succeeds via network without crashing when cacheDir is a regular file (ENOTDIR)', async (t) => {
    const { archiveBytes, libBytes, pin } = makeFakePdfiumArchive(t)
    const blockedCache = join(tempDir(t), 'not-a-dir')
    writeFileSync(blockedCache, 'file blocking cache dir')
    const out = join(tempDir(t), 'out')
    let fetchCount = 0
    const fetchImpl = async () => {
      fetchCount += 1
      return new Response(archiveBytes, { status: 200 })
    }

    const outcome = await syncPdfium({ target, pin, out, cacheDir: blockedCache, fetchImpl })
    assert.equal(outcome.source, 'network')
    assert.equal(fetchCount, 1)
    assert.deepEqual(readFileSync(join(out, 'libpdfium.so')), libBytes)
  })
})

describe('fetch-tesseract-sources.mjs', () => {
  it('rejects bytes that do not match the pin and writes nothing', async (t) => {
    const { PINS } = await exportsOf(t, tesseractScript)
    const [first] = Object.keys(PINS)
    const root = tempDir(t)
    const result = run(t, tesseractScript, ['--root', root])
    assert.notEqual(result.status, 0)
    assert.ok(result.stderr.includes(`${first}: sha256 `), result.stderr)
    assert.ok(result.stderr.includes(`does not match the pin ${PINS[first].sha256}`))
    assert.equal(existsSync(join(root, 'src')), false)
  })

  it('fails on an HTTP error with the archive name', async (t) => {
    const { PINS } = await exportsOf(t, tesseractScript)
    const [first] = Object.keys(PINS)
    const root = tempDir(t)
    const result = run(t, tesseractScript, ['--root', root], 404)
    assert.notEqual(result.status, 0)
    assert.ok(result.stderr.includes(`${PINS[first].url}: HTTP 404`), result.stderr)
    assert.equal(existsSync(join(root, 'src')), false)
  })

  it('downloads nothing when every source tree has a matching .pin', async (t) => {
    const { PINS } = await exportsOf(t, tesseractScript)
    const root = tempDir(t)
    for (const [name, pin] of Object.entries(PINS)) {
      mkdirSync(join(root, 'src', name), { recursive: true })
      writeFileSync(join(root, 'src', name, '.pin'), pin.sha256)
    }
    const result = run(t, tesseractScript, ['--root', root])
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.fetched, [])
  })

  it('pins the source trees build.rs builds', async (t) => {
    const { PINS } = await exportsOf(t, tesseractScript)
    const consts = ['LEPTONICA', 'TESSERACT'].map((name) => {
      const match = buildRs.match(new RegExp(`const ${name}: &str = "([^"]+)";`))
      assert.ok(match, `build.rs has no ${name} const`)
      return match[1]
    })
    assert.deepEqual(new Set(Object.keys(PINS)), new Set(consts))
    for (const [name, pin] of Object.entries(PINS)) {
      assert.match(pin.sha256, /^[0-9a-f]{64}$/, name)
      assert.ok(pin.url.endsWith(`/${name.split('-').pop()}.zip`), `${name}: ${pin.url}`)
    }
  })

  it('defaultRoot follows build.rs default_root for the env override, macOS and Linux', async (t) => {
    const { defaultRoot } = await exportsOf(t, tesseractScript)
    const fn = buildRs.slice(
      buildRs.indexOf('fn default_root()'),
      buildRs.indexOf('\nfn tesseract(')
    )
    const pick = (pattern, what) => {
      const match = fn.match(pattern)
      assert.ok(match, `build.rs default_root no longer has ${what}`)
      return match.slice(1)
    }
    const [envVar] = pick(/var_os\("(\w+)"\) \{\s*return PathBuf::from\(dir\);/, 'its env override')
    const [macDir] = pick(
      /cfg!\(target_os = "macos"\) \{\s*home\(\)\.join\("([^"]+)"\)/,
      'its macOS branch'
    )
    const [xdgVar, cacheDir, leaf] = pick(
      /var_os\("(\w+)"\)\s*\.map_or_else\(\|\| home\(\)\.join\("([^"]+)"\), PathBuf::from\)\s*\.join\("([^"]+)"\)/,
      'its Linux branch'
    )

    const savedPlatform = process.platform
    const savedEnv = { [envVar]: process.env[envVar], [xdgVar]: process.env[xdgVar] }
    const setEnv = (env) => {
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
    t.after(() => {
      Object.defineProperty(process, 'platform', { value: savedPlatform })
      setEnv(savedEnv)
    })
    const rootFor = (platform, env) => {
      Object.defineProperty(process, 'platform', { value: platform })
      setEnv({ [envVar]: undefined, [xdgVar]: undefined, ...env })
      return defaultRoot()
    }
    const home = homedir()
    const override = join(tempDir(t), 'override')

    assert.equal(rootFor('linux', { [envVar]: override }), override)
    assert.equal(rootFor('darwin', { [envVar]: override }), override)
    assert.equal(rootFor('darwin', {}), join(home, ...macDir.split('/')))
    assert.equal(rootFor('linux', {}), join(home, cacheDir, leaf))
    assert.equal(rootFor('linux', { [xdgVar]: '/xdg-cache' }), join('/xdg-cache', leaf))
  })
})
