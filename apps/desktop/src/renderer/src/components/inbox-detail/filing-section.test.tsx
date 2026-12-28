import { commands } from '../../../../generated/bindings'
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { notesService } from '@/services/notes-service'
import { renderWithProviders } from '@tests/utils/render'

import { AISettingsProvider } from '@/contexts/ai-settings-context'
import { FilingSection, FILING_FOLDER_VIRTUALIZE_THRESHOLD, useFilingState } from './filing-section'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, values?: Record<string, string | number | undefined>) =>
      values?.name ? `${key}:${values.name}` : key.split('.').at(-1) || key
  })
}))

const toastError = vi.hoisted(() => vi.fn())

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), info: vi.fn(), error: toastError }
}))

vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverContent: ({
    children,
    onKeyDown
  }: {
    children: React.ReactNode
    onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>
  }) => (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- test double forwards popover key handling
    <div onKeyDown={onKeyDown}>{children}</div>
  )
}))

vi.mock('@/components/filing/tag-autocomplete', () => ({
  TagAutocomplete: ({
    tags,
    onTagsChange,
    aiSuggestedTags
  }: {
    tags: string[]
    onTagsChange: (tags: string[]) => void
    aiSuggestedTags: string[]
  }) => (
    <div>
      <span>tags {tags.join(',')}</span>
      {aiSuggestedTags.length > 0 && <span>ai tags {aiSuggestedTags.join(',')}</span>}
      <button type="button" onClick={() => onTagsChange([...tags, 'review'])}>
        add tag
      </button>
    </div>
  )
}))

vi.mock('./link-input', () => ({
  LinkInput: ({
    linkedNotes,
    onLinkedNotesChange
  }: {
    linkedNotes: Array<{ id: string; title: string; type: string }>
    onLinkedNotesChange: (notes: Array<{ id: string; title: string; type: string }>) => void
  }) => (
    <div>
      <span>linked {linkedNotes.map((note) => note.title).join(',')}</span>
      <button
        type="button"
        onClick={() =>
          onLinkedNotesChange([...linkedNotes, { id: 'manual', title: 'Manual', type: 'note' }])
        }
      >
        link manual
      </button>
    </div>
  )
}))

vi.mock('@/lib/render-note-icon', () => ({
  NoteIconDisplay: ({ value }: { value: string }) => <span>{value}</span>
}))

const item = {
  id: 'inbox-1',
  type: 'link',
  title: 'Interesting link',
  tags: ['inbox']
} as any

