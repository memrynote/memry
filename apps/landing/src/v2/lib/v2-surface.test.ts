import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { runInNewContext } from 'node:vm'

import {
  collectManifestStylesheets,
  V2_THEME_STORAGE_KEY,
  type ViteManifest
} from './v2-surface.ts'

describe('v2 surface bootstrap and prerender CSS wiring', () => {
  it('collects transitive split stylesheets for a dynamic chunk while excluding entry CSS', () => {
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
      '_boot.js': {
        file: 'assets/boot.js',
        imports: ['_V2Shared.js', 'index.html']
      },
      'src/pages/Home.tsx': {
        file: 'assets/Home.js',
        imports: ['index.html']
      }
    }

    assert.deepEqual(collectManifestStylesheets(manifest, '_boot.js'), ['assets/V2Shared-abc.css'])
    assert.deepEqual(collectManifestStylesheets(manifest, 'src/pages/Home.tsx'), [])
  })

  it('sets the surface and the stored theme in index.html before first paint', () => {
    const indexHtml = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8')
    const v2Css = readFileSync(new URL('../v2.css', import.meta.url), 'utf8')

    const bootstrap = indexHtml.split('<script>')[1]?.split('</script>')[0]
    assert.ok(bootstrap)
    const initialTheme = indexHtml.match(/<html [^>]*data-v2-theme="([^"]+)"/)?.[1]
    for (const [saved, expected] of [
      [null, 'dark'],
      ['light', 'light'],
      ['dark', 'dark']
    ]) {
      const dataset = { v2Theme: initialTheme }
      runInNewContext(bootstrap, {
        document: { documentElement: { dataset } },
        localStorage: { getItem: (key: string) => (key === V2_THEME_STORAGE_KEY ? saved : null) },
        matchMedia: () => ({ matches: false })
      })
      assert.equal(dataset.v2Theme, expected)
    }

    assert.ok(indexHtml.includes('<html lang="en" data-surface="v2" data-v2-theme="dark">'))
    assert.match(indexHtml, /html\[data-surface='v2'\]/)
    assert.match(indexHtml, /background-image:\s*none/)
    assert.match(v2Css, /html\[data-v2-theme='dark'\]\s+\.v2-root\s*\{/)
  })
})
