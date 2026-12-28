import { events } from '../../../../generated/bindings'
import { pathToFileURL } from 'node:url'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedRelationRef } from '@memry/contracts/properties-api'
import { FALLBACK_LOCALE } from '@memry/i18n/shared'
import { setActiveLocale } from '@/lib/active-locale'
import type * as FilterDateCompare from '@/lib/filter-date-compare'
import { runInTz } from '@/lib/test-support/run-in-tz'
import {
  EditablePropertyCell,
  FolderCell,
  PropertyCell,
  RatingCell,
  TagsCell,
  TitleCell,
  UrlCell,
  WordCountCell
} from './property-cell'

const mocks = vi.hoisted(() => ({
  resolveRefs: vi.fn(),
  propertyOptions: vi.fn(() => ({ options: [], categories: {}, statusOptions: [] })),
  openTab: vi.fn(),
  projects: [] as Array<{
    id: string
    name: string
    icon: string
    color: string
    isArchived: boolean
  }>
}))

// The renderer cannot move its own clock (see run-in-tz.ts). A test sets a bare day's reading in
// another zone, computed by the real parser in a child `node`; every other value reads for real.
const dayReader = vi.hoisted(() => ({ zoneReading: new Map<string, string>() }))

vi.mock('@/lib/filter-date-compare', async (importOriginal) => {
  const actual = await importOriginal<typeof FilterDateCompare>()
  return {
    ...actual,
    parseFilterDay: (value: unknown) => {
      const reading = typeof value === 'string' ? dayReader.zoneReading.get(value) : undefined
      return reading ? new Date(reading) : actual.parseFilterDay(value)
    }
  }
})

/** The instant the real day parser reads a bare `day` as in America/Los_Angeles. */
function losAngelesReading(day: string, parserPath: string): string {
  const url = new URL(parserPath, pathToFileURL(expect.getState().testPath!)).href
  return runInTz<string>(
    'America/Los_Angeles',
    `const { parseFilterDay } = await import(${JSON.stringify(url)})
     process.stdout.write(JSON.stringify(parseFilterDay(${JSON.stringify(day)}).toISOString()))`
  )
}

vi.mock('@/hooks/use-property-options', () => ({
  usePropertyOptions: mocks.propertyOptions
}))

vi.mock('@/services/properties-service', () => ({
  propertiesService: {
    resolveRefs: mocks.resolveRefs
  }
}))

// RelationCell and ProjectCell chips navigate by opening a tab, which reads the
// tabs context. There is no TabsProvider in these tests.
vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({ openTab: mocks.openTab }),
  useTabActions: () => ({ openTab: mocks.openTab })
}))

// ProjectCell resolves names against the live project list from the tasks
// context. There is no TasksProvider in these tests.
vi.mock('@/contexts/tasks', () => ({
  useTasksOptional: () => ({ projects: mocks.projects })
}))

// Real i18n: tests/setup-dom.ts initializes the global i18next singleton with
// English resources, so useT('notes') resolves real strings (e.g. "Deleted")
// without a mock here. A blanket useT mock would also swallow TagChip's own
// interpolated "Remove tag: {tag}" aria-label used by the pre-existing test
// below.
function mockResolveRefs(refs: ResolvedRelationRef[]): void {
  mocks.resolveRefs.mockResolvedValue(refs)
}

vi.mock('@/components/note/info-section/editors', () => ({
  TextEditor: ({ value, onChange, onBlur }: any) => (
    <input
      aria-label="text-editor"
      defaultValue={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      onBlur={onBlur}
    />
  ),
  NumberEditor: ({ value, onChange, onBlur }: any) => (
    <input
      aria-label="number-editor"
      defaultValue={value ?? ''}
      onChange={(event) => onChange(Number(event.currentTarget.value))}
      onBlur={onBlur}
    />
  ),
  CheckboxEditor: ({ value, onChange }: any) => (
    <button type="button" onClick={() => onChange(!value)}>
      checkbox-editor
    </button>
  ),
  // A picked day reaches onChange as local midnight, as DatePickerCalendar hands it over.
  DateEditor: ({ value, onChange, onBlur }: any) => (
    <button
      type="button"
      data-instant={value?.toISOString() ?? 'none'}
      onClick={() => onChange(new Date(2026, 9, 13))}
      onBlur={onBlur}
    >
      date-editor
    </button>
  ),
  UrlEditor: ({ value, onChange, onBlur }: any) => (
    <input
      aria-label="url-editor"
      defaultValue={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      onBlur={onBlur}
    />
  ),
  // The pickers are covered by the editors' own tests; here they only report
  // the value a click would commit.
  SelectChip: ({ value }: any) => <span>{value}</span>,
  SelectEditor: ({ onChange }: any) => (
    <button type="button" onClick={() => onChange('Doing')}>
      select-editor
    </button>
  ),
  StatusEditor: ({ onChange }: any) => (
    <button type="button" onClick={() => onChange('Done')}>
      status-editor
    </button>
  ),
  MultiselectEditor: ({ onChange }: any) => (
    <button type="button" onClick={() => onChange(['a', 'b'])}>
      multiselect-editor
    </button>
  )
}))

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))

