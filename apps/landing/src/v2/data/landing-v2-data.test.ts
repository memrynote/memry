import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import { isStandaloneRoute } from '../../lib/standalone-route.ts'
import {
  primaryDownloadForOS,
  V2_DESKTOP_DOWNLOADS,
  V2_MOBILE_DOWNLOADS
} from './download-options.ts'
import {
  AGENT_THREADS,
  CAPTURE_CARDS,
  DEMO_TABS,
  GRAPH_EDGES,
  GRAPH_NODES,
  HERO_ROTATING_WORDS,
  IMPORT_WHEEL_APPS,
  PRICING_PLANS,
  V2_FAQ_ITEMS
} from './landing-v2-data.ts'

describe('landing v2 data and wiring invariants', () => {
  it('references only image assets that exist in apps/landing/public', () => {
    const publicDir = new URL('../../../public', import.meta.url)

    for (const item of HERO_ROTATING_WORDS) {
      const assetPath = new URL(`.${item.iconSrc}`, `${publicDir.href}/`)
      assert.ok(existsSync(assetPath), `Missing hero icon asset: ${item.iconSrc}`)
      const darkAssetPath = new URL(`.${item.darkIconSrc}`, `${publicDir.href}/`)
      assert.ok(existsSync(darkAssetPath), `Missing dark hero icon asset: ${item.darkIconSrc}`)
    }

    for (const tab of DEMO_TABS) {
      const lightPath = new URL(`.${tab.lightSrc}`, `${publicDir.href}/`)
      assert.ok(existsSync(lightPath), `Missing light hero screenshot: ${tab.lightSrc}`)
      const darkPath = new URL(`.${tab.darkSrc}`, `${publicDir.href}/`)
      assert.ok(existsSync(darkPath), `Missing dark hero screenshot: ${tab.darkSrc}`)
      if (tab.companion) {
        const compLight = new URL(`.${tab.companion.lightSrc}`, `${publicDir.href}/`)
        assert.ok(
          existsSync(compLight),
          `Missing light companion screenshot: ${tab.companion.lightSrc}`
        )
        const compDark = new URL(`.${tab.companion.darkSrc}`, `${publicDir.href}/`)
        assert.ok(
          existsSync(compDark),
          `Missing dark companion screenshot: ${tab.companion.darkSrc}`
        )
      }
    }

    for (const app of IMPORT_WHEEL_APPS) {
      const assetPath = new URL(`.${app.logoSrc}`, `${publicDir.href}/`)
      assert.ok(existsSync(assetPath), `Missing import logo asset: ${app.logoSrc}`)
    }

    for (const extraAsset of [
      '/agent-logos/claude.svg',
      '/agent-logos/codex.svg',
      '/agent-logos/antigravity.svg',
      '/agent-logos/ollama.svg',
      '/agent-logos/lmstudio.svg',
      '/founder-h4yfans.jpg',
      '/founder-zeytin.webp',
      '/fonts/switzer-400.woff2',
      '/fonts/switzer-500.woff2',
      '/fonts/switzer-600.woff2',
      '/fonts/switzer-700.woff2',
      '/hero-v2/iphone/light/library.webp',
      '/hero-v2/iphone/dark/library.webp',
      '/hero-v2/iphone/light/notes.webp',
      '/hero-v2/iphone/dark/notes.webp',
      '/hero-v2/ipad/light/notes.webp',
      '/hero-v2/ipad/dark/notes.webp'
    ]) {
      const assetPath = new URL(`.${extraAsset}`, `${publicDir.href}/`)
      assert.ok(existsSync(assetPath), `Missing v2 asset: ${extraAsset}`)
    }
  })

  it('connects every graph edge to declared graph nodes', () => {
    const nodeIds = new Set(GRAPH_NODES.map((node) => node.id))
    for (const [source, target] of GRAPH_EDGES) {
      assert.ok(nodeIds.has(source), `Graph edge source "${source}" is missing from GRAPH_NODES`)
      assert.ok(nodeIds.has(target), `Graph edge target "${target}" is missing from GRAPH_NODES`)
    }
  })

  it('keeps core v2 collections populated and unique', () => {
    assert.equal(DEMO_TABS.length, 8)
    assert.equal(CAPTURE_CARDS.length, 6)
    assert.equal(PRICING_PLANS.length, 4)
    assert.equal(V2_FAQ_ITEMS.length, 8)
    assert.equal(AGENT_THREADS.length, 3)

    for (const item of V2_FAQ_ITEMS) {
      assert.ok(item.question.trim().length > 0)
      assert.ok(item.answer.trim().length > 20)
    }
  })

  it('resolves OS-specific download CTAs and platform dropdown options including iOS Beta and Android Soon', () => {
    assert.deepEqual(primaryDownloadForOS('mac'), {
      label: 'Download for Mac',
      to: '/download/thanks?platform=mac-arm64',
      logo: 'mac'
    })
    assert.deepEqual(primaryDownloadForOS('windows'), {
      label: 'Download for Windows',
      to: '/download/thanks?platform=windows',
      logo: 'windows'
    })
    assert.deepEqual(primaryDownloadForOS('linux'), {
      label: 'Download for Linux',
      to: '/download/thanks?platform=linux',
      logo: 'linux'
    })
    assert.deepEqual(primaryDownloadForOS('ios'), {
      label: 'Download for iOS',
      to: '/ios-beta',
      logo: 'ios'
    })
    assert.deepEqual(primaryDownloadForOS(null), {
      label: 'Download free',
      to: '/download',
      logo: 'fallback'
    })

    assert.equal(V2_DESKTOP_DOWNLOADS.length, 5)
    assert.ok(
      V2_DESKTOP_DOWNLOADS.every((item) => item.to?.startsWith('/download/thanks?platform='))
    )

    const ios = V2_MOBILE_DOWNLOADS.find((item) => item.id === 'ios')
    const android = V2_MOBILE_DOWNLOADS.find((item) => item.id === 'android')
    assert.equal(ios?.to, '/ios-beta')
    assert.equal(ios?.badge, 'Beta')
    assert.equal(android?.to, undefined)
    assert.equal(android?.badge, 'Soon')
  })

  it('keeps /v2 marked standalone in both App.tsx and entry-server.tsx for hydration parity', () => {
    const appSource = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8')
    const serverSource = readFileSync(new URL('../../entry-server.tsx', import.meta.url), 'utf8')

    assert.equal(isStandaloneRoute('/v2'), true)
    assert.equal(isStandaloneRoute('/'), false)
    assert.equal(isStandaloneRoute('/pricing'), true)
    assert.equal(isStandaloneRoute('/tablet'), true)
    assert.match(appSource, /isStandaloneRoute\(/)
    assert.match(serverSource, /isStandaloneRoute\(/)
    assert.match(serverSource, /['"]\/v2['"]\s*:\s*\(\)\s*=>\s*<LandingV2Page\s*\/>/)
    assert.match(serverSource, /['"]\/tablet['"]\s*:\s*\(\)\s*=>\s*<TabletPage\s*\/>/)
  })
})