describe('FilingSection', () => {
  afterEach(() => vi.restoreAllMocks())
  it('hides the folder picker while embedding, and brings it back for a sidebar file (#807)', async () => {
    vi.mocked(commands.notesGetFolders).mockResolvedValue([
      { path: 'Projects', iconColor: null, icon: null }
    ])
    vi.mocked(commands.inboxGetSuggestions).mockResolvedValue({ suggestions: [] })

    const onModeChange = vi.fn()
    const onRememberChange = vi.fn()
    const imageFiling = {
      mode: 'embed' as const,
      onModeChange,
      remember: false,
      onRememberChange,
      askUser: true
    }

    const { rerender } = renderWithProviders(
      <FilingSection
        item={{ ...item, type: 'image' }}
        selectedFolder={null}
        tags={[]}
        linkedNotes={[]}
        onFolderSelect={vi.fn()}
        onTagsChange={vi.fn()}
        onLinkedNotesChange={vi.fn()}
        imageFiling={imageFiling}
      />
    )

    // Embedding puts the file under the note's attachments — there is no folder
    // to choose, so promising one would be a lie. The chooser stays visible
    // regardless, or there would be no way back to the sidebar mode.
    expect(screen.getByTestId('image-filing-mode')).toBeInTheDocument()
    expect(screen.queryByPlaceholderText('searchOrCreateFolder')).not.toBeInTheDocument()

    await userEvent.click(screen.getByTestId('image-filing-mode-link'))
    expect(onModeChange).toHaveBeenCalledWith('link')

    await userEvent.click(screen.getByTestId('image-filing-mode-remember'))
    expect(onRememberChange).toHaveBeenCalledWith(true)

    rerender(
      <FilingSection
        item={{ ...item, type: 'image' }}
        selectedFolder={null}
        tags={[]}
        linkedNotes={[]}
        onFolderSelect={vi.fn()}
        onTagsChange={vi.fn()}
        onLinkedNotesChange={vi.fn()}
        imageFiling={{ ...imageFiling, mode: 'link' }}
      />
    )

    expect(await screen.findByPlaceholderText('searchOrCreateFolder')).toBeInTheDocument()
  })

  it('keeps the mode applied but stops asking once the user has answered (#807)', () => {
    vi.mocked(commands.notesGetFolders).mockResolvedValue([
      { path: 'Projects', iconColor: null, icon: null }
    ])
    vi.mocked(commands.inboxGetSuggestions).mockResolvedValue({ suggestions: [] })

    renderWithProviders(
      <FilingSection
        item={{ ...item, type: 'image' }}
        selectedFolder={null}
        tags={[]}
        linkedNotes={[]}
        onFolderSelect={vi.fn()}
        onTagsChange={vi.fn()}
        onLinkedNotesChange={vi.fn()}
        imageFiling={{
          mode: 'embed',
          onModeChange: vi.fn(),
          remember: true,
          onRememberChange: vi.fn(),
          askUser: false
        }}
      />
    )

    expect(screen.queryByTestId('image-filing-mode')).not.toBeInTheDocument()
    expect(screen.queryByPlaceholderText('searchOrCreateFolder')).not.toBeInTheDocument()
  })

  it('loads folders and AI suggestions, then drives folder, tag, and note-link changes', async () => {
    vi.mocked(commands.notesGetFolders).mockResolvedValue([
      { path: 'Projects/memrynote', iconColor: null, icon: 'M' },
      { path: 'Archive', iconColor: null, icon: null }
    ])
    vi.mocked(commands.inboxGetSuggestions).mockResolvedValue({
      suggestions: [
        {
          destination: { type: 'folder', path: 'Projects/memrynote' },
          confidence: 0.91,
          reason: 'similar captures',
          suggestedTags: ['research']
        },
        {
          destination: { type: 'note' },
          confidence: 0.73,
          reason: 'related note',
          suggestedTags: ['link'],
          suggestedNote: {
            snippet: '',
            iconColor: null,
            id: 'note-1',
            title: 'memrynote research',
            emoji: 'R'
          }
        }
      ]
    })

    const onFolderSelect = vi.fn()
    const onTagsChange = vi.fn()
    const onLinkedNotesChange = vi.fn()

    renderWithProviders(
      <FilingSection
        item={item}
        selectedFolder={null}
        tags={['inbox']}
        linkedNotes={[]}
        onFolderSelect={onFolderSelect}
        onTagsChange={onTagsChange}
        onLinkedNotesChange={onLinkedNotesChange}
      />
    )

    await waitFor(() =>
      expect(onFolderSelect).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'Projects/memrynote', aiConfidence: 0.91 })
      )
    )

    expect(await screen.findAllByText('Projects / memrynote')).not.toHaveLength(0)
    expect(screen.getByText('ai tags research,link')).toBeInTheDocument()

    // AI note suggestions are listed up front as one-click rows.
    expect(screen.getByText('memrynote research')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('searchOrCreateFolder')).toHaveClass(
      'h-5',
      'border-0',
      'leading-5',
      'focus-visible:ring-0'
    )

    await userEvent.click(screen.getByRole('button', { name: 'add tag' }))
    expect(onTagsChange).toHaveBeenCalledWith(['inbox', 'review'])

    await userEvent.click(screen.getByRole('button', { name: /memrynote research/ }))
    expect(onLinkedNotesChange).toHaveBeenCalledWith([
      { id: 'note-1', title: 'memrynote research', type: 'note' }
    ])

    await userEvent.clear(screen.getByPlaceholderText('searchOrCreateFolder'))
    await userEvent.type(screen.getByPlaceholderText('searchOrCreateFolder'), 'Areas/Writing')
    await userEvent.click(screen.getByRole('button', { name: 'detail.createFolder:Areas/Writing' }))

    await waitFor(() => expect(commands.notesCreateFolder).toHaveBeenCalledWith('Areas/Writing'))
    expect(onFolderSelect).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'Areas/Writing', path: 'Areas/Writing', parent: 'Areas' })
    )
  })

  it.each([
    ['answers a failure', 'resolve', 'exists'],
    ['rejects without a message', 'reject', 'failedToCreateFolder']
  ])(
    'tells the user when creating a folder from search %s, and keeps the picker as it was',
    async (_case, outcome, shown) => {
      vi.mocked(commands.notesGetFolders).mockResolvedValue([
        { path: 'Archive', iconColor: null, icon: null }
      ])
      vi.mocked(commands.inboxGetSuggestions).mockResolvedValue({ suggestions: [] })
      if (outcome === 'resolve') {
        vi.mocked(commands.notesCreateFolder).mockRejectedValueOnce(new Error('exists'))
      } else {
        vi.spyOn(notesService, 'createFolder').mockRejectedValueOnce({})
      }
      toastError.mockClear()
      const onFolderSelect = vi.fn()

      renderWithProviders(
        <FilingSection
          item={item}
          selectedFolder={null}
          tags={[]}
          linkedNotes={[]}
          onFolderSelect={onFolderSelect}
          onTagsChange={vi.fn()}
          onLinkedNotesChange={vi.fn()}
        />
      )

      const search = await screen.findByPlaceholderText('searchOrCreateFolder')
      await userEvent.type(search, 'Areas/Writing')
      await userEvent.click(
        screen.getByRole('button', { name: 'detail.createFolder:Areas/Writing' })
      )

      await waitFor(() => expect(toastError).toHaveBeenCalledWith(shown))
      expect(onFolderSelect).not.toHaveBeenCalledWith(
        expect.objectContaining({ path: 'Areas/Writing' })
      )
      expect(search).toHaveValue('Areas/Writing')
      expect(screen.queryByText('Areas / Writing')).not.toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'detail.createFolder:Areas/Writing' })
      ).toBeEnabled()
    }
  )

  it('offers the other AI folder suggestions as chips numbered like the 1-5 shortcuts', async () => {
    vi.mocked(commands.notesGetFolders).mockResolvedValue([
      { path: 'Projects/memrynote', iconColor: null, icon: null },
      { path: 'Archive', iconColor: null, icon: null }
    ])
    vi.mocked(commands.inboxGetSuggestions).mockResolvedValue({
      suggestions: [
        {
          destination: { type: 'folder', path: 'Projects/memrynote' },
          confidence: 0.9,
          reason: 'related',
          suggestedTags: []
        },
        {
          destination: { type: 'folder', path: 'Archive' },
          confidence: 0.6,
          reason: 'related',
          suggestedTags: []
        }
      ]
    })
    const onFolderSelect = vi.fn()

    renderWithProviders(
      <FilingSection
        item={item}
        selectedFolder={{ id: 'Projects/memrynote', name: 'memrynote', path: 'Projects/memrynote' }}
        tags={[]}
        linkedNotes={[]}
        onFolderSelect={onFolderSelect}
        onTagsChange={vi.fn()}
        onLinkedNotesChange={vi.fn()}
      />
    )

    // The selected folder is the row itself, so only #2 gets a chip. (The
    // folder popover is mocked open, so its list rows share these names.)
    await screen.findAllByRole('button', { name: 'Archive' })
    const chips = document.querySelectorAll('[aria-keyshortcuts]')
    expect([...chips].map((c) => c.getAttribute('aria-keyshortcuts'))).toEqual(['2'])
    const chip = chips[0] as HTMLElement
    expect(chip).toHaveTextContent('2Archive')

    await userEvent.click(chip)
    expect(onFolderSelect).toHaveBeenCalledWith(expect.objectContaining({ path: 'Archive' }))
  })

  // #7567: once a capture is filed to the root, the next similar capture's top folder
  // suggestion is the root, path "". It is still a folder to auto-select and offer.
  it('auto-selects the vault root when it is the top AI folder suggestion', async () => {
    // The folder list stays pending, so only the AI suggestions can pick a folder.
    vi.mocked(commands.notesGetFolders).mockReturnValue(new Promise(() => {}))
    vi.mocked(commands.inboxGetSuggestions).mockResolvedValue({
      suggestions: [
        {
          destination: { type: 'folder', path: '' },
          confidence: 0.8,
          suggestedTags: [],
          reason: 'Root folder'
        },
        {
          destination: { type: 'note' },
          confidence: 0.7,
          suggestedTags: [],
          reason: 'related note',
          suggestedNote: {
            snippet: '',
            iconColor: null,
            id: 'note-1',
            title: 'Filed link',
            emoji: null
          }
        }
      ]
    })
    const onFolderSelect = vi.fn()

    renderWithProviders(
      <FilingSection
        item={item}
        selectedFolder={null}
        tags={[]}
        linkedNotes={[]}
        onFolderSelect={onFolderSelect}
        onTagsChange={vi.fn()}
        onLinkedNotesChange={vi.fn()}
      />
    )

    await screen.findByText('Filed link')
    await waitFor(() =>
      expect(onFolderSelect).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: '', path: '', name: 'notesRoot', aiConfidence: 0.8 })
      )
    )
    expect(screen.queryByText('selectFolder')).not.toBeInTheDocument()
  })

  it('does not fetch or display AI filing suggestions when AI is disabled', async () => {
    vi.mocked(commands.settingsGetAi).mockResolvedValue({
      enabled: false,
      imageEmbeddings: false,
      summarizeLongNotes: false,
      summarizeAgent: 'auto'
    })
    vi.mocked(commands.notesGetFolders).mockResolvedValue([
      { path: 'Projects/memrynote', iconColor: null, icon: 'M' },
      { path: 'Archive', iconColor: null, icon: null }
    ])
    vi.mocked(commands.inboxGetSuggestions).mockResolvedValue({
      suggestions: [
        {
          destination: { type: 'note' },
          confidence: 0.73,
          reason: 'related note',
          suggestedTags: ['link'],
          suggestedNote: {
            snippet: '',
            iconColor: null,
            id: 'note-1',
            title: 'memrynote research',
            emoji: 'R'
          }
        }
      ]
    })

    renderWithProviders(
      <AISettingsProvider>
        <FilingSection
          item={item}
          selectedFolder={null}
          tags={['inbox']}
          linkedNotes={[]}
          onFolderSelect={vi.fn()}
          onTagsChange={vi.fn()}
          onLinkedNotesChange={vi.fn()}
        />
      </AISettingsProvider>
    )

    expect(await screen.findAllByText('Projects / memrynote')).not.toHaveLength(0)
    expect(vi.mocked(commands.inboxGetSuggestions)).not.toHaveBeenCalled()
    expect(screen.queryByText(/ai tags/i)).not.toBeInTheDocument()
    expect(screen.queryByText('memrynote research')).not.toBeInTheDocument()
  })

  it('keeps filing state scoped to the active item session', () => {
    const { result, rerender } = renderHook(
      // oxlint-disable-next-line typescript/no-redundant-type-constituents -- test types come from a mock factory or an alias that tsgolint resolves to any; the declared type is intentional
      ({ currentItem, isOpen }: { currentItem: typeof item | null; isOpen: boolean }) =>
        useFilingState({ item: currentItem, isOpen }),
      { initialProps: { currentItem: item, isOpen: true } }
    )

    expect(result.current.tags).toEqual(['inbox'])
    expect(result.current.canFile).toBe(false)

    act(() => {
      result.current.setSelectedFolder({ id: 'Archive', name: 'Archive', path: 'Archive' })
      result.current.setTags(['done'])
      result.current.setLinkedNotes([{ id: 'note-1', title: 'Note', type: 'note' } as any])
    })

    expect(result.current.canFile).toBe(true)
    expect(result.current.tags).toEqual(['done'])
    expect(result.current.linkedNotes).toHaveLength(1)

    rerender({ currentItem: { ...item, id: 'inbox-2', tags: ['fresh'] }, isOpen: true })

    expect(result.current.selectedFolder).toBeNull()
    expect(result.current.tags).toEqual(['fresh'])

    act(() => result.current.resetFilingState())
    expect(result.current.tags).toEqual([])
    expect(result.current.canFile).toBe(false)
  })

  it('virtualizes large vault folder lists, supports search narrowing, and handles keyboard nav past viewport', async () => {
    const folders = Array.from({ length: 200 }, (_, i) => ({
      path: `Folder-${String(i).padStart(3, '0')}`,
      iconColor: null,
      icon: null
    }))
    vi.mocked(commands.notesGetFolders).mockResolvedValue(folders)
    vi.mocked(commands.inboxGetSuggestions).mockResolvedValue({ suggestions: [] })

    const onFolderSelect = vi.fn()

    renderWithProviders(
      <FilingSection
        item={item}
        selectedFolder={{ id: 'Folder-000', name: 'Folder-000', path: 'Folder-000' }}
        tags={[]}
        linkedNotes={[]}
        onFolderSelect={onFolderSelect}
        onTagsChange={vi.fn()}
        onLinkedNotesChange={vi.fn()}
      />
    )

    const virtualList = await screen.findByTestId('filing-folder-picker-virtual')
    const mountedRows = virtualList.querySelectorAll('[data-index]')
    expect(mountedRows.length).toBeGreaterThan(0)
    expect(mountedRows.length).toBeLessThan(FILING_FOLDER_VIRTUALIZE_THRESHOLD)
    expect(mountedRows[0].className).toContain('start-0')
    expect(mountedRows[0].className).toContain('end-0')

    // ArrowUp wraps to the final off-screen folder (Folder-199), Enter selects it.
    const searchInput = screen.getByPlaceholderText('searchOrCreateFolder')
    fireEvent.keyDown(searchInput, { key: 'ArrowUp' })
    expect(screen.getByRole('button', { name: 'Folder-199' })).toBeInTheDocument()
    fireEvent.keyDown(searchInput, { key: 'Enter' })
    expect(onFolderSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'Folder-199', path: 'Folder-199' })
    )

    // Search narrows below threshold and selects matching folder on click.
    onFolderSelect.mockClear()
    await userEvent.type(searchInput, 'Folder-137')
    expect(screen.queryByTestId('filing-folder-picker-virtual')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Folder-137' }))
    expect(onFolderSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'Folder-137', path: 'Folder-137' })
    )
  })

  it('ignores modified arrow keys and does not hijack Enter on focused folder buttons', async () => {
    vi.mocked(commands.notesGetFolders).mockResolvedValue([
      { path: 'Alpha', iconColor: null, icon: null },
      { path: 'Beta', iconColor: null, icon: null }
    ])
    vi.mocked(commands.inboxGetSuggestions).mockResolvedValue({ suggestions: [] })

    const onFolderSelect = vi.fn()

    renderWithProviders(
      <FilingSection
        item={item}
        selectedFolder={{ id: 'Alpha', name: 'Alpha', path: 'Alpha' }}
        tags={[]}
        linkedNotes={[]}
        onFolderSelect={onFolderSelect}
        onTagsChange={vi.fn()}
        onLinkedNotesChange={vi.fn()}
      />
    )

    const betaButtons = await screen.findAllByRole('button', { name: 'Beta' })
    const searchInput = screen.getByPlaceholderText('searchOrCreateFolder')
    // Cmd+ArrowDown must not be intercepted
    const metaDown = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      metaKey: true,
      bubbles: true,
      cancelable: true
    })
    searchInput.dispatchEvent(metaDown)
    expect(metaDown.defaultPrevented).toBe(false)

    // Activate first item via ArrowDown, then move focus to Beta button and press Enter:
    // popover must NOT hijack Enter away from the focused button.
    fireEvent.keyDown(searchInput, { key: 'ArrowDown' })
    const betaButton = betaButtons[betaButtons.length - 1]
    betaButton.focus()
    const enterEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true
    })
    betaButton.dispatchEvent(enterEvent)
    expect(enterEvent.defaultPrevented).toBe(false)
    expect(onFolderSelect).not.toHaveBeenCalled()
  })
})
