import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { parseQuickTask } from './quick-add-parser.ts'

describe('parseQuickTask', () => {
  it('parses the default natural-language quick-add string into colored segments and chips', () => {
    const parsed = parseQuickTask('Call Mom @sunday 6pm !high +Family every week')

    assert.equal(parsed.title, 'Call Mom')
    assert.equal(parsed.dateLabel, 'Sun, 6:00 PM')
    assert.equal(parsed.priorityLabel, 'High')
    assert.equal(parsed.projectLabel, 'Family')
    assert.equal(parsed.repeatLabel, 'Repeats weekly')
    assert.deepEqual(
      parsed.segments.filter((segment) => segment.kind !== 'text'),
      [
        { kind: 'date', raw: '@sunday 6pm' },
        { kind: 'priority', raw: '!high' },
        { kind: 'project', raw: '+Family' },
        { kind: 'repeat', raw: 'every week' }
      ]
    )
  })

  it('extracts tags and wikilinks alongside plain text', () => {
    const parsed = parseQuickTask('Book ferry @tomorrow 9:30am #travel [[Lisbon Notes]]')

    assert.equal(parsed.title, 'Book ferry')
    assert.equal(parsed.dateLabel, 'Tomorrow, 9:30 AM')
    assert.deepEqual(parsed.tags, ['#travel'])
    assert.equal(parsed.linkedNote, 'Lisbon Notes')
  })

  it('handles plain text with no structured tokens', () => {
    const parsed = parseQuickTask('Buy basil and lemons')

    assert.equal(parsed.title, 'Buy basil and lemons')
    assert.equal(parsed.dateLabel, null)
    assert.equal(parsed.priorityLabel, null)
    assert.equal(parsed.projectLabel, null)
    assert.equal(parsed.repeatLabel, null)
    assert.deepEqual(parsed.tags, [])
    assert.equal(parsed.linkedNote, null)
  })
})