vi.mock('@/lib/render-note-icon', () => ({
  NoteIconDisplay: ({ value }: { value: string }) => <span>{value}</span>
}))

describe('folder-view property cells', () => {
  it('renders generic values for supported property types', () => {
    const { rerender } = render(<PropertyCell value={null} type="text" />)
    expect(screen.getByText('—')).toBeInTheDocument()

    rerender(<PropertyCell value="Hello world" type="text" highlightQuery="world" />)
    expect(screen.getByText('world')).toBeInTheDocument()

    rerender(<PropertyCell value="1234" type="number" />)
    expect(screen.getByText('1,234')).toBeInTheDocument()

    rerender(<PropertyCell value="2026-01-02T03:04:05.000Z" type="date" />)
    expect(screen.getByText(/02.01.2026/)).toBeInTheDocument()

    rerender(<PropertyCell value="Doing" type="select" />)
    expect(screen.getByText('Doing')).toBeInTheDocument()

    rerender(<PropertyCell value={['a', 'b', 'c', 'd']} type="multiselect" />)
    expect(screen.getByText('+1')).toBeInTheDocument()

    rerender(<PropertyCell value="https://example.com/docs" type="url" />)
    expect(screen.getByRole('link', { name: /^example\.com\/docs$/ })).toHaveAttribute(
      'href',
      'https://example.com/docs'
    )

    rerender(<PropertyCell value={3} type="rating" />)
    expect(screen.getByTitle('3/5')).toHaveTextContent('★★★☆☆')
  })

  it('renders specialized title, folder, tags, URL, rating, and word count cells', () => {
    const onOpen = vi.fn()
    const onFolder = vi.fn()
    const onTag = vi.fn()
    const onRemove = vi.fn()

    render(
      <div>
        <TitleCell title="Launch plan" emoji="*" onClick={onOpen} highlightQuery="plan" />
        <FolderCell path="Work/Plans" onClick={onFolder} />
        <TagsCell tags={['work', 'urgent']} onTagClick={onTag} onTagRemove={onRemove} />
        <UrlCell value="not a url" />
        <RatingCell value={9} max={5} />
        <WordCountCell value={1200} />
      </div>
    )

    fireEvent.click(screen.getByRole('button', { name: /Launch plan/ }))
    expect(onOpen).toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: new RegExp('Work/Plans') }))
    expect(onFolder).toHaveBeenCalled()

    fireEvent.click(screen.getByText('work'))
    expect(onTag).toHaveBeenCalledWith('work')
    const urgentPill = screen.getByText('urgent').closest('button')
    fireEvent.mouseEnter(urgentPill as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag: urgent' }))
    expect(onRemove).toHaveBeenCalledWith('urgent')

    expect(screen.getByRole('link', { name: /not a url/ })).toHaveAttribute('href', 'not a url')
    expect(screen.getByTitle('5/5')).toHaveTextContent('★★★★★')
    expect(screen.getByText('1,200')).toBeInTheDocument()
  })

  // The table cell and the note Info section edit the same property, so both read a bare day as
  // the local day and store the picked day as `YYYY-MM-DD`.
  it('opens a date-only value on its local day and stores the picked day as YYYY-MM-DD', () => {
    const reading = losAngelesReading('2026-10-12', '../../lib/filter-date-compare.ts')
    expect(reading).toBe('2026-10-12T07:00:00.000Z')
    dayReader.zoneReading.set('2026-10-12', reading)
    const onSave = vi.fn()
    render(<EditablePropertyCell value="2026-10-12" type="date" onSave={onSave} />)

    fireEvent.click(screen.getByRole('button', { name: /12\.10\.2026/ }))
    const editor = screen.getByRole('button', { name: 'date-editor' })
    expect(editor).toHaveAttribute('data-instant', reading)
    fireEvent.click(editor)
    expect(onSave).toHaveBeenCalledWith('2026-10-13')
    dayReader.zoneReading.clear()
  })

  it('edits values only when the committed value changes', () => {
    const onSave = vi.fn()
    const { rerender } = render(<EditablePropertyCell value="old" type="text" onSave={onSave} />)

    fireEvent.click(screen.getByRole('button', { name: 'old' }))
    fireEvent.change(screen.getByLabelText('text-editor'), { target: { value: 'new' } })
    expect(onSave).toHaveBeenCalledWith('new')

    rerender(<EditablePropertyCell key="number" value={2} type="number" onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: '2' }))
    fireEvent.change(screen.getByLabelText('number-editor'), { target: { value: '5' } })
    expect(onSave).toHaveBeenCalledWith(5)

    rerender(<EditablePropertyCell key="checkbox" value={false} type="checkbox" onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: 'checkbox-editor' }))
    expect(onSave).toHaveBeenCalledWith(true)

    rerender(
      <EditablePropertyCell key="multiselect" value={['a']} type="multiselect" onSave={onSave} />
    )
    fireEvent.click(screen.getByRole('button', { name: 'multiselect-editor' }))
    expect(onSave).toHaveBeenCalledWith(['a', 'b'])

    rerender(<EditablePropertyCell key="select" value="Todo" type="select" onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: 'select-editor' }))
    expect(onSave).toHaveBeenCalledWith('Doing')

    rerender(<EditablePropertyCell key="status" value="Todo" type="status" onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: 'status-editor' }))
    expect(onSave).toHaveBeenCalledWith('Done')

    const calls = onSave.mock.calls.length
    rerender(<EditablePropertyCell key="same" value="same" type="text" onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: 'same' }))
    fireEvent.change(screen.getByLabelText('text-editor'), { target: { value: 'same' } })
    expect(onSave).toHaveBeenCalledTimes(calls)
  })

  it('handles empty multiselect and root folder placeholders', () => {
    render(
      <div>
        <PropertyCell value={[]} type="multiselect" />
        <FolderCell path="/" />
        <TagsCell tags={[]} />
      </div>
    )

    expect(screen.getAllByText('—')).toHaveLength(3)
  })

  it('names the viewed folder for a note directly inside it, and only a vault-root note gets a dash', () => {
    render(
      <div>
        <FolderCell path="/" notePath="Notes/Auditoria Guatemala.md" />
        <FolderCell path="/" notePath="Inbox note.md" />
      </div>
    )

    expect(screen.getByText('Notes')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Notes' })).not.toBeInTheDocument()
    expect(screen.getAllByText('—')).toHaveLength(1)
  })

  it('renders project property values as chips, not the raw JSON array', () => {
    // Regression test: the `project` property's value is a string[] of project
    // names. Before this fix, PropertyType had no 'project' member so the
    // display switch fell through to the text default, which JSON-stringified
    // the array (e.g. literal `["Reading"]` text in the cell).
    const { rerender } = render(<PropertyCell value={['Reading']} type="project" />)
    expect(screen.getByText('Reading')).toBeInTheDocument()
    expect(screen.queryByText('["Reading"]')).not.toBeInTheDocument()

    rerender(<PropertyCell value={['Reading', 'Fitness 2026', 'Side Projects']} type="project" />)
    expect(screen.getByText('Reading')).toBeInTheDocument()
    expect(screen.getByText('Fitness 2026')).toBeInTheDocument()
    expect(screen.getByText('Side Projects')).toBeInTheDocument()
    expect(screen.queryByText('["Reading","Fitness 2026","Side Projects"]')).not.toBeInTheDocument()

    rerender(<PropertyCell value={[]} type="project" />)
    expect(screen.getByText('—')).toBeInTheDocument()
    expect(screen.queryByText('[]')).not.toBeInTheDocument()
  })

  it('treats a bare project string as one name, not a comma list', () => {
    // The main process's readProjectNames widens a non-array value to a single
    // entry. Splitting on commas the way multiselect does would turn a project
    // genuinely called "Alpha, Beta" into two chips that resolve to nothing.
    render(<PropertyCell value="Alpha, Beta" type="project" />)
    expect(screen.getByText('Alpha, Beta')).toBeInTheDocument()
  })

  it('never opens an editor for project values', () => {
    // Regression test: project entries are project NAMES. Click-to-edit let a
    // user type over one, pointing the note at a project that does not exist
    // and silently dropping the membership. The cell is read-only now, even
    // when the table passes onSave.
    const onSave = vi.fn()
    render(<EditablePropertyCell value={['Reading']} type="project" onSave={onSave} />)

    fireEvent.click(screen.getByText('Reading'))

    expect(screen.queryByLabelText('text-editor')).not.toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('opens the project page when a resolved project chip is clicked', () => {
    mocks.openTab.mockClear()
    mocks.projects = [
      { id: 'prj_1', name: 'Reading', icon: 'Folder', color: '#6366f1', isArchived: false }
    ]

    render(<EditablePropertyCell value={['Reading', 'Ghost']} type="project" onSave={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: /Reading/ }))
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'project',
        entityId: 'prj_1',
        path: '/project/prj_1',
        title: 'Reading'
      })
    )

    // A name matching no project still renders, but has nothing to open.
    expect(screen.getByText('Ghost')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Ghost/ })).not.toBeInTheDocument()

    mocks.projects = []
  })
})

