import { expect, test } from '../../fixtures/sync-auth-fixtures'
import { setBlocks } from '../../harness/editor'
import { syncBothAndWait } from '../../harness/network-control'
import { openNoteByHandle } from '../../harness/note-sync-helpers'
import { createNote, getNote, NOTE_EDITOR } from '../../harness/notes'
import { createTaskProject } from '../../harness/tasks'
import { invoke } from '../../harness/vault-commands'

test('the project label survives a round trip and routes a new checkbox on the other device', async ({
  page,
  pageB,
  bootstrappedSyncPair: _pair
}) => {
  const projectId = await createTaskProject(page, 'Fieldwork')
  const properties = { project: ['Fieldwork'], Project: 'custom' }
  const note = await createNote(page, { title: 'Field notes', properties })
  await syncBothAndWait(page, pageB)
  await expect.poll(async () => (await getNote(pageB, note.id))?.properties).toEqual(properties)
  await expect
    .poll(async () => {
      const contents = await invoke<{ notes: { id: string }[] }>(
        pageB,
        'tasks_project_list_contents',
        {
          id: projectId
        }
      )
      return contents.notes.map((item) => item.id)
    })
    .toContain(note.id)

  await openNoteByHandle(pageB, { id: note.id, title: note.title })
  const panel = pageB.getByRole('list', { name: 'Properties list' }).first()
  await expect(panel.locator('span[title="Project"]:not([role])')).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Project', exact: true })).toBeVisible()

  await invoke(pageB, 'properties_rename', {
    entityId: note.id,
    oldName: 'Project',
    newName: 'clientID'
  })
  await syncBothAndWait(pageB, page)
  await expect
    .poll(async () => (await getNote(page, note.id))?.properties)
    .toEqual({
      project: ['Fieldwork'],
      clientID: 'custom'
    })

  await pageB.locator(NOTE_EDITOR).first().click()
  await setBlocks(pageB, [
    { type: 'taskBlock', props: { taskId: '', title: '', checked: false, parentTaskId: '' } },
    { type: 'paragraph', content: [] }
  ])
  const title = pageB.locator('[data-content-type="taskBlock"] input[type="text"]').first()
  await title.fill('Check samples')
  await title.press('Enter')
  await expect
    .poll(async () => {
      const tasks = await invoke<{ title: string; projectId: string }[]>(
        pageB,
        'tasks_get_linked_tasks',
        {
          noteId: note.id
        }
      )
      return tasks.find((task) => task.title === 'Check samples')?.projectId
    })
    .toBe(projectId)
})
