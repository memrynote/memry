import { expect, it } from 'vitest'
import { maskCodeAcrossLines } from './code-mask'

it('keeps every byte outside code, a control character included', () => {
  expect(maskCodeAcrossLines('x\u0001y\u0002z `a~` ~')).toBe('x\u0001y\u0002z      ~')
})
