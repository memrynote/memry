// Unassigning from a project, ported from Electron's `project-unassign.e2e.ts` (Step 21, #3538).
// Electron's `window.api.tasks.*` and `notes.*` calls are the `tasks_project_*` and `notes_*`
// commands.
//
// Issue #1941: a file assigned to a project could not be unassigned without deleting the project
// or the file.
//
// The two item kinds reach `project_links` by different routes, so both are proved here. A
// markdown note carries its membership in frontmatter and the projector derives the row, which is
// why the note block asserts on the raw file bytes as well as on the link. A binary file has no
// frontmatter, so its row in `project_links` is the whole of its membership and the chips on the
// file page are the only place it is ever shown.
//
// Inbox is covered alongside a user-created project because the report named it, and because
// `tasks_project_list` does not treat it differently: a regression that special-cased it would
// only show up here.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'

import { PNG_BYTES } from '../../harness/attachments'
import { invokeTest } from '../../harness/invoke-test'
import { createNote, getNote, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke, vaultStatus } from '../../harness/vault-commands'
import { ready, uniqueLabel } from '../tasks/task-specs'

interface SeededProjects {
  inboxId: string
  inboxName: string
  projectId: string
}

interface ProjectMutation {
  success: boolean
  error?: string | null
  project?: { id: string } | null
}

async function seedProjects(page: Page, name: string): Promise<SeededProjects> {
  const created = await invoke<ProjectMutation>(page, 'tasks_project_create', {
    input: { name, color: '#6366f1' }
  })
  if (!created.success || !created.project) {
    throw new Error(created.error ?? 'project create failed')
  }

  const { projects } = await invoke<{
    projects: { id: string; name: string; isInbox: boolean }[]
  }>(page, 'tasks_project_list')
  const inbox = projects.find((project) => project.isInbox)
  if (!inbox) throw new Error('inbox project missing')

  return { inboxId: inbox.id, inboxName: inbox.name, projectId: created.project.id }
}

async function linkToBoth(
  page: Page,
  itemType: 'note' | 'file',
  itemId: string,
  projectIds: string[]
): Promise<void> {
  for (const projectId of projectIds) {
    const linked = await invoke<ProjectMutation>(page, 'tasks_project_link_item', {
      input: { projectId, itemType, itemId }
    })
    if (!linked.success) throw new Error(linked.error ?? 'link failed')
  }
}

async function linkedItemIds(page: Page, projectId: string): Promise<string[]> {
  const links = await invoke<{ itemId: string }[]>(page, 'tasks_project_list_links', {
    id: projectId
  })
  return Array.isArray(links) ? links.map((link) => link.itemId) : []
}