describe('folder-view number formatting follows the app language', () => {
  afterEach(() => setActiveLocale(FALLBACK_LOCALE))

  it('formats number and word count cells with the active locale, not the OS locale', () => {
    // The runtime default stands in for the OS locale; it must differ from the
    // app language or this test cannot tell the two apart.
    expect(new Intl.NumberFormat().resolvedOptions().locale).not.toMatch(/^tr/)
    setActiveLocale('tr')

    render(
      <div>
        <PropertyCell value="1234" type="number" />
        <WordCountCell value={5678} />
      </div>
    )

    expect(screen.getByText('1.234')).toBeInTheDocument()
    expect(screen.getByText('5.678')).toBeInTheDocument()
  })

  it('matches toLocaleString parity across locales, negatives, floats, and invalid values', () => {
    const samples = [0, -0, 42, -1234.567, 9876543.21]
    for (const locale of ['en', 'tr', 'de', 'ja'] as const) {
      setActiveLocale(locale)
      for (const n of samples) {
        const { unmount } = render(<PropertyCell value={n} type="number" />)
        expect(screen.getByText(n.toLocaleString(locale))).toBeInTheDocument()
        unmount()
      }
    }
    const { unmount } = render(<PropertyCell value="not-a-number" type="number" />)
    expect(screen.getByText('not-a-number')).toBeInTheDocument()
    unmount()
  })
})

