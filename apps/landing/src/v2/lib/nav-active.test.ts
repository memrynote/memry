import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { LEARN_LINKS } from '../data/nav-links.ts'
import { PRODUCT_APPS, PRODUCT_FEATURES, PRODUCT_SHORTCUTS } from '../data/product-menu.ts'
import { findActiveProductItem, isNavDestinationActive } from './nav-active.ts'

describe('v2 navigation active state matching', () => {
  it('selects the matching product or app item for every internal product route', () => {
    for (const item of [...PRODUCT_FEATURES, ...PRODUCT_APPS]) {
      if (item.to === null) continue
      assert.equal(findActiveProductItem(item.to)?.id, item.id)
      assert.equal(findActiveProductItem(`${item.to}/`)?.id, item.id)
    }
  })

  it('selects the parent product item when on a related tool route', () => {
    assert.equal(findActiveProductItem('/features/web-clipper')?.id, 'inbox')
    assert.equal(findActiveProductItem('/cli')?.id, 'integrations')
  })

  it('returns null when on routes outside the product preview list', () => {
    assert.equal(findActiveProductItem('/v2'), null)
    assert.equal(findActiveProductItem('/features'), null)
    assert.equal(findActiveProductItem('/pricing'), null)
    assert.equal(findActiveProductItem('/blog'), null)
  })

  it('matches exact routes, trailing slashes, and hash shortcuts without false positives', () => {
    assert.equal(isNavDestinationActive('/features/inbox', '/features/inbox'), true)
    assert.equal(isNavDestinationActive('/features/inbox', '/features/inbox/'), true)
    assert.equal(isNavDestinationActive('/features', '/features'), true)
    assert.equal(isNavDestinationActive('/features', '/features/inbox'), false)

    for (const group of PRODUCT_SHORTCUTS) {
      for (const link of group.links) {
        if (link.to.includes('#')) {
          const [path, fragment] = link.to.split('#')
          assert.equal(isNavDestinationActive(link.to, path, `#${fragment}`), true)
          assert.equal(isNavDestinationActive(link.to, path, ''), false)
          assert.equal(isNavDestinationActive(link.to, path, '#other'), false)
        } else {
          assert.equal(isNavDestinationActive(link.to, link.to), true)
        }
      }
    }
  })

  it('matches blog posts under Blog and alternative pages under Compare', () => {
    assert.equal(isNavDestinationActive('/blog', '/blog'), true)
    assert.equal(
      isNavDestinationActive('/blog', '/blog/what-end-to-end-encrypted-notes-actually-means'),
      true
    )
    assert.equal(isNavDestinationActive('/compare', '/compare'), true)
    assert.equal(isNavDestinationActive('/compare', '/obsidian-alternative'), true)
    assert.equal(isNavDestinationActive('/testimonials', '/testimonials'), true)
    assert.equal(isNavDestinationActive('/testimonials', '/blog'), false)
  })

  it('never marks external links as active and matches every internal Learn link', () => {
    for (const item of LEARN_LINKS) {
      if (item.to.startsWith('https://')) {
        assert.equal(isNavDestinationActive(item.to, '/features/notes'), false)
      } else {
        assert.equal(isNavDestinationActive(item.to, item.to), true)
      }
    }
  })
})
