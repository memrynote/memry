import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DOCS_URL, YOUTUBE_URL } from '../../lib/constants.ts'
import { PAGE_META } from '../../lib/seo.ts'
import { LEARN_LINKS } from './nav-links.ts'

describe('v2 navigation links', () => {
  it('keeps Testimonials with the other Learn destinations', () => {
    const destinations = Object.fromEntries(LEARN_LINKS.map(({ label, to }) => [label, to]))
    assert.deepEqual(destinations, {
      Documentation: DOCS_URL,
      YouTube: YOUTUBE_URL,
      Blog: PAGE_META.blog.path,
      Compare: PAGE_META.compare.path,
      Testimonials: PAGE_META.testimonials.path
    })
  })
})
