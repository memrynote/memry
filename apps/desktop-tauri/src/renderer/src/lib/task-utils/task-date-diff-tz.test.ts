import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { runInTz } from '../test-support/run-in-tz'

// The renderer project cannot move its own clock (see run-in-tz.ts), so the DST spans run in a
// child `node` with a real TZ.
const MODULE_URL = pathToFileURL(
  resolve(dirname(expect.getState().testPath!), 'task-date-utils.ts')
).href

type Day = [number, number, number]

/** differenceInDays(startOfDay(later), startOfDay(earlier)) for local calendar days in `tz`. */
function daysBetweenInTz(tz: string, later: Day, earlier: Day): number {
  const source = `
    const { differenceInDays, startOfDay } = await import(${JSON.stringify(MODULE_URL)})
    const later = startOfDay(new Date(${later.join(', ')}, 12))
    const earlier = startOfDay(new Date(${earlier.join(', ')}, 12))
    process.stdout.write(JSON.stringify(differenceInDays(later, earlier)))
  `
  return runInTz(tz, source)
}

// Spring forward: Berlin 2026-03-29, New York 2026-03-08. Fall back: Berlin 2026-10-25,
// New York 2026-11-01. Istanbul and UTC have no DST and pin the unchanged baseline.
describe.each(['Europe/Berlin', 'America/New_York', 'Europe/Istanbul', 'UTC'])(
  'differenceInDays between local midnights in %s',
  (tz) => {
    it('counts a span across spring forward in full', () => {
      expect(daysBetweenInTz(tz, [2026, 3, 2], [2026, 2, 1])).toBe(32)
      expect(daysBetweenInTz(tz, [2026, 2, 1], [2026, 3, 2])).toBe(-32)
    })

    it('counts a span across fall back in full', () => {
      expect(daysBetweenInTz(tz, [2026, 9, 26], [2026, 9, 24])).toBe(2)
      expect(daysBetweenInTz(tz, [2026, 10, 2], [2026, 9, 31])).toBe(2)
      expect(daysBetweenInTz(tz, [2026, 9, 24], [2026, 9, 26])).toBe(-2)
      expect(daysBetweenInTz(tz, [2026, 9, 31], [2026, 10, 2])).toBe(-2)
    })

    it('reports 0 for the same day, including a DST day', () => {
      expect(daysBetweenInTz(tz, [2026, 2, 29], [2026, 2, 29])).toBe(0)
      expect(daysBetweenInTz(tz, [2026, 10, 1], [2026, 10, 1])).toBe(0)
    })
  }
)
