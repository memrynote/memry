import { FNS as blocks } from './blocks'
import { FNS as critic } from './critic'
import { FNS as markers } from './markers'
import { fixed, FNS as text } from './text'

/**
 * Every function-level oracle of stage 4, by name. Names are unique across layers.
 * Each runs through `fixed`, so a placeholder's random word shows as `FIXED_WORD`.
 */
export const FNS: Record<string, (...args: never[]) => unknown> = Object.fromEntries(
  Object.entries({ ...text, ...markers, ...blocks, ...critic }).map(([name, fn]) => [
    name,
    fixed(fn)
  ])
)
