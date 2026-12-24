import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, it, expect, vi } from 'vitest'
import { openLinkedEvent } from './open-linked-item'
import { runInTz } from '@/lib/test-support/run-in-tz'

/**
 * Renderer workers ignore a runtime `process.env.TZ`, and CI sits at UTC, where the UTC day and
 * the local day agree. So the zone cases call `openLinkedEvent` in a child `node` with a real `TZ`
 * (`runInTz`). Bare node does not know the `@/` alias or extensionless specifiers, so a resolve
 * hook maps both to the renderer's `.ts` sources.
 */
const SRC_URL = pathToFileURL(resolve(dirname(expect.getState().testPath!), '../..') + '/').href
const MODULE_URL = new URL('pages/project/open-linked-item.ts', SRC_URL).href
const RESOLVE_HOOK = `
  export async function resolve(specifier, context, next) {
    if (specifier.startsWith('@/')) return next(new URL(specifier.slice(2) + '.ts', ${JSON.stringify(SRC_URL)}).href, context)
    if (specifier.startsWith('.') && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + '.ts', context)
    return next(specifier, context)
  }
`

function focusDateIn(tz: string, startAt: string): string | null {
  const source = `
    import { register } from 'node:module'
    register('data:text/javascript,' + encodeURIComponent(${JSON.stringify(RESOLVE_HOOK)}))
    const { openLinkedEvent } = await import(${JSON.stringify(MODULE_URL)})
    let focusDate = null
    openLinkedEvent(
      { id: 'e1', title: 'Review', startAt: ${JSON.stringify(startAt)}, endAt: null, isAllDay: false },
      (tab) => { focusDate = tab.viewState.focusDate },
      1
    )
    process.stdout.write(JSON.stringify(focusDate))
  `
  return runInTz(tz, source)
}

describe('openLinkedEvent', () => {
  it('opens the calendar on the event day with the event focused', () => {
    const openTab = vi.fn()

    openLinkedEvent(
      {
        id: 'e1',
        title: 'Review',
        startAt: '2026-08-08T14:00:00.000Z',
        endAt: null,
        isAllDay: false
      },
      openTab,
      1_700_000_000
    )

    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'calendar',
        path: '/calendar',
        viewState: {
          focusCalendarEventId: 'e1',
          focusDate: '2026-08-08',
          focusedAt: 1_700_000_000
        }
      })
    )
  })

  it('does nothing when the event has no start date to focus', () => {
    const openTab = vi.fn()

    openLinkedEvent(
      { id: 'e2', title: 'Undated', startAt: '', endAt: null, isAllDay: true },
      openTab,
      1
    )

    expect(openTab).not.toHaveBeenCalled()
  })
  it('does nothing when the start is not a parseable instant', () => {
    const openTab = vi.fn()

    openLinkedEvent(
      { id: 'e3', title: 'Broken', startAt: 'not-a-date', endAt: null, isAllDay: false },
      openTab,
      1
    )

    expect(openTab).not.toHaveBeenCalled()
  })

  it('focuses the local day east of UTC, where the UTC day is still yesterday', () => {
    // 00:00 on 08-08 in Istanbul (UTC+3).
    expect(focusDateIn('Europe/Istanbul', '2026-08-07T21:00:00.000Z')).toBe('2026-08-08')
  })

  it('focuses the local day west of UTC, where the UTC day is already tomorrow', () => {
    // 20:00 on 08-08 in Los Angeles (UTC-7).
    expect(focusDateIn('America/Los_Angeles', '2026-08-09T03:00:00.000Z')).toBe('2026-08-08')
  })
})
