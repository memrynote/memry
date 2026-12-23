import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'

import {
  commands,
  events,
  type RenameTagView,
  type TagsProgressEvent
} from '../../../../generated/bindings'
import { TagManager } from './tag-manager'

const mocks = vi.hoisted(() => ({
  tagsState: {
    tags: [] as Array<{ name: string; count: number; color?: string | null; icon?: string | null }>,
    isLoading: false,
    error: null as string | null
  },

  mergeTag: vi.fn(),
  deleteTag: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
  toastLoading: vi.fn()
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      [key, params?.name, params?.oldName, params?.newName, params?.source, params?.target]
        .filter(Boolean)
        .join(':')
  })
}))

vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    warning: mocks.toastWarning,
    error: mocks.toastError,
    loading: mocks.toastLoading,
    dismiss: vi.fn()
  }
}))

vi.mock('@/hooks/use-tags', () => ({
  useTags: () => ({
    ...mocks.tagsState,
    mergeTag: mocks.mergeTag,
    deleteTag: mocks.deleteTag
  })
}))

vi.mock('./tag-icon-chip', () => ({
  TagIconChip: () => <button type="button">tag-icon</button>
}))

vi.mock('@/components/note/tags-row/tag-colors', () => ({
  getTagColors: (color: string) => ({ background: `${color}-bg`, text: `${color}-text` }),
  isHexColor: (v: string) => /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v),
  TAG_COLORS: {
    red: { background: '#f00' },
    blue: { background: '#00f' }
  },
  COLOR_ROWS: [['red', 'blue']]
}))

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onClick
  }: {
    children: ReactNode
    onClick?: () => void
    className?: string
  }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />
}))

vi.mock('@/components/ui/alert-dialog', () => ({
  AlertDialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div role="alertdialog">{children}</div> : null,
  AlertDialogAction: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  AlertDialogCancel: ({ children }: { children: ReactNode }) => <button>{children}</button>,
  AlertDialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>
}))

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA role kept: the semantic tag (output/progress/fieldset/etc.) brings default styling/semantics that would change the layout
    open ? <div role="dialog">{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  DialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>
}))

vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children
  }: {
    value: string
    onValueChange: (value: string) => void
    children: ReactNode
  }) => (
    <div>
      {children}
      <select
        aria-label="merge target"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
      >
        {/* oxlint-disable-next-line jsx-a11y/control-has-associated-label -- test double for a third-party control; label is irrelevant to the assertions */}
        <option value="" />
        <option value="work">work</option>
        <option value="home">home</option>
      </select>
    </div>
  ),
  SelectContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
  SelectTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectValue: ({ placeholder }: { placeholder: string }) => <span>{placeholder}</span>
}))

