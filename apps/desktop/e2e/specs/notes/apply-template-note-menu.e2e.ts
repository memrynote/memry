// A template applied from the note page's menu (Step 13l-4, #3530), ported from Electron's
// `apply-template-note-menu.e2e.ts` (#2328): the open note takes the template's body, icon, tag
// and property, and shows them. A text property is applied, and Electron's case: a `project`
// property that the project hub then lists the note under (Step 21).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { SELECTORS } from '../../harness/app-helpers'
import { invokeTest } from '../../harness/invoke-test'
import { openFromSidebar } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { createTaskProject } from '../../harness/tasks'
import { test, expect } from '../../harness/test'
import { invoke, vaultStatus } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'

const ICON = '🚀'
const TAG = 'e2e-apply-from-note-menu'

interface NoteView {
  id: string
  path: string
  title: string
  content: string
  tags: string[]
  headerTags: string[]
  properties: Record<string, unknown>
  emoji: string | null
}

const stamp = (): string => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

async function ready(page: Page): Promise<void> {
  expect(await pollUntil(async () => (await vaultStatus(page)).isOpen, { timeoutMs: 30_000 })).toBe(
    true
  )
}

async function applyFromNoteMenu(page: Page, templateName: string): Promise<void> {
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('option', { name: 'Apply Template', exact: true }).click()
  await page.getByPlaceholder('Search templates...').fill(templateName)
  await page
    .getByRole('button', { name: new RegExp(templateName) })
    .first()
    .click()
  const apply = page.getByRole('button', { name: 'Apply Template', exact: true })
  await expect
    .poll(() =>
      apply.evaluate((button: HTMLElement) => {
        const { x, y, width, height } = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      })
    )
    .toBe(true)
  await apply.click()
  await page.getByRole('button', { name: 'Replace content & add template details' }).click()
  await expect(page.getByText('Template applied').first()).toBeVisible({ timeout: 10_000 })
}

async function linkedItemIds(page: Page, projectId: string): Promise<string[]> {
  const links = await invoke<{ itemId: string }[]>(page, 'tasks_project_list_links', {
    id: projectId
  })
  return Array.isArray(links) ? links.map((link) => link.itemId) : []
}

test('the note menu applies a template: its body, icon, tag and property', async ({
  app,
  page,
  testVaultPath
}) => {
  await ready(page)
  const templateName = `Apply From Menu ${stamp()}`
  await invoke(page, 'templates_create', {
    input: {
      name: templateName,
      icon: ICON,
      tags: [TAG],
      properties: [{ name: 'Stage', type: 'text', value: 'Draft' }],
      content: '## From the template'
    }
  })
  const target = await invoke<NoteView>(page, 'notes_create', {
    input: { title: `Apply Template Target ${stamp()}`, content: 'Existing body', folder: 'notes' }
  })
  await openFromSidebar(page, target)
  await invokeTest(app, 'e2e_set_window_rect', {
    label: 'main',
    x: 0,
    y: 0,
    width: 1100,
    height: 500
  })
  await expect.poll(() => page.evaluate(() => window.innerHeight <= 500)).toBe(true)
  await applyFromNoteMenu(page, templateName)

  // The open editor takes the template's body, as it takes an outside edit.
  await expect(page.locator(SELECTORS.noteEditor).first()).toContainText('From the template')
  await expect(page.getByTestId('note-title-icon').first()).toContainText(ICON)
  await expect(
    page.getByRole('list', { name: 'Tags', exact: true }).first().getByRole('option', { name: TAG })
  ).toBeVisible()

  const applied = await invoke<NoteView>(page, 'notes_get', { id: target.id })
  expect(applied).toMatchObject({
    emoji: ICON,
    headerTags: [TAG],
    properties: { Stage: 'Draft' },
    content: '## From the template\n'
  })
  expect(readFileSync(join(testVaultPath, target.path), 'utf8')).toBe(
    `---\ntags:\n  - ${TAG}\nStage: Draft\n---\n## From the template\n`
  )
})

// Electron's case (`apps/desktop/tests/e2e/apply-template-note-menu.e2e.ts:44`): the template's
// project property lands on the note, and the note's property write links it to the project.
test('the note menu applies a template project: the project hub lists the note', async ({
  page
}) => {
  await ready(page)
  const projectName = `Apply Template Project ${stamp()}`
  const projectId = await createTaskProject(page, projectName)
  const templateName = `Apply From Menu ${stamp()}`
  await invoke(page, 'templates_create', {
    input: {
      name: templateName,
      icon: ICON,
      tags: [TAG],
      properties: [{ name: 'project', type: 'project', value: [projectName] }],
      content: '## From the template'
    }
  })
  const target = await invoke<NoteView>(page, 'notes_create', {
    input: { title: `Apply Template Target ${stamp()}`, content: 'Existing body', folder: 'notes' }
  })
  await openFromSidebar(page, target)
  await applyFromNoteMenu(page, templateName)

  await expect(page.getByTestId('note-title-icon').first()).toContainText(ICON)
  await expect(
    page.getByRole('list', { name: 'Tags', exact: true }).first().getByRole('option', { name: TAG })
  ).toBeVisible()

  const applied = await invoke<NoteView>(page, 'notes_get', { id: target.id })
  expect(applied.emoji).toBe(ICON)
  expect(applied.headerTags).toContain(TAG)
  expect(applied.properties.project).toEqual([projectName])

  // The project hub lists the note.
  await expect.poll(() => linkedItemIds(page, projectId), { timeout: 10_000 }).toContain(target.id)
})