describe('lazy TruncatedTooltip on TextCell', () => {
  it('does zero scrollWidth reads on mount and only mounts Tooltip on hover/focus when truncated', () => {
    const origScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth')
    const origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    let scrollWidthReads = 0
    let simulatedScrollWidth = 80

    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get() {
        scrollWidthReads++
        return simulatedScrollWidth
      }
    })
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return 100
      }
    })

    try {
      const { container, rerender } = render(
        <PropertyCell value="Long overflowing text value" type="text" />
      )
      // Zero layout reads and zero tooltip content on initial mount
      expect(scrollWidthReads).toBe(0)
      expect(screen.getAllByText('Long overflowing text value')).toHaveLength(1)

      const span = container.querySelector('span.truncate') as HTMLElement
      // Non-truncated hover: reads once, does NOT open tooltip
      fireEvent.mouseEnter(span)
      expect(scrollWidthReads).toBe(1)
      expect(screen.getAllByText('Long overflowing text value')).toHaveLength(1)

      // Now simulate truncation (scrollWidth > clientWidth) and hover
      simulatedScrollWidth = 220
      fireEvent.mouseEnter(span)
      expect(scrollWidthReads).toBe(2)
      // TooltipContent now renders alongside the trigger span
      expect(screen.getAllByText('Long overflowing text value')).toHaveLength(2)

      // If value shrinks to a non-truncated string while hovered, the stale tooltip closes immediately
      simulatedScrollWidth = 40
      rerender(<PropertyCell value="Short" type="text" />)
      expect(screen.getAllByText('Short')).toHaveLength(1)

      // Restore truncated value and verify leave + focus/blur lifecycle
      simulatedScrollWidth = 220
      rerender(<PropertyCell value="Long overflowing text value" type="text" />)
      fireEvent.mouseEnter(container.querySelector('span.truncate') as HTMLElement)
      expect(screen.getAllByText('Long overflowing text value')).toHaveLength(2)

      // Leaving closes and unmounts TooltipContent
      const activeSpan = container.querySelector('span.truncate') as HTMLElement
      fireEvent.mouseLeave(activeSpan)
      expect(screen.getAllByText('Long overflowing text value')).toHaveLength(1)

      // Focus also activates tooltip when truncated and blur closes it
      const focusSpan = container.querySelector('span.truncate') as HTMLElement
      fireEvent.focus(focusSpan)
      expect(screen.getAllByText('Long overflowing text value')).toHaveLength(2)
      fireEvent.blur(container.querySelector('span.truncate') as HTMLElement)
      expect(screen.getAllByText('Long overflowing text value')).toHaveLength(1)
    } finally {
      if (origScrollWidth)
        Object.defineProperty(HTMLElement.prototype, 'scrollWidth', origScrollWidth)
      if (origClientWidth)
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', origClientWidth)
    }
  })
})