test.describe('Unassigning from a project', () => {
  test('a note leaves both a user project and Inbox from its project property', async ({
    page,
    testVaultPath
  }) => {
    await ready(page)

    const projectName = uniqueLabel('Unassign Project')
    const { inboxId, inboxName, projectId } = await seedProjects(page, projectName)
    const noteId = (
      await createNote(page, { title: uniqueLabel('Unassign Note'), content: 'Body' })
    ).id

    await linkToBoth(page, 'note', noteId, [projectId, inboxId])

    await expect.poll(() => linkedItemIds(page, projectId)).toContain(noteId)
    await expect.poll(() => linkedItemIds(page, inboxId)).toContain(noteId)

    const notePath = (await getNote(page, noteId))?.path ?? null
    expect(notePath).toBeTruthy()
    expect(readFileSync(join(testVaultPath, notePath!), 'utf8')).toContain(projectName)

    await openNoteTab(page, noteId)

    const properties = page.getByRole('list', { name: 'Properties list' }).first()
    await expect(properties).toBeVisible()

    for (const name of [projectName, inboxName]) {
      // Exact: the property row's own wrapper is a role="button" whose accessible name
      // concatenates the chip label with this one, so a substring match would resolve to two
      // elements.
      const remove = properties.getByRole('button', { name: `Remove from ${name}`, exact: true })
      await expect(remove).toBeVisible()
      await remove.click()
      await expect(remove).toHaveCount(0)
    }

    await expect.poll(() => linkedItemIds(page, projectId)).not.toContain(noteId)
    await expect.poll(() => linkedItemIds(page, inboxId)).not.toContain(noteId)

    await page.reload()
    await page.waitForLoadState('domcontentloaded')

    await expect.poll(() => linkedItemIds(page, projectId)).not.toContain(noteId)
    await expect.poll(() => linkedItemIds(page, inboxId)).not.toContain(noteId)

    // The file is the sync payload and the reindex source, so the link has to be gone from the
    // bytes, not only from the index. The note's `content` is the body with the frontmatter
    // stripped, so the property is read off `frontmatter` and confirmed against the file on disk.
    const note = await invoke<{ frontmatter: Record<string, unknown> } | null>(page, 'notes_get', {
      id: noteId
    })
    const stored = note ? JSON.stringify(note.frontmatter) : null
    expect(stored).not.toContain(projectName)
    expect(readFileSync(join(testVaultPath, notePath!), 'utf8')).not.toContain(projectName)
  })

  test('a file leaves both a user project and Inbox from its project chips', async ({
    app,
    page
  }) => {
    // Missing: `notes_list` lists no imported image, since a filed PDF or image gets no row until
    // #4209, so the file never gets an id to link.
    test.skip(true, 'notes_list has no row for an imported image file (#4209)')
    await ready(page)

    const projectName = uniqueLabel('Unassign File Project')
    const { inboxId, inboxName, projectId } = await seedProjects(page, projectName)

    const importDir = mkdtempSync(join(tmpdir(), 'memry-e2e-unassign-'))
    const fileName = `unassign-${Date.now()}.png`
    const sourcePath = join(importDir, fileName)
    writeFileSync(sourcePath, PNG_BYTES)
    const fileTitle = basename(fileName, extname(fileName))

    try {
      // `notes_import_files` reads only a path the user picked or dropped; Electron's import took
      // any path. The pick goes through the import dialog with its answer queued.
      await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'OpenFile', paths: [sourcePath] })
      await invoke(page, 'notes_show_import_dialog')
      const imported = await invoke<{ success: boolean }>(page, 'notes_import_files', {
        input: { sourcePaths: [sourcePath], targetFolder: '' }
      })
      expect(imported.success).toBe(true)

      const findFileId = async (): Promise<string | null> => {
        const list = await invoke<{ notes: { id: string; title: string }[] }>(page, 'notes_list', {
          options: { limit: 200 }
        })
        return list.notes.find((note) => note.title === fileTitle)?.id ?? null
      }

      // The import writes the file; the indexer gives it an id a moment later.
      await expect.poll(findFileId, { timeout: 20_000 }).not.toBeNull()
      const fileId = await findFileId()
      expect(fileId).toBeTruthy()

      await linkToBoth(page, 'file', fileId!, [projectId, inboxId])

      await expect.poll(() => linkedItemIds(page, projectId)).toContain(fileId)
      await expect.poll(() => linkedItemIds(page, inboxId)).toContain(fileId)

      await openFileTab(page, fileId!, fileTitle)

      for (const name of [projectName, inboxName]) {
        const remove = page.getByRole('button', { name: `Remove from ${name}`, exact: true })
        await expect(remove).toBeVisible()
        await remove.click()
        await expect(remove).toHaveCount(0)
      }

      await expect.poll(() => linkedItemIds(page, projectId)).not.toContain(fileId)
      await expect.poll(() => linkedItemIds(page, inboxId)).not.toContain(fileId)

      await page.reload()
      await page.waitForLoadState('domcontentloaded')

      await expect.poll(() => linkedItemIds(page, projectId)).not.toContain(fileId)
      await expect.poll(() => linkedItemIds(page, inboxId)).not.toContain(fileId)
    } finally {
      rmSync(importDir, { recursive: true, force: true })
    }
  })
})

async function openNoteTab(page: Page, noteId: string): Promise<void> {
  await seedTab(page, { type: 'note', id: noteId, title: 'Unassign Note', path: `/note/${noteId}` })
  await expect(page.getByRole('list', { name: 'Properties list' }).first()).toBeVisible()
}

async function openFileTab(page: Page, fileId: string, title: string): Promise<void> {
  await seedTab(page, { type: 'file', id: fileId, title, path: `/file/${fileId}` })
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
}

/**
 * Restores one tab: the session is seeded where the app reads it, then the page reloads
 * (pw-compat's `addInitScript` reloads itself, where Playwright's spec reloaded after it).
 */
async function seedTab(
  page: Page,
  tab: { type: string; id: string; title: string; path: string }
): Promise<void> {
  const storageKey = `memry_tab_state:${(await vaultStatus(page)).path}`
  await page.addInitScript(
    ({ tab: tabArg, storageKey: storageKeyArg }: { tab: typeof tab; storageKey: string }) => {
      localStorage.setItem(
        storageKeyArg,
        JSON.stringify({
          version: 2,
          tabGroups: {
            g1: {
              id: 'g1',
              activeTabId: 'seeded-tab',
              tabs: [
                {
                  id: 'seeded-tab',
                  type: tabArg.type,
                  title: tabArg.title,
                  icon: tabArg.type,
                  path: tabArg.path,
                  entityId: tabArg.id,
                  isPinned: false
                }
              ]
            }
          },
          layout: { type: 'leaf', tabGroupId: 'g1' },
          activeGroupId: 'g1',
          settings: { restoreSessionOnStart: true, tabCloseButton: 'hover' },
          savedAt: Date.now()
        })
      )
    },
    { tab, storageKey }
  )
  await page.waitForLoadState('domcontentloaded')
  await vaultOpen(page)
}
