// The project hub, ported from Electron's `project-hub.e2e.ts` (Step 21, #3538). Electron's
// `window.api.tasks.*`, `notes.create` and `calendar.createEvent` calls are the `tasks_*`,
// `notes_create` and `calendar_create_event` commands. The hub keeps three promises:
//  - "View all" focuses a category without opening another app tab
//  - the rail closes and reopens from the same control
//  - a linked event leaves for the Calendar
//
// The rail ships behind `PROJECT_RAIL_VISIBLE`, so its block reads the same flag the UI does:
// flipping the flag on turns the assertions back on with it. The flag is read from the renderer
// source, since importing that module would pull the renderer's aliased imports into the e2e
// program.
//
// The exact calendar viewState (focusDate + focusCalendarEventId) is asserted in the
// `open-linked-item` unit test; here we only check the navigation happens.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { createNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { ready, uniqueLabel } from '../tasks/task-specs'

const PROJECT_VIEW_STATE = fileURLToPath(
  new URL('../../../src/renderer/src/pages/project/project-view-state.ts', import.meta.url)
)

function projectRailVisible(): boolean {
  const flag = /export const PROJECT_RAIL_VISIBLE = (true|false)\b/.exec(
    readFileSync(PROJECT_VIEW_STATE, 'utf8')
  )
  if (!flag) throw new Error(`PROJECT_RAIL_VISIBLE not found in ${PROJECT_VIEW_STATE}`)
  return flag[1] === 'true'
}

interface ProjectMutation {
  success: boolean
  error?: string | null
  project?: { id: string } | null
}

interface EventMutation {
  success: boolean
  error?: string | null
  event: { id: string } | null
}

async function linkProjectItem(
  page: Page,
  projectId: string,
  itemType: string,
  itemId: string
): Promise<void> {
  await invoke<ProjectMutation>(page, 'tasks_project_link_item', {
    input: { projectId, itemType, itemId }
  })
}

