import { describe, expect, it } from 'vitest'

import { stringifyUnknown } from './stringify-unknown'

describe('stringifyUnknown', () => {
  it.each([
    ['null', null, ''],
    ['undefined', undefined, ''],
    ['an empty string', '', ''],
    ['a string', 'In progress', 'In progress'],
    ['an integer', 42, '42'],
    ['a negative float', -1.5, '-1.5'],
    ['NaN', Number.NaN, 'NaN'],
    ['true', true, 'true'],
    ['false', false, 'false'],
    ['a bigint', 9007199254740993n, '9007199254740993'],
    ['a symbol with a description', Symbol('status'), 'status'],
    ['a symbol without a description', Symbol(), 'Symbol()'],
    ['a Date', new Date(Date.UTC(2024, 0, 2, 3, 4, 5, 6)), '2024-01-02T03:04:05.006Z'],
    ['an empty array', [], '[]'],
    ['an array of tags', ['work', 'home'], '["work","home"]'],
    [
      'nested arrays',
      [
        [1, 2],
        ['a', ['b']]
      ],
      '[[1,2],["a",["b"]]]'
    ],
    ['an object', { min: 1, label: 'x' }, '{"min":1,"label":"x"}'],
    ['a function', () => 1, '']
  ])('maps %s to its cell text', (_name, value, expected) => {
    expect(stringifyUnknown(value)).toBe(expected)
  })

  it('returns the object tag for a circular object instead of throwing', () => {
    const circular: Record<string, unknown> = { name: 'loop' }
    circular.self = circular

    expect(stringifyUnknown(circular)).toBe('[object Object]')
  })

  it('returns the object tag for an object holding a bigint instead of throwing', () => {
    expect(stringifyUnknown({ count: 1n })).toBe('[object Object]')
  })
})
