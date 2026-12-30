import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { USE_CASES } from '../../lib/constants.ts'
import { PAGE_META } from '../../lib/seo.ts'
import { V2_MOBILE_DOWNLOADS } from './download-options.ts'
import { PRODUCT_APPS, PRODUCT_FEATURES, PRODUCT_SHORTCUTS } from './product-menu.ts'

describe('v2 navigation destinations', () => {
  it('opens the matching feature pages and keeps the two tools in context', () => {
    const items = [...PRODUCT_FEATURES, ...PRODUCT_APPS]
    const destinations = Object.fromEntries(items.map((item) => [item.id, item.to]))
    assert.deepEqual(destinations, {
      notes: PAGE_META.notes.path,
      inbox: PAGE_META.inbox.path,
      tasks: PAGE_META.tasks.path,
      journal: PAGE_META.journal.path,
      calendar: PAGE_META.calendar.path,
      agent: PAGE_META.aiAgent.path,
      mobile: V2_MOBILE_DOWNLOADS.find((item) => item.id === 'ios')?.to,
      tablet: '/tablet',
      integrations: null
    })
    const tools = items.flatMap((item) => ('related' in item ? [[item.id, item.related.to]] : []))
    assert.deepEqual(Object.fromEntries(tools), {
      inbox: PAGE_META.webClipper.path,
      integrations: PAGE_META.cli.path
    })
  })

  it('links personas to their own sections and both paid shortcuts to pricing', () => {
    const shortcuts = PRODUCT_SHORTCUTS.flatMap((group) => [...group.links])
    for (const label of ['Students', 'Writers', 'ADHD']) {
      const section = USE_CASES.find(({ id }) => id === label.toLowerCase())
      assert.ok(section)
      assert.equal(
        shortcuts.find((link) => link.label === label)?.to,
        `${PAGE_META.useCases.path}#${section.id}`
      )
    }
    for (const label of ['Pro', 'Believer']) {
      assert.equal(shortcuts.find((link) => link.label === label)?.to, PAGE_META.pricing.path)
    }
  })
})
