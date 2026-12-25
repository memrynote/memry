import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import { isStandaloneRoute } from '../../lib/standalone-route.ts'
import {
  collectManifestStylesheets,
  V2_STYLESHEET_MANIFEST_ENTRY,
  V2_THEME_STORAGE_KEY,
  type ViteManifest
} from './v2-surface.ts'

describe('v2 surface bootstrap and prerender CSS wiring', () => {
  it('treats non-root routes as v2 standalone surfaces and keeps root on v1', () => {
    assert.equal(isStandaloneRoute('/v2'), true)
    assert.equal(isStandaloneRoute('/v2/'), true)
    assert.equal(isStandaloneRoute('/features'), true)
    assert.equal(isStandaloneRoute('/testimonials'), true)
    assert.equal(isStandaloneRoute('/pricing'), true)
    assert.equal(isStandaloneRoute('/'), false)
  })

  it('collects transitive split stylesheets for lazy routes while excluding entry CSS', () => {
    const manifest: ViteManifest = {
      'index.html': {
        file: 'assets/index.js',
        css: ['assets/index-entry.css']
      },
      '_V2Shared.js': {
        file: 'assets/V2Shared.js',
        css: ['assets/V2Shared-abc.css'],
        imports: ['index.html']
      },
      [V2_STYLESHEET_MANIFEST_ENTRY]: {
        file: 'assets/LandingV2.js',
        imports: ['_V2Shared.js', 'index.html']
      },
      'src/pages/Home.tsx': {
        file: 'assets/Home.js',
        imports: ['index.html']
      }
    }

    assert.deepEqual(collectManifestStylesheets(manifest, V2_STYLESHEET_MANIFEST_ENTRY), [
      'assets/V2Shared-abc.css'
    ])
    assert.deepEqual(collectManifestStylesheets(manifest, 'src/pages/Home.tsx'), [])
  })

  it('keeps index.html pre-paint surface detection aligned with standalone v2 theme storage', () => {
    const indexHtml = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8')
    const v2Css = readFileSync(new URL('../v2.css', import.meta.url), 'utf8')

    assert.ok(indexHtml.includes("if (p !== '/')"))
    assert.ok(indexHtml.includes(`localStorage.getItem('${V2_THEME_STORAGE_KEY}')`))
    assert.match(indexHtml, /html\[data-surface='v2'\]/)
    assert.match(indexHtml, /background-image:\s*none/)
    assert.match(v2Css, /html\[data-v2-theme='dark'\]\s+\.v2-root\s*\{/)
  })
})
