import { render } from '@testing-library/react'
import { compile } from 'tailwindcss'
import tailwindIndexCss from 'tailwindcss/index.css?raw'
import { describe, expect, it } from 'vitest'

import { Switch } from './switch'

type Direction = 'ltr' | 'rtl'
type State = 'checked' | 'unchecked'

/**
 * jsdom has no layout and no cascade, so the thumb's position is checked on the CSS Tailwind
 * really emits for the thumb's classes: the last translate-x rule that matches the state and
 * the writing direction wins (every variant here adds the same specificity).
 */
async function thumbOffset(direction: Direction, state: State): Promise<number> {
  const { getByRole } = render(
    <div dir={direction}>
      <Switch aria-label="metrics" checked={state === 'checked'} />
    </div>
  )
  const thumb = getByRole('switch').firstElementChild as HTMLElement
  expect(thumb).toHaveAttribute('data-state', state)

  const compiler = await compile('@import "tailwindcss";', {
    loadStylesheet: async () => ({
      path: 'tailwindcss/index.css',
      base: '',
      content: tailwindIndexCss
    })
  })
  const utilities = compiler.build(thumb.className.split(/\s+/))
  let offset = 0
  for (const [, rule] of utilities.matchAll(/^ {2}\.\S+ \{\n([\s\S]*?)^ {2}\}$/gm)) {
    const translate = rule.match(/--tw-translate-x: calc\(var\(--spacing\) \* (-?\d+)\)/)
    if (!translate) continue
    const ruleState = rule.match(/\[data-state="(\w+)"\]/)?.[1]
    const ruleDirection = rule.match(/:dir\((\w+)\)/)?.[1]
    if (ruleState && ruleState !== state) continue
    if (ruleDirection && ruleDirection !== direction) continue
    offset = Number(translate[1])
  }
  return offset
}

describe('Switch', () => {
  it.each([
    ['ltr', 'unchecked', 0],
    ['ltr', 'checked', 4],
    ['rtl', 'unchecked', 0],
    ['rtl', 'checked', -4]
  ] as const)(
    'in %s moves the %s thumb to the matching end of the track',
    async (dir, state, x) => {
      expect(await thumbOffset(dir, state)).toBe(x)
    }
  )
})
