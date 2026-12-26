// In-page drag and drop on the day panel, the surface of #3547's `dnd-surfaces` list (tree, tab
// strip, split edges, canvas, day panel) that no spec drove. The others are covered where they
// live: the notes tree in `notes/sidebar-folder-drag.e2e.ts`, the tab strip and split edges in
// `shell/tab-drag.e2e.ts`, the canvas in `canvas/canvas-cards.e2e.ts` and
// `canvas/canvas-editing.e2e.ts`. Electron has no spec for any of them.
//
// The day panel shows the selected day as a timeline over an Unscheduled list (both dnd-kit,
// `components/day-panel/day-timeline/`). A row dropped on the timeline takes the slot under the
// pointer as its time; a block dropped on the list loses its time and keeps its day. The drags go
// through `PointerDrag`: the WebDriver pointer reaches WKWebView with `buttons` 0, so a
// PointerSensor never activates from it. A task block dragged out of a note is an HTML5 drag
// (`use-native-task-drop.ts`), which `day-timeline.test.tsx` covers.
import { ensureDayPanelOpen, navigateTo, waitForAppReady } from '../../harness/app-helpers'
import { vaultOpen } from '../../harness/notes'
import { PointerDrag, type Point } from '../../harness/pointer-drag'
import type { Page } from '../../harness/pw-compat/page'
import { createTaskProject } from '../../harness/tasks'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

/** `TIMELINE_HOUR_HEIGHT` of `day-timeline/timeline-layout.ts`. */
const HOUR_PX = 44

const PANEL = '[data-slot="day-panel-inner"]'
const SCROLLER = `${PANEL} [data-testid="day-timeline-scroll"]`
const listRow = (taskId: string) =>
  `${PANEL} [data-testid="day-panel-task"][data-task-id="${taskId}"]`
const block = (taskId: string) => `${PANEL} [data-testid="timeline-task"][data-task-id="${taskId}"]`

interface TaskTime {
  dueDate: string | null
  dueTime: string | null
}

const taskTime = async (page: Page, id: string): Promise<TaskTime | null> => {
  const task = await invoke<TaskTime | null>(page, 'tasks_get', { id })
  return task && { dueDate: task.dueDate?.slice(0, 10) ?? null, dueTime: task.dueTime }
}

/** The renderer's today, the day the day panel opens on. */
const rendererToday = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  })

/** A task due on `date`, at `dueTime` or with no time. */
async function seedTask(
  page: Page,
  title: string,
  date: string,
  dueTime: string | null
): Promise<string> {
  const projectId = await createTaskProject(page, `Day Panel ${title}`)
  const result = await invoke<{ success: boolean; error?: string | null; task?: { id: string } }>(
    page,
    'tasks_create',
    { input: { projectId, title, dueDate: date, dueTime } }
  )
  if (!result.success || !result.task) throw new Error(result.error ?? 'task failed')
  return result.task.id
}

/** Opens the day panel on today. */
async function openDayPanel(page: Page): Promise<void> {
  await waitForAppReady(page)
  await vaultOpen(page)
  await navigateTo(page, 'inbox')
  await ensureDayPanelOpen(page)
  await expect(page.locator(SCROLLER)).toBeVisible()
}

/**
 * Centers the timeline in the panel and scrolls it so `hour` is its top row, and answers its
 * scroll offset. The timeline scrolls itself to the current hour when it mounts, which can leave
 * a slot in the 32 px band where a drag auto-scrolls it.
 */
const scrollTimelineTo = (page: Page, hour: number): Promise<number> =>
  page.evaluate(
    ({ selector, top }: { selector: string; top: number }) => {
      const scroller = document.querySelector(selector)
      if (!scroller) throw new Error('no timeline')
      // The panel scrolls too: on a short window the Unscheduled list starts below its fold.
      scroller.scrollIntoView({ block: 'center' })
      scroller.scrollTop = top
      return scroller.scrollTop
    },
    { selector: SCROLLER, top: hour * HOUR_PX }
  )

const timelineScrollTop = (page: Page): Promise<number> =>
  page.evaluate((selector: string) => document.querySelector(selector)?.scrollTop ?? -1, SCROLLER)

/** `HH:MM`, as tasks store a time. */
const clock = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

/**
 * A point of the element `selector` matches, in client pixels: `xFraction` across, and `yPx` down
 * from its top (its middle when omitted). The element must be the one hit there: a point scrolled
 * out of the panel would send the drag's events to whatever covers it.
 */
function pointIn(page: Page, selector: string, xFraction = 0.5, yPx?: number): Promise<Point> {
  return page.evaluate(
    ({ sel, fx, dy }: { sel: string; fx: number; dy: number | null }) => {
      const element = document.querySelector(sel)
      const box = element?.getBoundingClientRect()
      if (!element || !box) throw new Error(`no element for ${sel}`)
      const point = { x: box.left + box.width * fx, y: box.top + (dy ?? box.height / 2) }
      if (!element.contains(document.elementFromPoint(point.x, point.y))) {
        throw new Error(`${sel} is not hit at ${point.x},${point.y}`)
      }
      return point
    },
    { sel: selector, fx: xFraction, dy: yPx ?? null }
  )
}

