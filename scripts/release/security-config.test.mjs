// Pins the security-relevant part of the config a release build reads (readReleaseConfig).
// Electron tested its CSP (`electron-final:src/main/index.phase2.test.ts:1263,1301`); the Tauri
// CSP e2e only compares the served policy with the configured one, so this test says what the
// configured policy may contain. Each rule also runs against a mutated config to prove it fires.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'

import { mergePatch, PLATFORMS, readReleaseConfig, TAURI_DIR } from './tauri-config.mjs'

// The only cleartext sources a release may name: the Tauri IPC origin on Windows/Linux and the
// loopback servers (tauri.conf.json:17).
const CLEARTEXT_ALLOWED = new Set(['http://ipc.localhost', 'http://127.0.0.1:*'])
const SCHEME_ONLY = /^[a-z][a-z0-9+.-]*:$/
const NETWORK_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:', 'data:', 'blob:', 'filesystem:'])
const STRICT_DIRECTIVES = new Set(['default-src', 'connect-src', 'script-src'])
const REQUIRED = {
  'script-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
  'frame-ancestors': ["'none'"]
}

// Tauri accepts the CSP as one string or as a directive -> sources map (string or array).
function parseCsp(csp) {
  const directives = new Map()
  if (typeof csp === 'string') {
    for (const part of csp.split(';')) {
      const [name, ...sources] = part.trim().split(/\s+/).filter(Boolean)
      if (name) directives.set(name.toLowerCase(), sources)
    }
  } else {
    for (const [name, value] of Object.entries(csp)) {
      const sources = Array.isArray(value) ? value : String(value).split(/\s+/)
      directives.set(name.toLowerCase(), sources.filter(Boolean))
    }
  }
  return directives
}

function securityViolations(config) {
  const security = config.app?.security ?? {}
  const violations = []
  const csp = security.csp
  if (typeof csp !== 'string' && (csp === null || typeof csp !== 'object')) {
    return ['csp missing']
  }
  const directives = parseCsp(csp)
  for (const [name, expected] of Object.entries(REQUIRED)) {
    const sources = directives.get(name)
    if (JSON.stringify(sources) !== JSON.stringify(expected)) {
      violations.push(`${name} is ${sources ? sources.join(' ') : 'missing'}, want ${expected}`)
    }
  }
  for (const [name, sources] of directives) {
    for (const source of sources) {
      const lower = source.toLowerCase()
      if (lower === "'unsafe-eval'") violations.push(`${name} allows ${source}`)
      if (lower === '*') violations.push(`${name} allows *`)
      if ((lower.startsWith('http:') || lower.startsWith('ws:')) && !CLEARTEXT_ALLOWED.has(lower)) {
        violations.push(`${name} allows cleartext ${source}`)
      }
      if (STRICT_DIRECTIVES.has(name)) {
        if (lower === "'unsafe-inline'") violations.push(`${name} allows ${source}`)
        if (SCHEME_ONLY.test(lower) && NETWORK_SCHEMES.has(lower)) {
          violations.push(`${name} allows every ${source} source`)
        }
        if (lower.includes('*') && lower !== 'http://127.0.0.1:*') {
          violations.push(`${name} allows wildcard ${source}`)
        }
      }
    }
  }
  if (config.app?.withGlobalTauri === true) violations.push('withGlobalTauri is on')
  for (const capability of security.capabilities ?? []) {
    const id = typeof capability === 'string' ? capability : capability?.identifier
    if (typeof id === 'string' && /^e2e(-|$)/.test(id)) violations.push(`capability ${id} listed`)
  }
  if (security.assetProtocol?.enable === true) violations.push('assetProtocol is enabled')
  return violations
}

const withCsp = (config, edit) =>
  mergePatch(config, { app: { security: { csp: edit(config.app.security.csp) } } })
const replaceDirective = (csp, name, sources) =>
  csp
    .split(';')
    .map((part) => (part.trim().split(/\s+/)[0] === name ? ` ${name} ${sources}` : part))
    .join(';')

