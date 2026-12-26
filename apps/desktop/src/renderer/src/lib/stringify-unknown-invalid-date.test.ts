import { describe, expect, it } from 'vitest'

import { stringifyUnknown } from './stringify-unknown'

describe('stringifyUnknown with an invalid Date', () => {
  it('returns empty cell text instead of throwing', () => {
    expect(stringifyUnknown(new Date('invalid'))).toBe('')
  })
})