const renamed: RenameTagView = { affectedNotes: 3, failedNoteIds: [], bodySkipped: false }
describe('TagManager', () => {
  afterEach(() => vi.restoreAllMocks())

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.tagsState = {
      tags: [
        { name: 'work', count: 3, color: 'red' },
        { name: 'home', count: 1, color: null }
      ],
      isLoading: false,
      error: null
    }
    vi.mocked(commands.tagsRename).mockResolvedValue(renamed)
    mocks.mergeTag.mockResolvedValue({ success: true, affectedItems: 2 })
    mocks.deleteTag.mockResolvedValue({ success: true, affectedNotes: 3 })
    vi.mocked(commands.tagsUpdateColor).mockResolvedValue(null)
    vi.mocked(commands.tagsUpdateIcon).mockResolvedValue(null)
  })

  it('renders loading, error, empty, filtering, and no-match states', () => {
    mocks.tagsState.isLoading = true
    const loading = render(<TagManager />)
    expect(screen.getByText('tags.loading')).toBeInTheDocument()

    loading.unmount()
    mocks.tagsState.isLoading = false
    mocks.tagsState.error = 'failed'
    const errored = render(<TagManager />)
    expect(screen.getByText('failed')).toBeInTheDocument()

    errored.unmount()
    mocks.tagsState.error = null
    mocks.tagsState.tags = []
    const empty = render(<TagManager />)
    expect(screen.getByText('tags.empty')).toBeInTheDocument()

    empty.unmount()
    mocks.tagsState.tags = [{ name: 'work', count: 3, color: 'red' }]
    render(<TagManager />)
    fireEvent.change(screen.getByPlaceholderText('tags.filterPlaceholder'), {
      target: { value: 'missing' }
    })
    expect(screen.getByText('tags.noMatch')).toBeInTheDocument()
  })

  it("shows rename progress from the run's tags:progress events", async () => {
    let emit: (payload: TagsProgressEvent) => void = () => {}
    vi.mocked(events.tagsProgressEvent.listen).mockImplementationOnce(async (handler) => {
      emit = (payload) => handler({ event: 'tags-progress-event', id: 1, payload })
      return () => {}
    })
    let finish: (value: RenameTagView) => void = () => {}
    vi.mocked(commands.tagsRename).mockImplementationOnce(
      ({ runId }) =>
        new Promise((resolve) => {
          if (!runId) throw new Error('Missing tag rename run id')
          emit({ runId: 'other', done: 1, total: 9 })
          emit({ runId, done: 3, total: 40 })
          finish = resolve
        })
    )
    render(<TagManager />)
    fireEvent.click(screen.getAllByText('tags.actions.rename')[0])
    const input = screen.getByDisplayValue('work')
    fireEvent.change(input, { target: { value: 'later' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(mocks.toastLoading).toHaveBeenCalledTimes(1))
    expect(mocks.toastLoading.mock.calls[0][0]).toBe('Renaming #work: 3 / 40 notes')
    finish(renamed)
    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith('Renamed "work" to "later"')
    )
  })

  it('names the inline rename field for screen readers', () => {
    render(<TagManager />)
    fireEvent.click(screen.getAllByText('tags.actions.rename')[0])

    expect(
      screen.getByRole('textbox', { name: 'phaseF.componentsSidebarTagRenameDialog.renameTag' })
    ).toHaveValue('work')
  })

  it('renames tags, skips unchanged names, and reports rename failures', async () => {
    const { rerender } = render(<TagManager />)

    fireEvent.click(screen.getAllByText('tags.actions.rename')[0])
    const input = screen.getByDisplayValue('work')
    fireEvent.change(input, { target: { value: 'later' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => {
      expect(commands.tagsRename).toHaveBeenCalledWith(
        expect.objectContaining({ oldName: 'work', newName: 'later' })
      )
    })
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Renamed "work" to "later"')

    vi.mocked(commands.tagsRename).mockClear()
    fireEvent.click(screen.getAllByText('tags.actions.rename')[0])
    fireEvent.keyDown(screen.getByDisplayValue('work'), { key: 'Escape' })
    expect(commands.tagsRename).not.toHaveBeenCalled()

    vi.mocked(commands.tagsRename).mockRejectedValueOnce(new Error('duplicate'))
    rerender(<TagManager />)
    fireEvent.click(screen.getAllByText('tags.actions.rename')[0])
    fireEvent.change(screen.getByDisplayValue('work'), { target: { value: 'home' } })
    fireEvent.blur(screen.getByDisplayValue('home'))

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith('duplicate')
    })
  })

  it('names the notes a rename left and offers to stop it', async () => {
    const left = {
      oldName: 'work',
      newName: 'work/later',
      left: 7,
      notes: ['Plan', 'Ideas', 'Log'].map((title, at) => ({ id: `n${at}`, title }))
    }
    vi.spyOn(commands, 'tagsRenameUnfinished').mockResolvedValueOnce(left)
    const stop = vi.spyOn(commands, 'tagsRenameAbandon').mockResolvedValueOnce(true)
    vi.mocked(commands.tagsRename).mockResolvedValueOnce({
      ...renamed,
      failedNoteIds: ['n0', 'n1', 'n2', 'n3']
    })
    render(<TagManager />)
    fireEvent.click(screen.getAllByText('tags.actions.rename')[0])
    const input = screen.getByDisplayValue('work')
    fireEvent.change(input, { target: { value: 'work/later' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() =>
      expect(mocks.toastWarning).toHaveBeenCalledWith(
        "Renaming #work to #work/later didn't finish for 7 notes. Rename #work to #work/later again to finish it.",
        expect.objectContaining({
          description: 'Plan, Ideas, Log and 4 more',
          action: expect.objectContaining({ label: 'Stop this rename' })
        })
      )
    )
    const [, options] = mocks.toastWarning.mock.calls.at(-1)!
    options.action.onClick()
    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        "Stopped renaming #work to #work/later. Notes it couldn't update keep #work."
      )
    )
    expect(stop).toHaveBeenCalledOnce()
  })

  it('shows the rename left unfinished in place of the refusal it causes', async () => {
    const left = { oldName: 'old', newName: 'new', left: 1, notes: [{ id: 'n1', title: 'Plan' }] }
    vi.spyOn(commands, 'tagsRenameUnfinished').mockResolvedValueOnce(left)
    const refused = { kind: 'invalid', code: 'tag_rename_unfinished', message: 'refused' }
    vi.spyOn(commands, 'tagsRename').mockRejectedValueOnce(refused)
    render(<TagManager />)
    fireEvent.click(screen.getAllByText('tags.actions.rename')[0])
    const input = screen.getByDisplayValue('work')
    fireEvent.change(input, { target: { value: 'home' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() =>
      expect(mocks.toastWarning).toHaveBeenCalledWith(
        "Renaming #old to #new didn't finish for 1 note. Rename #old to #new again to finish it.",
        expect.objectContaining({ description: 'Plan' })
      )
    )
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('shows a failure of its own as itself while a rename is left unfinished', async () => {
    const left = { oldName: 'old', newName: 'new', left: 1, notes: [{ id: 'n1', title: 'Plan' }] }
    vi.spyOn(commands, 'tagsRenameUnfinished').mockResolvedValue(left)
    const failed = { kind: 'storage', code: 'io', message: 'disk full' }
    vi.spyOn(commands, 'tagsRename').mockRejectedValueOnce(failed)
    render(<TagManager />)
    fireEvent.click(screen.getAllByText('tags.actions.rename')[0])
    const input = screen.getByDisplayValue('work')
    fireEvent.change(input, { target: { value: 'home' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('disk full'))
    expect(mocks.toastWarning).not.toHaveBeenCalled()
  })

  it('does not ask to rename again for notes the rename left with none recorded', async () => {
    vi.mocked(commands.tagsRename).mockResolvedValueOnce({
      ...renamed,
      failedNoteIds: ['n1', 'n2']
    })
    render(<TagManager />)
    fireEvent.click(screen.getAllByText('tags.actions.rename')[0])
    const input = screen.getByDisplayValue('work')
    fireEvent.change(input, { target: { value: 'work/later' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() =>
      expect(mocks.toastWarning).toHaveBeenCalledWith(
        "Couldn't update 2 notes. Open them and add the tag again"
      )
    )
  })

  it('names the notes a delete or merge kept, by whether asking again finishes them', async () => {
    const notes = ['Plan', 'Ideas', 'Log', 'Todo'].map((title, n) => ({ id: `n${n}`, title }))
    mocks.deleteTag.mockResolvedValue({
      success: true,
      affectedNotes: 2,
      failedNotes: notes.slice(0, 1),
      retryFinishes: true
    })
    mocks.mergeTag.mockResolvedValue({
      success: true,
      affectedItems: 1,
      failedNotes: notes,
      retryFinishes: false
    })
    render(<TagManager />)

    fireEvent.click(screen.getAllByText('tags.actions.delete')[0])
    fireEvent.click(screen.getAllByText('tags.actions.delete').at(-1)!)
    await waitFor(() =>
      expect(mocks.toastWarning).toHaveBeenCalledWith(
        "Couldn't update 1 note. Delete #work again to finish.",
        { description: 'Plan', duration: 10_000 }
      )
    )

    fireEvent.click(screen.getAllByText('tags.actions.mergeInto')[0])
    fireEvent.change(screen.getByLabelText('merge target'), { target: { value: 'home' } })
    fireEvent.click(screen.getByText('tags.actions.merge'))
    await waitFor(() =>
      expect(mocks.toastWarning).toHaveBeenCalledWith(
        "Couldn't update 4 notes. Fix the notes below, then merge #work again.",
        { description: 'Plan, Ideas, Log and 1 more', duration: 10_000 }
      )
    )
    // A change that left notes is not shown as done.
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('shows the rename left unfinished in place of a delete or merge it refused', async () => {
    const left = { oldName: 'old', newName: 'new', left: 1, notes: [{ id: 'n1', title: 'Plan' }] }
    vi.spyOn(commands, 'tagsRenameUnfinished').mockResolvedValue(left)
    const refused = { success: false, error: 'refused', code: 'tag_rename_unfinished' }
    mocks.deleteTag.mockResolvedValue(refused)
    render(<TagManager />)

    fireEvent.click(screen.getAllByText('tags.actions.delete')[0])
    fireEvent.click(screen.getAllByText('tags.actions.delete').at(-1)!)
    await waitFor(() =>
      expect(mocks.toastWarning).toHaveBeenCalledWith(
        "Renaming #old to #new didn't finish for 1 note. Rename #old to #new again to finish it.",
        expect.objectContaining({ description: 'Plan' })
      )
    )
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('says a delete takes the tag off tasks and leaves body #tags, and a merge leaves them', () => {
    render(<TagManager />)
    fireEvent.click(screen.getAllByText('tags.actions.delete')[0])
    expect(screen.getByText(/tags\.dialogs\.deleteTasks/)).toBeInTheDocument()
    expect(screen.getByText(/tagFields\.settings\.delete\.bodyTagsStay/)).toBeInTheDocument()
    fireEvent.click(screen.getAllByText('tags.actions.mergeInto')[0])
    // What a merge does on Tauri: notes, days and tasks; never Electron's "source tag will be
    // deleted", which a body #tag makes false.
    expect(screen.getByText(/tags\.dialogs\.mergeRetags/)).toBeInTheDocument()
    expect(screen.queryByText(/tags\.dialogs\.mergeDescription/)).not.toBeInTheDocument()
    expect(screen.getByText(/tags\.dialogs\.mergeBodyTagsStay/)).toBeInTheDocument()
  })

  it('deletes, merges, and changes tag colors with success and error toasts', async () => {
    render(<TagManager />)

    fireEvent.click(screen.getAllByText('tags.actions.delete')[0])
    fireEvent.click(screen.getAllByText('tags.actions.delete').at(-1)!)
    await waitFor(() => {
      expect(mocks.deleteTag).toHaveBeenCalledWith('work')
    })
    expect(mocks.toastSuccess).toHaveBeenCalledWith('tags.toasts.deleted:work')

    fireEvent.click(screen.getAllByText('tags.actions.mergeInto')[0])
    fireEvent.change(screen.getByLabelText('merge target'), { target: { value: 'home' } })
    fireEvent.click(screen.getByText('tags.actions.merge'))
    await waitFor(() => {
      expect(mocks.mergeTag).toHaveBeenCalledWith('work', 'home')
    })
    expect(mocks.toastSuccess).toHaveBeenCalledWith('tags.toasts.merged:work:home')

    fireEvent.click(screen.getAllByText('tags.actions.changeColor')[0])
    fireEvent.click(screen.getByTitle('blue'))
    await waitFor(() => {
      expect(commands.tagsUpdateColor).toHaveBeenCalledWith('work', 'blue')
    })
    expect(mocks.toastSuccess).toHaveBeenCalledWith('tags.toasts.colorUpdated:work')
    vi.mocked(commands.tagsUpdateColor).mockRejectedValueOnce(new Error('color failed'))
    fireEvent.click(screen.getAllByText('tags.actions.changeColor')[0])
    fireEvent.click(screen.getByTitle('red'))
    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith('color failed')
    })
  })
})