describe('release security config', () => {
  for (const platform of PLATFORMS) {
    it(`${platform}: the merged release config passes every rule`, () => {
      assert.deepEqual(securityViolations(readReleaseConfig(platform)), [])
    })
  }

  const base = readReleaseConfig('linux')
  const devCsp = base.app.security.devCsp
  const mutations = {
    'csp removed': [mergePatch(base, { app: { security: { csp: null } } }), /csp missing/],
    'unsafe-eval in script-src': [
      withCsp(base, (csp) => replaceDirective(csp, 'script-src', "'self' 'unsafe-eval'")),
      /script-src allows 'unsafe-eval'/
    ],
    'unsafe-inline in script-src': [
      withCsp(base, (csp) => replaceDirective(csp, 'script-src', "'self' 'unsafe-inline'")),
      /script-src allows 'unsafe-inline'/
    ],
    'unsafe-eval in another directive': [
      withCsp(base, (csp) => `${csp}; worker-src 'self' 'unsafe-eval'`),
      /worker-src allows 'unsafe-eval'/
    ],
    'devCsp copied into csp': [
      mergePatch(base, { app: { security: { csp: devCsp } } }),
      /connect-src allows cleartext ws:\/\/localhost:\*/
    ],
    'wildcard in default-src': [
      withCsp(base, (csp) => csp.replace("default-src 'self'", "default-src 'self' *")),
      /default-src allows \*/
    ],
    'https: in connect-src': [
      withCsp(base, (csp) => csp.replace("connect-src 'self'", "connect-src 'self' https:")),
      /connect-src allows every https: source/
    ],
    'host wildcard in connect-src': [
      withCsp(base, (csp) =>
        csp.replace("connect-src 'self'", "connect-src 'self' https://*.example.com")
      ),
      /connect-src allows wildcard https:\/\/\*\.example\.com/
    ],
    'cleartext host in img-src': [
      withCsp(base, (csp) => csp.replace("img-src 'self'", "img-src 'self' http://example.com")),
      /img-src allows cleartext http:\/\/example\.com/
    ],
    'object-src dropped': [
      withCsp(base, (csp) => csp.replace("; object-src 'none'", '')),
      /object-src is missing/
    ],
    'frame-ancestors dropped': [
      withCsp(base, (csp) => csp.replace("; frame-ancestors 'none'", '')),
      /frame-ancestors is missing/
    ],
    'base-uri widened': [
      withCsp(base, (csp) => replaceDirective(csp, 'base-uri', "'self' https:")),
      /base-uri is 'self' https:/
    ],
    'form-action dropped': [
      withCsp(base, (csp) => csp.replace("; form-action 'self'", '')),
      /form-action is missing/
    ],
    'csp as a directive map with unsafe-eval': [
      mergePatch(base, {
        app: {
          security: {
            csp: {
              ...Object.fromEntries(parseCsp(base.app.security.csp)),
              'script-src': ["'self'", "'unsafe-eval'"]
            }
          }
        }
      }),
      /script-src allows 'unsafe-eval'/
    ],
    'withGlobalTauri on': [mergePatch(base, { app: { withGlobalTauri: true } }), /withGlobalTauri/],
    'assetProtocol enabled': [
      mergePatch(base, { app: { security: { assetProtocol: { enable: true } } } }),
      /assetProtocol is enabled/
    ],
    'e2e overlay merged into the release config': [
      mergePatch(
        base,
        JSON.parse(readFileSync(path.join(TAURI_DIR, 'tauri.e2e.conf.json'), 'utf8'))
      ),
      /capability e2e listed/
    ]
  }

  for (const [name, [config, expected]] of Object.entries(mutations)) {
    it(`fires on ${name}`, () => {
      const violations = securityViolations(config)
      assert.ok(
        violations.some((violation) => expected.test(violation)),
        `${expected} not in ${JSON.stringify(violations)}`
      )
    })
  }
})
