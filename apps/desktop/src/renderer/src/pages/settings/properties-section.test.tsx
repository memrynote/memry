import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { getFixedT } from 'i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PROPERTY_VIRTUALIZE_THRESHOLD, PropertiesSettings } from './properties-section'
import { usePropertyDefinitions } from '@/hooks/use-property-definitions'
import { commands } from '../../../../generated/bindings'
import { renderWithProviders as render } from '@tests/utils/render'
import { QueryClient } from '@tanstack/react-query'
import { APP_QUERY_DEFAULT_OPTIONS } from '@/lib/query-client-options'
import { toast } from 'sonner'

vi.mock('@/hooks/use-property-definitions', () => ({
  usePropertyDefinitions: vi.fn()
}))

const openTab = vi.fn()
const closeSettings = vi.fn()

vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({ openTab }),
  useTabActions: () => ({ openTab })
}))

vi.mock('@/contexts/settings-modal-context', () => ({
  useSettingsModal: () => ({ close: closeSettings })
}))

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn()
  }
}))

const usePropertyDefinitionsMock = vi.mocked(usePropertyDefinitions)

const definitions: ReturnType<typeof usePropertyDefinitions>['definitions'] = [
  {
    name: 'Stage',
    type: 'select',
    options: JSON.stringify([
      { value: 'Draft', color: 'blue' },
      { value: 'Review', color: 'purple' }
    ]),
    createdAt: '2026-01-01T00:00:00Z',
    defaultValue: null,
    color: null
  },
  {
    name: 'Workflow',
    type: 'status',
    options: JSON.stringify({
      categories: {
        todo: { label: 'To do', options: [{ value: 'Backlog', color: 'gray' }] },
        in_progress: { label: 'Doing', options: [{ value: 'In review', color: 'orange' }] },
        done: { label: 'Done', options: [{ value: 'Shipped', color: 'green' }] }
      }
    }),
    createdAt: '2026-01-01T00:00:00Z',
    defaultValue: null,
    color: null
  },
  {
    name: 'Plain text',
    type: 'text',
    options: null,
    createdAt: '2026-01-01T00:00:00Z',
    defaultValue: null,
    color: null
  },
  {
    name: 'rating',
    type: 'number',
    options: null,
    createdAt: '2026-01-01T00:00:00Z',
    defaultValue: null,
    color: null
  }
]