describe('relation property cells', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders relation values as compact chips', async () => {
    mockResolveRefs([
      {
        uri: 'memry://note/nte_1',
        targetType: 'note',
        targetId: 'nte_1',
        title: 'Richard Doe',
        exists: true
      }
    ])
    render(<PropertyCell type="relation" value={['memry://note/nte_1']} />)
    expect(await screen.findByText('Richard Doe')).toBeInTheDocument()
  })

  it('does not offer editing affordances', async () => {
    mockResolveRefs([
      {
        uri: 'memry://note/nte_1',
        targetType: 'note',
        targetId: 'nte_1',
        title: 'Richard Doe',
        exists: true
      }
    ])
    render(<PropertyCell type="relation" value={['memry://note/nte_1']} />)
    expect(await screen.findByText('Richard Doe')).toBeInTheDocument()
    // No write affordances: no picker to add a ref, no × to remove one. The
    // chip itself IS a button — navigating to the target is a read action, not
    // an edit — so "no buttons at all" is deliberately not the assertion here.
    expect(screen.queryByLabelText('Add relation')).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/^Remove /)).not.toBeInTheDocument()
  })

  it('does not offer editing affordances even when the cell is used editably', async () => {
    mockResolveRefs([
      {
        uri: 'memry://note/nte_1',
        targetType: 'note',
        targetId: 'nte_1',
        title: 'Richard Doe',
        exists: true
      }
    ])
    const onSave = vi.fn()
    render(<EditablePropertyCell type="relation" value={['memry://note/nte_1']} onSave={onSave} />)
    expect(await screen.findByText('Richard Doe')).toBeInTheDocument()
    expect(screen.queryByLabelText(/^Remove /)).not.toBeInTheDocument()

    // The chip is clickable now, but only to navigate. Clicking it must open
    // the target and never enter edit mode or write a value.
    fireEvent.click(screen.getByText('Richard Doe'))
    expect(onSave).not.toHaveBeenCalled()
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'note', entityId: 'nte_1' })
    )
  })

  it('navigates from a chip without letting the click reach the surrounding row', async () => {
    mockResolveRefs([
      {
        uri: 'memry://event/evt_1',
        targetType: 'event',
        targetId: 'evt_1',
        title: 'Lunch',
        exists: true,
        startAt: '2026-08-30T12:00:00.000Z'
      }
    ])
    const onRowClick = vi.fn()
    render(
      // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- test double; keyboard behaviour is not under test
      <div onClick={onRowClick}>
        <PropertyCell type="relation" value={['memry://event/evt_1']} />
      </div>
    )
    fireEvent.click(await screen.findByText('Lunch'))

    expect(mocks.openTab).toHaveBeenCalledWith(expect.objectContaining({ type: 'calendar' }))
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it("shows a note's own emoji in place of the kind icon", async () => {
    mockResolveRefs([
      {
        uri: 'memry://note/nte_1',
        targetType: 'note',
        targetId: 'nte_1',
        title: 'Jane Doe',
        exists: true,
        emoji: '👩'
      }
    ])
    render(<PropertyCell type="relation" value={['memry://note/nte_1']} />)
    expect(await screen.findByText('👩')).toBeInTheDocument()
  })

  it('renders dangling refs in a distinct muted state', async () => {
    mockResolveRefs([
      {
        uri: 'memry://note/nte_gone',
        targetType: 'note',
        targetId: 'nte_gone',
        title: '',
        exists: false
      }
    ])
    render(<PropertyCell type="relation" value={['memry://note/nte_gone']} />)
    const chip = await screen.findByText('Deleted')
    expect(chip.parentElement).toHaveClass('bg-muted', 'text-muted-foreground')
  })

  it('refreshes a mounted journal relation when its file is deleted', async () => {
    const day: ResolvedRelationRef = {
      uri: 'memry://journal/2026-11-08',
      targetType: 'journal',
      targetId: '2026-11-08',
      title: '2026-11-08',
      exists: true
    }
    mockResolveRefs([day])
    render(<PropertyCell type="relation" value={[day.uri]} />)
    expect(await screen.findByText(day.title)).not.toHaveClass('decoration-dashed')

    mockResolveRefs([{ ...day, title: '', exists: false }])
    act(() => {
      const callback = vi.mocked(events.journalEntryDeletedEvent.listen).mock.lastCall![0]
      callback({ event: 'journal-entry-deleted-event', id: 1, payload: { date: day.targetId } })
    })

    await waitFor(() => expect(screen.getByText(day.targetId)).toHaveClass('decoration-dashed'))
    fireEvent.click(screen.getByRole('button', { name: day.targetId }))
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'journal', viewState: { date: day.targetId } })
    )
  })

  it('renders an em dash for an empty relation value without resolving', () => {
    render(<PropertyCell type="relation" value={[]} />)
    expect(screen.getByText('—')).toBeInTheDocument()
    expect(mocks.resolveRefs).not.toHaveBeenCalled()
  })

  it('batches concurrent relation cells on the same page into one resolveRefs call', async () => {
    mockResolveRefs([
      {
        uri: 'memry://note/nte_1',
        targetType: 'note',
        targetId: 'nte_1',
        title: 'Richard Doe',
        exists: true
      },
      {
        uri: 'memry://task/tsk_2',
        targetType: 'task',
        targetId: 'tsk_2',
        title: 'Call mom',
        exists: true
      }
    ])

    // Simulate a page of rows: many relation cells mounting in one commit,
    // the way a virtualized folder table renders its visible rows.
    render(
      <div>
        {Array.from({ length: 50 }, (_, i) => (
          <PropertyCell
            key={i}
            type="relation"
            value={[i % 2 === 0 ? 'memry://note/nte_1' : 'memry://task/tsk_2']}
          />
        ))}
      </div>
    )

    expect((await screen.findAllByText('Richard Doe')).length).toBeGreaterThan(0)
    expect((await screen.findAllByText('Call mom')).length).toBeGreaterThan(0)
    expect(mocks.resolveRefs).toHaveBeenCalledTimes(1)
    expect(mocks.resolveRefs).toHaveBeenCalledWith(
      expect.arrayContaining(['memry://note/nte_1', 'memry://task/tsk_2'])
    )
  })

  it('does not re-resolve when an unrelated prop changes and the value reference is unchanged', async () => {
    mockResolveRefs([
      {
        uri: 'memry://note/nte_1',
        targetType: 'note',
        targetId: 'nte_1',
        title: 'Richard Doe',
        exists: true
      }
    ])

    // The same array reference a stable `note.properties[columnId]` would
    // hand to `info.getValue()` across re-renders — not a fresh literal per
    // render, which is the point of this test.
    const value = ['memry://note/nte_1']
    const { rerender } = render(<PropertyCell type="relation" value={value} />)
    expect(await screen.findByText('Richard Doe')).toBeInTheDocument()
    expect(mocks.resolveRefs).toHaveBeenCalledTimes(1)

    // Simulate a folder-search keystroke: highlightQuery changes on every
    // visible cell, but the relation value itself did not change.
    rerender(<PropertyCell type="relation" value={value} highlightQuery="richard" />)
    // Flush any effect + its batched microtask + a macrotask tick so a
    // spurious resolveRefs call (if the fix regresses) has time to land
    // before we assert it didn't.
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(mocks.resolveRefs).toHaveBeenCalledTimes(1)
  })
})
