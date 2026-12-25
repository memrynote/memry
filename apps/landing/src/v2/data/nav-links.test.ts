import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DOCS_URL, FEATURES, YOUTUBE_URL } from '../../lib/constants.ts'
import { PAGE_META } from '../../lib/seo.ts'
import { LEARN_LINKS, USE_CASE_LINKS } from './nav-links.ts'

describe('v2 navigation links', () => {
  it('opens the matching feature or guide for each workflow', () => {
    const destinations = Object.fromEntries(USE_CASE_LINKS.map(({ label, to }) => [label, to]))
    assert.deepEqual(destinations, {
      'Build a second brain': PAGE_META.notes.path,
      'Get things done': PAGE_META.inbox.path,
      'Ask your notes': PAGE_META.aiAgent.path,
      'Plan a project': PAGE_META.tasks.path,
      'Collect research': PAGE_META.webClipper.path,
      'Think on a canvas': FEATURES.find(({ id }) => id === 'canvas')?.docsHref,
      'Organize your notes': `${DOCS_URL}/user-guide/notes/properties-tags`,
      'Developer workflows': PAGE_META.cli.path
    })
  })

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