/**
 * Where the pointer goes so a drag grabbed at `grab` drops its top edge on `minutes` of the
 * timeline: the timeline reads the slot as the pointer's height over the hour column, less where
 * the row was grabbed (`use-timeline-drag.ts` `getSlotOffsetY`). Read from live layout, after the
 * drag has moved, so a scroll on the way is counted.
 */
function slotPoint(page: Page, minutes: number, grabOffsetY: number): Promise<Point> {
  return page.evaluate(
    ({ selector, offsetPx }: { selector: string; offsetPx: number }) => {
      const column = document.querySelector(selector)?.firstElementChild?.children[1]
      const box = column?.getBoundingClientRect()
      if (!box) throw new Error('no hour column')
      return { x: box.left + box.width / 2, y: box.top + offsetPx }
    },
    { selector: SCROLLER, offsetPx: (minutes / 60) * HOUR_PX + grabOffsetY }
  )
}

/** The grab point's height over the top of the element `selector` matches. */
const grabOffset = (page: Page, selector: string, grab: Point): Promise<number> =>
  page.evaluate(
    ({ sel, y }: { sel: string; y: number }) =>
      y - (document.querySelector(sel)?.getBoundingClientRect().top ?? y),
    { sel: selector, y: grab.y }
  )

test.describe('day panel', () => {
  test('an Unscheduled row dropped on the timeline is scheduled at that slot', async ({ page }) => {
    await openDayPanel(page)
    const today = await rendererToday(page)
    const taskId = await seedTask(page, 'Drop on a slot', today, null)
    await expect(page.locator(listRow(taskId))).toBeVisible({ timeout: 15_000 })
    await expect(page.locator(block(taskId))).toHaveCount(0)

    // 08:00 at the top puts 10:00 two hours (88 px) down the 264 px viewport, clear of both
    // auto-scroll bands.
    const scrollTop = await scrollTimelineTo(page, 8)
    const target = 10 * 60
    // Grabbed 2 px below its top edge. The timeline means to subtract the grab height from the
    // pointer, but reads it from dnd-kit's `active.rect.current.initial`, which is still null in
    // `onDragStart` (`use-timeline-drag.ts`), so the slot is the pointer's. Near the top edge both
    // readings fall in the same 30-minute slot.
    const grab = await pointIn(page, listRow(taskId), 0.75, 2)
    const offset = await grabOffset(page, listRow(taskId), grab)
    const drag = await PointerDrag.press(page, grab)
    // Out to the side first: crossing the timeline's bottom edge would auto-scroll it.
    const scroller = await page.locator(SCROLLER).boundingBox()
    if (!scroller) throw new Error('no timeline')
    await drag.glide({ x: scroller.x - 24, y: grab.y }, 6)
    const outside = { x: scroller.x - 24, y: (await slotPoint(page, target, offset)).y }
    await drag.glide(outside, 8)
    const slot = await slotPoint(page, target, offset)
    await drag.glide(slot, 8)
    await expect(page.locator(`${PANEL} [data-testid="timeline-drop-preview"]`)).toBeVisible()
    // The slot math holds only while nothing has scrolled under the pointer: neither the timeline
    // (its own edge auto-scroll) nor the panel around it.
    expect(await timelineScrollTop(page)).toBe(scrollTop)
    expect(await slotPoint(page, target, offset)).toEqual(slot)
    await drag.release()

    await expect
      .poll(() => taskTime(page, taskId))
      .toEqual({ dueDate: today, dueTime: clock(target) })
    await expect(page.locator(block(taskId))).toHaveAttribute('data-start', clock(target))
    await expect(page.locator(listRow(taskId))).toHaveCount(0)
  })

  test('a timeline block dropped on the Unscheduled list loses its time and keeps its day', async ({
    page
  }) => {
    await openDayPanel(page)
    const today = await rendererToday(page)
    const taskId = await seedTask(page, 'Drop on the list', today, '10:00')
    await expect(page.locator(block(taskId))).toHaveAttribute('data-start', '10:00', {
      timeout: 15_000
    })
    await expect(page.locator(listRow(taskId))).toHaveCount(0)
    await scrollTimelineTo(page, 8)

    // Grabbed right of the completion checkbox and above the bottom-edge resize handle.
    const grab = await pointIn(page, block(taskId), 0.75)
    const list = `${PANEL} [data-testid="day-panel-task-list"]`
    const drag = await PointerDrag.press(page, grab)
    await drag.glide({ x: grab.x, y: grab.y + 12 }, 4)
    await drag.glide(await pointIn(page, list), 12)
    await drag.release()

    await expect.poll(() => taskTime(page, taskId)).toEqual({ dueDate: today, dueTime: null })
    await expect(page.locator(listRow(taskId))).toBeVisible()
    await expect(page.locator(block(taskId))).toHaveCount(0)
  })
})