describe('PropertiesSettings', () => {
  const refresh = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    refresh.mockResolvedValue(undefined)

    vi.mocked(commands.notesGetPropertyUsage).mockResolvedValue([
      { name: 'Plain text', noteCount: 2, mismatchCount: 0 },
      { name: 'rating', noteCount: 2, mismatchCount: 1 }
    ])

    usePropertyDefinitionsMock.mockReturnValue({
      definitions,
      isLoading: false,
      error: null,
      refresh,
      getDefinition: vi.fn(),
      createDefinition: vi.fn(),
      updateDefinition: vi.fn()
    })
  })

  it('renders loading, error, and empty states', () => {
    usePropertyDefinitionsMock.mockReturnValueOnce({
      definitions: [],
      isLoading: true,
      error: null,
      refresh,
      getDefinition: vi.fn(),
      createDefinition: vi.fn(),
      updateDefinition: vi.fn()
    })
    const { rerender } = render(<PropertiesSettings />)
    expect(screen.getByText('Loading properties...')).toBeInTheDocument()

    usePropertyDefinitionsMock.mockReturnValueOnce({
      definitions: [],
      isLoading: false,
      error: 'No database',
      refresh,
      getDefinition: vi.fn(),
      createDefinition: vi.fn(),
      updateDefinition: vi.fn()
    })
    rerender(<PropertiesSettings />)
    expect(screen.getByText('No database')).toBeInTheDocument()

    usePropertyDefinitionsMock.mockReturnValueOnce({
      definitions: [],
      isLoading: false,
      error: null,
      refresh,
      getDefinition: vi.fn(),
      createDefinition: vi.fn(),
      updateDefinition: vi.fn()
    })
    rerender(<PropertiesSettings />)
    expect(screen.getByText(/No properties yet/)).toBeInTheDocument()
  })

  it('filters definitions and shows the no-match state', async () => {
    render(<PropertiesSettings />)

    await userEvent.type(screen.getByPlaceholderText('Filter properties...'), 'missing')

    expect(screen.getByText('No properties matching "missing"')).toBeInTheDocument()
  })

  it('manages select options through rename, remove, color, and add actions', async () => {
    render(<PropertiesSettings />)

    await userEvent.click(screen.getByText('Stage'))
    expect(screen.getByText('Draft')).toBeInTheDocument()

    await userEvent.click(screen.getAllByTitle('Rename')[0])
    const editInput = screen.getByDisplayValue('Draft')
    await userEvent.clear(editInput)
    await userEvent.type(editInput, 'Idea')
    fireEvent.keyDown(editInput, { key: 'Enter' })

    expect(commands.notesRenamePropertyOption).toHaveBeenCalledWith('Stage', 'Draft', 'Idea')

    await userEvent.click(screen.getAllByTitle('Remove')[0])
    expect(commands.notesRemovePropertyOption).toHaveBeenCalledWith('Stage', 'Draft')

    await userEvent.click(screen.getAllByTitle('Change color')[0])
    expect(screen.getByText('Change color for "Draft"')).toBeInTheDocument()
    await userEvent.click(screen.getByTitle('rose'))
    expect(commands.notesUpdateOptionColor).toHaveBeenCalledWith('Stage', 'Draft', 'rose')

    await userEvent.click(screen.getByText('Add option'))
    await userEvent.type(screen.getByPlaceholderText('Option name'), 'Ready')
    fireEvent.keyDown(screen.getByPlaceholderText('Option name'), { key: 'Enter' })

    expect(commands.notesAddPropertyOption).toHaveBeenCalledWith('Stage', {
      value: 'Ready',
      color: expect.any(String)
    })
    expect(refresh).toHaveBeenCalled()
  })

  it('renders status categories and adds a category option', async () => {
    const { container: _container } = render(<PropertiesSettings />)

    await userEvent.click(screen.getByText('Workflow'))
    // Built-in status category keys are translated at the display layer
    // (getStatusCategoryLabel), so the header shows the `notes` locale value
    // rather than the English label stored on the definition ('To do'). Option
    // values are user data and still render verbatim.
    const todoLabel = getFixedT(null, 'notes')('properties.statusCategories.todo')
    expect(todoLabel).toBe('To-do')
    expect(screen.getByText(todoLabel)).toBeInTheDocument()
    expect(screen.getByText('Backlog')).toBeInTheDocument()

    const todoHeader = screen.getByText(todoLabel).closest('div')
    expect(todoHeader).not.toBeNull()
    const addButton = todoHeader?.querySelector('button')
    expect(addButton).not.toBeNull()

    await userEvent.click(addButton as HTMLButtonElement)
    await userEvent.type(screen.getByPlaceholderText('Option name'), 'Next')
    fireEvent.keyDown(screen.getByPlaceholderText('Option name'), { key: 'Enter' })

    expect(commands.notesAddStatusOption).toHaveBeenCalledWith('Workflow', 'todo', {
      value: 'Next',
      color: expect.any(String)
    })
  })

  it('surfaces option mutation failures through toasts', async () => {
    vi.mocked(commands.notesRenamePropertyOption).mockRejectedValue(new Error('rename exploded'))

    render(<PropertiesSettings />)

    await userEvent.click(screen.getByText('Stage'))
    await userEvent.click(screen.getAllByTitle('Rename')[0])
    const editInput = screen.getByDisplayValue('Draft')
    await userEvent.clear(editInput)
    await userEvent.type(editInput, 'Idea')
    fireEvent.keyDown(editInput, { key: 'Enter' })

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('rename exploded'))
  })

  it('refuses renaming an option onto another option it lists, keeping the field open', async () => {
    render(<PropertiesSettings />)

    await userEvent.click(screen.getByText('Workflow'))
    await userEvent.click(screen.getAllByTitle('Rename')[0])
    const editInput = screen.getByDisplayValue('Backlog')
    await userEvent.clear(editInput)
    await userEvent.type(editInput, 'Shipped ')
    fireEvent.keyDown(editInput, { key: 'Enter' })

    expect(toast.error).toHaveBeenCalledWith(
      '"Shipped" is already an option of this property. Pick another name.'
    )
    expect(commands.notesRenamePropertyOption).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('Shipped')).toBeInTheDocument()
  })

  it('shows the command refusing a rename onto an option another window added', async () => {
    vi.mocked(commands.notesRenamePropertyOption).mockRejectedValue({
      kind: 'invalid',
      code: 'property_option_exists',
      message: '"Idea" is already an option of this property; pick another name'
    })
    render(<PropertiesSettings />)

    await userEvent.click(screen.getByText('Stage'))
    await userEvent.click(screen.getAllByTitle('Rename')[0])
    const editInput = screen.getByDisplayValue('Draft')
    await userEvent.clear(editInput)
    await userEvent.type(editInput, 'Idea')
    fireEvent.keyDown(editInput, { key: 'Enter' })

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '"Idea" is already an option of this property. Pick another name.'
      )
    )
  })

  it('lists text properties with the notes that use them, and opens a note from the list', async () => {
    vi.mocked(commands.notesListNotesWithProperty).mockResolvedValue([
      {
        id: 'n-book',
        title: 'Dune',
        path: 'Books/Dune.md',
        emoji: null,
        iconColor: null,
        mismatch: false
      },
      {
        id: 'n-film',
        title: 'Arrival',
        path: 'Films/Arrival.md',
        emoji: null,
        iconColor: null,
        mismatch: false
      }
    ])
    render(<PropertiesSettings />)

    const row = screen.getByText('Plain text').closest('div') as HTMLElement
    expect(await within(row.parentElement as HTMLElement).findByText('2 notes')).toBeInTheDocument()
    // Deleting a text definition leaves the notes' values in place, so the
    // next index pass would bring it back; the row offers no delete.
    expect(screen.queryByRole('button', { name: 'Actions for Plain text' })).toBeNull()

    await userEvent.click(screen.getByText('Plain text'))
    expect(commands.notesListNotesWithProperty).toHaveBeenCalledWith('Plain text')
    expect(screen.queryByText('Add option')).toBeNull()

    await userEvent.click(await screen.findByText('Arrival'))
    expect(closeSettings).toHaveBeenCalled()
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'note', entityId: 'n-film', title: 'Arrival' })
    )
  })

  it('flags notes whose value does not match the property type', async () => {
    vi.mocked(commands.notesListNotesWithProperty).mockResolvedValue([
      {
        id: 'n-book',
        title: 'Dune',
        path: 'Dune.md',
        emoji: null,
        iconColor: null,
        mismatch: false
      },
      {
        id: 'n-film',
        title: 'Arrival',
        path: 'Arrival.md',
        emoji: null,
        iconColor: null,
        mismatch: true
      }
    ])
    render(<PropertiesSettings />)

    expect(await screen.findByText("Values that don't match Number: 1")).toBeInTheDocument()

    await userEvent.click(screen.getByText('rating'))
    const film = (await screen.findByText('Arrival')).closest('button') as HTMLElement
    expect(within(film).getByText("Doesn't match Number")).toBeInTheDocument()
    const book = screen.getByText('Dune').closest('button') as HTMLElement
    expect(within(book).queryByText("Doesn't match Number")).toBeNull()
  })

  it('reads note counts again each time the section opens', async () => {
    const queryClient = new QueryClient({ defaultOptions: APP_QUERY_DEFAULT_OPTIONS })
    const first = render(<PropertiesSettings />, { queryClient })
    const row = () => screen.getByText('Plain text').closest('div')?.parentElement as HTMLElement
    expect(await within(row()).findByText('2 notes')).toBeInTheDocument()
    first.unmount()

    vi.mocked(commands.notesGetPropertyUsage).mockResolvedValue([
      { name: 'Plain text', noteCount: 3, mismatchCount: 0 }
    ])
    render(<PropertiesSettings />, { queryClient })

    expect(await within(row()).findByText('3 notes')).toBeInTheDocument()
  })

  it('keeps small lists inline without a nested scroll box and virtualizes lists over the threshold', () => {
    const makeDefs = (count: number): ReturnType<typeof usePropertyDefinitions>['definitions'] =>
      Array.from({ length: count }, (_, i) => ({
        name: `prop_${String(i).padStart(3, '0')}`,
        type: i % 2 === 0 ? 'select' : 'text',
        options: i % 2 === 0 ? JSON.stringify([{ value: `Opt ${i}`, color: 'blue' }]) : null,
        createdAt: '2026-01-01T00:00:00Z',
        defaultValue: null,
        color: null
      }))

    usePropertyDefinitionsMock.mockReturnValue({
      definitions: makeDefs(PROPERTY_VIRTUALIZE_THRESHOLD),
      isLoading: false,
      error: null,
      refresh,
      getDefinition: vi.fn(),
      createDefinition: vi.fn(),
      updateDefinition: vi.fn()
    })

    const { container, rerender } = render(<PropertiesSettings />)
    expect(screen.queryByTestId('properties-virtual-scroll')).toBeNull()
    const card = container.querySelector('.rounded-xl.border')
    expect(card?.className).not.toContain('overflow-y-auto')
    expect(screen.getByText('prop_000')).toBeInTheDocument()
    expect(screen.getByText('prop_039')).toBeInTheDocument()

    usePropertyDefinitionsMock.mockReturnValue({
      definitions: makeDefs(80),
      isLoading: false,
      error: null,
      refresh,
      getDefinition: vi.fn(),
      createDefinition: vi.fn(),
      updateDefinition: vi.fn()
    })
    rerender(<PropertiesSettings />)

    const scrollBox = screen.getByTestId('properties-virtual-scroll')
    expect(scrollBox.className).toContain('overflow-y-auto')
    const renderedItems = scrollBox.querySelectorAll('[role="listitem"]')
    expect(renderedItems.length).toBeGreaterThan(0)
    expect(renderedItems.length).toBeLessThan(80)
    expect(renderedItems[0].getAttribute('aria-setsize')).toBe('80')
    expect(renderedItems[0].getAttribute('aria-posinset')).toBe('1')
  })

  it('measures expanded rows and scaled root fonts dynamically so virtualized rows never overlap', async () => {
    const prevFontSize = document.documentElement.style.fontSize
    document.documentElement.style.fontSize = '24px'

    const offsetHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.index === undefined) return 0
        // Expanded row renders the "Used in" heading; collapsed rows are 66px at 24px font size.
        return this.textContent?.includes('Used in') ? 220 : 66
      }
    })

    try {
      vi.mocked(commands.notesListNotesWithProperty).mockResolvedValue([])
      const largeDefs = Array.from({ length: 60 }, (_, i) => ({
        name: `prop_${String(i).padStart(3, '0')}`,
        type: 'select',
        options: JSON.stringify([{ value: `Opt ${i}`, color: 'blue' }]),
        createdAt: '2026-01-01T00:00:00Z',
        defaultValue: null,
        color: null
      }))
      usePropertyDefinitionsMock.mockReturnValue({
        definitions: largeDefs,
        isLoading: false,
        error: null,
        refresh,
        getDefinition: vi.fn(),
        createDefinition: vi.fn(),
        updateDefinition: vi.fn()
      })

      render(<PropertiesSettings />)
      const scrollBox = screen.getByTestId('properties-virtual-scroll')
      const row1Before = scrollBox.querySelector<HTMLElement>('[data-index="1"]')
      expect(row1Before?.style.transform).toBe('translateY(66px)')

      await userEvent.click(screen.getByText('prop_000'))

      const row1After = scrollBox.querySelector<HTMLElement>('[data-index="1"]')
      expect(row1After?.style.transform).toBe('translateY(220px)')
    } finally {
      document.documentElement.style.fontSize = prevFontSize
      if (offsetHeightDesc) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeightDesc)
      }
    }
  })

  it('preserves scroll offset via initialOffset when crossing the virtualization threshold', () => {
    const makeDefs = (count: number): ReturnType<typeof usePropertyDefinitions>['definitions'] =>
      Array.from({ length: count }, (_, i) => ({
        name: `prop_${String(i).padStart(3, '0')}`,
        type: 'text',
        options: null,
        createdAt: '2026-01-01T00:00:00Z',
        defaultValue: null,
        color: null
      }))

    usePropertyDefinitionsMock.mockReturnValue({
      definitions: makeDefs(35),
      isLoading: false,
      error: null,
      refresh,
      getDefinition: vi.fn(),
      createDefinition: vi.fn(),
      updateDefinition: vi.fn()
    })

    const { container, rerender } = render(<PropertiesSettings />)
    const card = container.querySelector('.rounded-xl.border') as HTMLElement
    card.scrollTop = 440

    usePropertyDefinitionsMock.mockReturnValue({
      definitions: makeDefs(80),
      isLoading: false,
      error: null,
      refresh,
      getDefinition: vi.fn(),
      createDefinition: vi.fn(),
      updateDefinition: vi.fn()
    })
    rerender(<PropertiesSettings />)

    const scrollBox = screen.getByTestId('properties-virtual-scroll')
    const indices = Array.from(scrollBox.querySelectorAll<HTMLElement>('[data-index]')).map((el) =>
      Number(el.dataset.index)
    )
    expect(indices).toContain(10)
    expect(indices).not.toContain(0)
  })

  it('mounts row actions DropdownMenu lazily, deletes on confirm, and restores focus on Escape only', async () => {
    vi.mocked(commands.notesDeletePropertyDefinition).mockResolvedValue(undefined as never)
    render(<PropertiesSettings />)

    const trigger = screen.getByRole('button', { name: 'Actions for Stage' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu')).toBeNull()

    // Open menu via click, then dismiss with Escape -> focus returns to trigger.
    await userEvent.click(trigger)
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    // Clicking the trigger must not expand the accordion.
    expect(screen.queryByText('Draft')).toBeNull()

    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Actions for Stage' }))

    // Re-open and focus an outside element -> outside interaction must not steal focus back.
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Stage' }))
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    const searchInput = screen.getByPlaceholderText('Filter properties...')
    act(() => {
      fireEvent.pointerDown(searchInput)
      searchInput.focus()
    })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(document.activeElement).not.toBe(
      screen.getByRole('button', { name: 'Actions for Stage' })
    )

    // Re-open and delete the property through the confirmation dialog.
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Stage' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete property' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))

    await waitFor(() =>
      expect(commands.notesDeletePropertyDefinition).toHaveBeenCalledWith('Stage')
    )
  })

  it('caches parsed JSON options across search typing and tolerates invalid JSON options', () => {
    const defs: ReturnType<typeof usePropertyDefinitions>['definitions'] = [
      {
        name: 'Broken',
        type: 'select',
        options: '{not valid json',
        createdAt: '2026-01-01T00:00:00Z',
        defaultValue: null,
        color: null
      },
      ...Array.from({ length: 15 }, (_, i) => ({
        name: `Status_${i}`,
        type: 'status',
        options: JSON.stringify({
          categories: {
            todo: { label: 'To do', options: [{ value: `A_${i}`, color: 'gray' }] },
            in_progress: { label: 'Doing', options: [{ value: `B_${i}`, color: 'blue' }] },
            done: { label: 'Done', options: [{ value: `C_${i}`, color: 'green' }] }
          }
        }),
        createdAt: '2026-01-01T00:00:00Z',
        defaultValue: null,
        color: null
      }))
    ]
    usePropertyDefinitionsMock.mockReturnValue({
      definitions: defs,
      isLoading: false,
      error: null,
      refresh,
      getDefinition: vi.fn(),
      createDefinition: vi.fn(),
      updateDefinition: vi.fn()
    })

    const parseSpy = vi.spyOn(JSON, 'parse')
    render(<PropertiesSettings />)

    // Invalid JSON falls back safely to 0 options.
    const brokenRow = screen.getByText('Broken').closest('div')?.parentElement as HTMLElement
    expect(within(brokenRow).getByText('0 options')).toBeInTheDocument()
    // Each of the 16 option-bearing defs is parsed once (not 2x per status def).
    expect(parseSpy).toHaveBeenCalledTimes(16)

    parseSpy.mockClear()
    const input = screen.getByPlaceholderText('Filter properties...')
    for (const q of ['s', 'st', 'sta', 'stat', 'statu', 'status', '']) {
      fireEvent.change(input, { target: { value: q } })
    }
    expect(parseSpy).not.toHaveBeenCalled()
    parseSpy.mockRestore()
  })
})
