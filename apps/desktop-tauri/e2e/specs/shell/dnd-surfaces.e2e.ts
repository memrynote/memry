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

/** Opens the day panel on today, with the timeline scrolled so 08:00 is its top row. */
async function openDayPanel(page: Page): Promise<void> {
  await waitForAppReady(page)
  await vaultOpen(page)
  await navigateTo(page, 'inbox')
  await ensureDayPanelOpen(page)
  await expect(page.locator(SCROLLER)).toBeVisible()
  await page.evaluate(
    ({ selector, top }: { selector: string; top: number }) => {
      const scroller = document.querySelector(selector)
      if (scroller) scroller.scrollTop = top
    },
    { selector: SCROLLER, top: 8 * HOUR_PX }
  )
}

/** The middle of the element `selector` matches, in client pixels. */
function centerOf(page: Page, selector: string, xFraction = 0.5): Promise<Point> {
  return page.evaluate(
    ({ sel, fx }: { sel: string; fx: number }) => {
      const box = document.querySelector(sel)?.getBoundingClientRect()
      if (!box) throw new Error(`no element for ${sel}`)
      return { x: box.left + box.width * fx, y: box.top + box.height / 2 }
    },
    { sel: selector, fx: xFraction }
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

    const grab = await centerOf(page, listRow(taskId), 0.75)
    const offset = await grabOffset(page, listRow(taskId), grab)
    const drag = await PointerDrag.press(page, grab)
    // Out to the side first: crossing the timeline's bottom edge would auto-scroll it.
    const scroller = await page.locator(SCROLLER).boundingBox()
    if (!scroller) throw new Error('no timeline')
    await drag.glide({ x: scroller.x - 24, y: grab.y }, 6)
    const outside = { x: scroller.x - 24, y: (await slotPoint(page, 10 * 60, offset)).y }
    await drag.glide(outside, 8)
    await drag.glide(await slotPoint(page, 10 * 60, offset), 8)
    // Once more from fresh layout, in case anything scrolled during the last glide.
    await drag.glide(await slotPoint(page, 10 * 60, offset), 1)
    await expect(page.locator(`${PANEL} [data-testid="timeline-drop-preview"]`)).toBeVisible()
    await drag.release()

    await expect.poll(() => taskTime(page, taskId)).toEqual({ dueDate: today, dueTime: '10:00' })
    await expect(page.locator(block(taskId))).toHaveAttribute('data-start', '10:00')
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

    // Grabbed right of the completion checkbox and above the bottom-edge resize handle.
    const grab = await centerOf(page, block(taskId), 0.75)
    const list = `${PANEL} [data-testid="day-panel-task-list"]`
    const drag = await PointerDrag.press(page, grab)
    await drag.glide({ x: grab.x, y: grab.y + 12 }, 4)
    await drag.glide(await centerOf(page, list), 12)
    await drag.release()

    await expect.poll(() => taskTime(page, taskId)).toEqual({ dueDate: today, dueTime: null })
    await expect(page.locator(listRow(taskId))).toBeVisible()
    await expect(page.locator(block(taskId))).toHaveCount(0)
  })
})
