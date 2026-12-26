import { commands } from '../../../../../../generated/bindings'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { getI18n } from 'react-i18next'

const mocks = vi.hoisted(() => ({
  listProjects: vi.fn(),
  create: vi.fn(),
  listForItem: vi.fn(),
  update: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))

// Keep the import graph light: the slash-menu item logic is what's under test,
// not the React block renderer or BlockNote's spec factory.
vi.mock('@blocknote/react', () => ({
  createReactBlockSpec: () => ({})
}))

vi.mock('./task-block-renderer', () => ({
  TaskBlockRenderer: () => null
}))

vi.mock('@/services/tasks-service', () => ({
  tasksService: {
    listProjects: mocks.listProjects,
    create: mocks.create,
    update: mocks.update,
    listForItem: mocks.listForItem
  }
}))

import { getTaskSlashMenuItem } from './index'

interface FakeBlock {
  id: string
  type?: string
  content?: Array<{ text?: string } | string>
  props?: Record<string, unknown>
}

function makeEditor(block: FakeBlock) {
  const updateBlock = vi.fn()
  const getBlock = vi.fn(() => block)
  const editor = {
    getTextCursorPosition: () => ({ block }),
    updateBlock,
    getBlock
  }
  return { editor, updateBlock, getBlock }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listForItem.mockResolvedValue([])
  vi.mocked(commands.settingsGetGroup).mockImplementation(async (group) =>
    group === 'tasks' ? { defaultProjectId: null } : null
  )
})

describe('getTaskSlashMenuItem', () => {
  it('takes its title and group from the notes namespace, so it joins the translated basic-blocks group', () => {
    // #given a non-English translator for the notes namespace
    const i18n = getI18n()
    const realGetFixedT = i18n.getFixedT.bind(i18n)
    const stub = (key: string): string => `notes:${key}@tr`
    const spy = vi
      .spyOn(i18n, 'getFixedT')
      .mockImplementation(((lng: string | null, ns: string) =>
        ns === 'notes' ? stub : realGetFixedT(lng, ns)) as typeof i18n.getFixedT)

    try {
      // #when the slash menu builds the Task item
      const item = getTaskSlashMenuItem(makeEditor({ id: 'b1' }).editor)

      // #then it sits in the same group as the callout item (ContentArea's `t('editor.callout.group')`)
      expect(item.group).toBe(stub('editor.callout.group'))
      // #and its title is the translated Task block name
      expect(item.title).toBe(stub('editor.blockMenu.turnIntoTypes.task'))
    } finally {
      spy.mockRestore()
    }
  })

  it('converts the current block to a taskBlock immediately, even when no project exists', async () => {
    // #given there is no default/inbox project (task creation cannot proceed)
    mocks.listProjects.mockResolvedValue({ projects: [] })
    const block: FakeBlock = { id: 'b1', content: [{ text: 'Buy milk' }], props: {} }
    const { editor, updateBlock } = makeEditor(block)

    // #when the user selects /task
    await getTaskSlashMenuItem(editor).onItemClick()

    // #then the block is optimistically converted so the user always sees a task
    expect(updateBlock).toHaveBeenCalledWith(
      block,
      expect.objectContaining({
        type: 'taskBlock',
        props: expect.objectContaining({ title: 'Buy milk', checked: false })
      })
    )
  })

  it('creates a task linked to the note and patches the real taskId onto a fresh block', async () => {
    // #given a default project and a successful create
    mocks.listProjects.mockResolvedValue({ projects: [{ id: 'p1', isInbox: true }] })
    mocks.create.mockResolvedValue({ success: true, task: { id: 'task-123', title: 'Buy milk' } })
    const block: FakeBlock = { id: 'b1', content: [{ text: 'Buy milk' }], props: {} }
    const { editor, updateBlock, getBlock } = makeEditor(block)

    // #when the user selects /task inside note-1
    await getTaskSlashMenuItem(editor, 'note-1').onItemClick()

    // #then the task is created linked to the originating note
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p1', title: 'Buy milk', linkedNoteIds: ['note-1'] })
    )
    // #and the block is re-fetched fresh (not reused across the async boundary)
    expect(getBlock).toHaveBeenCalledWith('b1')
    // #and patched with the real taskId
    expect(updateBlock).toHaveBeenLastCalledWith(
      block,
      expect.objectContaining({ props: expect.objectContaining({ taskId: 'task-123' }) })
    )
  })

  it('creates the task in the project the note belongs to, not the inbox (#2271)', async () => {
    // #given a note linked to a project, and an inbox that is not it
    mocks.listProjects.mockResolvedValue({
      projects: [
        { id: 'inbox', name: 'Inbox', isInbox: true, archivedAt: null },
        { id: 'work', name: 'Work', isInbox: false, archivedAt: null }
      ]
    })
    mocks.listForItem.mockResolvedValue([{ id: 'work', name: 'Work' }])
    vi.mocked(commands.settingsGetGroup).mockImplementation(async (group) =>
      group === 'tasks' ? { defaultProjectId: 'inbox' } : null
    )
    mocks.create.mockResolvedValue({ success: true, task: { id: 'task-9', title: 'Buy milk' } })
    const block: FakeBlock = { id: 'b1', content: [{ text: 'Buy milk' }], props: {} }
    const { editor } = makeEditor(block)

    // #when the user selects /task in that note
    await getTaskSlashMenuItem(editor, 'note-1').onItemClick()

    // #then the note's project wins over both the settings default and the inbox
    expect(mocks.listForItem).toHaveBeenCalledWith('note', 'note-1')
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'work' }))
  })

  it('tells the user when the title written after create is refused', async () => {
    // #given the block's title moved on while the create was in flight, and the rename is refused
    mocks.listProjects.mockResolvedValue({ projects: [{ id: 'p1', isInbox: true }] })
    mocks.create.mockResolvedValue({ success: true, task: { id: 'task-1', title: 'Buy milk' } })
    mocks.update.mockResolvedValue({ success: false, error: 'refused' })
    const block: FakeBlock = {
      id: 'b1',
      content: [{ text: 'Buy milk' }],
      props: { title: 'Buy oat milk' }
    }
    const { editor } = makeEditor(block)

    // #when the user selects /task
    await getTaskSlashMenuItem(editor, 'note-1').onItemClick()

    // #then the refusal is shown, not swallowed
    expect(mocks.update).toHaveBeenCalledWith({ id: 'task-1', title: 'Buy oat milk' })
    expect(mocks.toastError).toHaveBeenCalledWith('Failed to update task')
  })
})