test.describe('Project hub E2E', () => {
  test('switches tabs in place, toggles the rail, and opens a linked event in the calendar', async ({
    page
  }) => {
    await ready(page)

    const projectName = uniqueLabel('Hub Project')
    const taskTitle = uniqueLabel('Hub Task')
    const noteTitle = uniqueLabel('Hub Note')
    const eventTitle = uniqueLabel('Hub Event')

    const projectResult = await invoke<ProjectMutation>(page, 'tasks_project_create', {
      input: {
        name: projectName,
        description: 'Project hub E2E',
        color: '#6366f1',
        icon: 'FolderKanban',
        statuses: [
          { name: 'To Do', color: '#6b7280', type: 'todo', order: 0 },
          { name: 'Done', color: '#10b981', type: 'done', order: 1 }
        ]
      }
    })
    if (!projectResult.success || !projectResult.project) {
      throw new Error(projectResult.error ?? 'project create failed')
    }
    const projectId = projectResult.project.id

    const statuses = await invoke<{ id: string; name: string }[]>(page, 'tasks_status_list', {
      projectId
    })
    const todo = statuses.find((status) => status.name === 'To Do')
    if (!todo) throw new Error('todo status missing')

    const task = await invoke<{ success: boolean }>(page, 'tasks_create', {
      input: { projectId, statusId: todo.id, title: taskTitle }
    })
    if (!task.success) throw new Error('task create failed')

    // `notes_create` answers the note itself; Electron's envelope failed as a missing id.
    const note = await createNote(page, { title: noteTitle })
    if (!note.id) throw new Error('note create failed')
    await linkProjectItem(page, projectId, 'note', note.id)

    const event = await invoke<EventMutation>(page, 'calendar_create_event', {
      input: {
        title: eventTitle,
        startAt: '2026-08-08T12:00:00.000Z',
        endAt: '2026-08-08T13:00:00.000Z',
        isAllDay: false
      }
    })
    const eventId = event.event?.id
    if (!eventId) throw new Error('event create failed')
    await linkProjectItem(page, projectId, 'calendar_event', eventId)

    expect(projectId).toBeTruthy()

    // Open the project from the sidebar, the way a user reaches its hub. The Projects section
    // starts collapsed on a fresh profile, and a collapsed section keeps its rows out of the
    // accessibility tree.
    const projectsSection = page.locator('button[aria-label^="Projects section, "]')
    await projectsSection.waitFor({ state: 'visible', timeout: 10000 })
    if (((await projectsSection.getAttribute('aria-label')) ?? '').includes('collapsed')) {
      await projectsSection.click()
      await page
        .locator('button[aria-label^="Projects section, expanded"]')
        .waitFor({ state: 'visible', timeout: 5000 })
    }

    await page.getByRole('button', { name: projectName }).first().click()
    // A project opens on its All tab; the Overview tab, with the "View all" links, is one click
    // away.
    await expect(page.getByRole('tab', { name: /^all\b/i })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await page.getByRole('tab', { name: /overview/i }).click()
    await expect(page.getByRole('tab', { name: /overview/i })).toHaveAttribute(
      'aria-selected',
      'true'
    )

    const appTabsBefore = await page.locator('[role="tab"]').count()

    // "View all" on the Tasks section focuses that tab in place.
    await page
      .getByRole('button', { name: /view all/i })
      .first()
      .click()
    await expect(page.getByRole('tab', { name: /tasks/i })).toHaveAttribute('aria-selected', 'true')
    expect(await page.locator('[role="tab"]').count()).toBe(appTabsBefore)

    // The task list is virtualized and `contain: strict`, so it renders nothing unless its parent
    // gives it a definite height. Selecting the tab is not proof the rows are there: assert the
    // seeded task is actually visible.
    await expect(page.getByText(taskTitle)).toBeVisible()

    if (projectRailVisible()) {
      // The rail toggle stays in place while the rail is closed.
      const railToggle = page.getByRole('button', { name: /toggle project details/i })
      await expect(page.getByTestId('project-rail')).toBeVisible()
      await railToggle.click()
      await expect(page.getByTestId('project-rail')).toHaveCount(0)
      await expect(railToggle).toBeVisible()
      await railToggle.click()
      await expect(page.getByTestId('project-rail')).toBeVisible()
    } else {
      // Hidden means hidden: neither the rail nor its toggle reach the user.
      await expect(page.getByTestId('project-rail')).toHaveCount(0)
      await expect(page.getByRole('button', { name: /toggle project details/i })).toHaveCount(0)
    }

    // A linked event leaves the hub for the Calendar.
    let diag: unknown = null
    await page.getByRole('tab', { name: /events/i }).click()
    // DIAGNOSTIC (temporary): which events the click delivers, and where.
    await page.evaluate(() => {
      const log: string[] = []
      ;(window as unknown as { __diag: string[] }).__diag = log
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        document.addEventListener(
          type,
          (seen) => {
            const target = seen.target as HTMLElement
            log.push(
              `${type} ${target.tagName} ${target.getAttribute('aria-label') ?? ''} ${
                (seen as MouseEvent).clientX
              },${(seen as MouseEvent).clientY} trusted=${seen.isTrusted} prevented=${seen.defaultPrevented}`
            )
          },
          true
        )
      }
    })
    const openEvent = page.getByRole('button', {
      name: new RegExp(`open event ${eventTitle}`, 'i')
    })
    const box = await openEvent.boundingBox()
    await openEvent.click()
    diag = {
      box,
      log: await page.evaluate(() => (window as unknown as { __diag: string[] }).__diag),
      atCenter: await page.evaluate(
        (b: { x: number; y: number; width: number; height: number } | null) => {
          if (!b) return null
          const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)
          return el ? `${el.tagName} ${el.getAttribute('aria-label') ?? ''} ${el.className}` : null
        },
        box
      )
    }
    try {
      await expect(page.getByRole('heading', { name: /calendar/i }).first()).toBeVisible()
    } catch (error) {
      // DIAGNOSTIC (temporary): what the page shows when the Calendar heading is missing.
      mkdirSync('test-results/e2e', { recursive: true })
      await page.screenshot({ path: `test-results/e2e/project-hub-${process.platform}.png` })
      const state = await page.evaluate(() => ({
        headings: Array.from(document.querySelectorAll('h1,h2,h3,[role="heading"]')).map(
          (node) => node.textContent
        ),
        tabs: Array.from(document.querySelectorAll('[role="tab"]')).map((node) => [
          node.textContent,
          node.getAttribute('aria-selected')
        ]),
        dialogs: document.querySelectorAll('[role="dialog"]').length,
        bodyPointerEvents: document.body.style.pointerEvents,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        now: new Date().toString()
      }))
      writeFileSync(
        `test-results/e2e/project-hub-${process.platform}.json`,
        JSON.stringify({ ...state, diag }, null, 2)
      )
      throw error
    }
  })
})
