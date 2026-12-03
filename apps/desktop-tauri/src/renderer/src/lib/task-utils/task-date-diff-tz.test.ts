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

// 2026 transitions: Berlin and Beirut spring Mar 29, fall Oct 25; New York and Havana spring Mar 8,
// fall Nov 1; Santiago fall Apr 5, spring Sep 6; Sydney and Adelaide fall Apr 5, spring Oct 4.
// Santiago, Havana and Beirut spring forward at midnight, so startOfDay of that day is 01:00.
// Calendar days do not depend on the zone, so every zone expects the same counts.
const SPANS: Record<string, [later: Day, earlier: Day, days: number]> = {
  'Mar 1 -> Apr 2': [[2026, 3, 2], [2026, 2, 1], 32],
  'Apr 2 -> Mar 1': [[2026, 2, 1], [2026, 3, 2], -32],
  'Mar 8 -> Mar 10': [[2026, 2, 10], [2026, 2, 8], 2],
  'Mar 7 -> Mar 8': [[2026, 2, 8], [2026, 2, 7], 1],
  'Mar 8 -> Mar 7': [[2026, 2, 7], [2026, 2, 8], -1],
  'Mar 29 -> Mar 31': [[2026, 2, 31], [2026, 2, 29], 2],
  'Mar 29 -> Mar 28': [[2026, 2, 28], [2026, 2, 29], -1],
  'Mar 28 -> Mar 30': [[2026, 2, 30], [2026, 2, 28], 2],
  'Apr 5 -> Apr 7': [[2026, 3, 7], [2026, 3, 5], 2],
  'Apr 6 -> Apr 4': [[2026, 3, 4], [2026, 3, 6], -2],
  'Sep 6 -> Sep 8': [[2026, 8, 8], [2026, 8, 6], 2],
  'Sep 6 -> Sep 5': [[2026, 8, 5], [2026, 8, 6], -1],
  'Oct 4 -> Oct 6': [[2026, 9, 6], [2026, 9, 4], 2],
  'Oct 5 -> Oct 3': [[2026, 9, 3], [2026, 9, 5], -2],
  'Oct 24 -> Oct 26': [[2026, 9, 26], [2026, 9, 24], 2],
  'Oct 26 -> Oct 24': [[2026, 9, 24], [2026, 9, 26], -2],
  'Oct 31 -> Nov 2': [[2026, 10, 2], [2026, 9, 31], 2],
  'Nov 2 -> Oct 31': [[2026, 9, 31], [2026, 10, 2], -2],
  'same day Mar 8': [[2026, 2, 8], [2026, 2, 8], 0],
  'same day Mar 29': [[2026, 2, 29], [2026, 2, 29], 0],
  'same day Sep 6': [[2026, 8, 6], [2026, 8, 6], 0],
  'same day Nov 1': [[2026, 10, 1], [2026, 10, 1], 0]
}

/** differenceInCalendarDays(startOfDay(later), startOfDay(earlier)) for every span, in `tz`. */
function spansInTz(tz: string): Record<string, number> {
  const source = `
    const { differenceInCalendarDays, startOfDay } = await import(${JSON.stringify(MODULE_URL)})
    const spans = ${JSON.stringify(SPANS)}
    const day = ([y, m, d]) => startOfDay(new Date(y, m, d, 12))
    const result = {}
    for (const [label, [later, earlier]] of Object.entries(spans)) {
      result[label] = differenceInCalendarDays(day(later), day(earlier))
    }
    process.stdout.write(JSON.stringify(result))
  `
  return runInTz(tz, source)
}

const EXPECTED = Object.fromEntries(
  Object.entries(SPANS).map(([label, [, , days]]) => [label, days])
)

describe('differenceInCalendarDays between local midnights', () => {
  it.each([
    'Europe/Berlin',
    'America/New_York',
    'America/Santiago',
    'America/Havana',
    'Asia/Beirut',
    'Australia/Sydney',
    'Australia/Adelaide',
    'Europe/Istanbul',
    'UTC'
  ])('counts calendar days across DST changes in %s', (tz) => {
    expect(spansInTz(tz)).toEqual(EXPECTED)
  })
})
