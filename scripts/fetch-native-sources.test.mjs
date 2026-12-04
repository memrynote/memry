import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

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
function run(t, script, args, status = 200) {
  const dir = tempDir(t)
  const preload = join(dir, 'fetch-stub.mjs')
  const log = join(dir, 'fetch.log')
  writeFileSync(preload, fetchStub)
  const result = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(preload).href, script, ...args],
    {
      encoding: 'utf8',
      env: { ...process.env, STUB_FETCH_LOG: log, STUB_FETCH_STATUS: String(status) },
      timeout: 30_000
    }
  )
  const fetched = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []
  return { status: result.status, stderr: result.stderr, fetched }
}

/**
 * Imports a script's exports without running it: both scripts end in a top-level `await main()`,
 * which would hit the network on import. The copy drops that one line.
 */
async function exportsOf(t, script) {
  const source = readFileSync(script, 'utf8')
  const body = source.replace(/\nawait main\(\)\n$/, '\n')
  assert.notEqual(body, source, `${script} no longer ends in \`await main()\``)
  const copy = join(tempDir(t), 'script.mjs')
  writeFileSync(copy, body)
  return import(pathToFileURL(copy).href)
}

describe('fetch-pdfium.mjs', () => {
  const target = 'linux-x64'

  it('pins a 64-hex sha256 for every target', async (t) => {
    const { PINS } = await exportsOf(t, pdfiumScript)
    assert.ok(Object.keys(PINS).length > 0)
    for (const [name, pin] of Object.entries(PINS)) {
      assert.match(pin.sha256, /^[0-9a-f]{64}$/, name)
    }
  })

  it('rejects bytes that do not match the pin and writes nothing', async (t) => {
    const { PINS } = await exportsOf(t, pdfiumScript)
    const out = join(tempDir(t), 'pdfium')
    const result = run(t, pdfiumScript, ['--target', target, '--out', out])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /sha256 [0-9a-f]{64} does not match the pin/)
    assert.ok(result.stderr.includes(PINS[target].sha256))
    assert.equal(result.fetched.length, 1)
    assert.equal(existsSync(out), false)
  })

  it('fails on an HTTP error with the archive name', async (t) => {
    const { PINS } = await exportsOf(t, pdfiumScript)
    const out = join(tempDir(t), 'pdfium')
    const result = run(t, pdfiumScript, ['--target', target, '--out', out], 404)
    assert.notEqual(result.status, 0)
    assert.ok(result.stderr.includes(`${PINS[target].archive}: HTTP 404`), result.stderr)
    assert.equal(existsSync(out), false)
  })

  it('downloads nothing when the library and its .pin are current', async (t) => {
    const { PINS } = await exportsOf(t, pdfiumScript)
    const out = tempDir(t)
    const library = Buffer.from('fetched library')
    writeFileSync(join(out, 'libpdfium.so'), library)
    writeFileSync(join(out, '.pin'), `${PINS[target].sha256} ${sha256(library)}`)
    const result = run(t, pdfiumScript, ['--target', target, '--out', out])
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.fetched, [])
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
