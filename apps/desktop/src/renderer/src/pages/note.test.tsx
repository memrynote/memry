import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { commands } from '../../../generated/bindings'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithProviders } from '@tests/utils/render'
import { TaskDetailHost } from '@/components/tasks/task-detail-host'
import { NotePage } from './note'
import {
  answer as answerTrashQuestion,
  askPermanentDelete,
  current as currentTrashQuestion
} from '@/lib/permanent-delete-question'
import { isNewNoteTitlePending, markNewNoteTitlePending } from '@/lib/new-note-title'
import { toast } from 'sonner'
import { contentHash } from '@/lib/content-hash'
import { useEffect, useState } from 'react'
import type React from 'react'
import type * as ReactQueryModule from '@tanstack/react-query'
import type * as UseTagSchemasModule from '@/features/tag-fields/use-tag-schemas'
import type * as VaultLocksStoreModule from '@/lib/vault-locks-store'
import type * as SyncServiceModule from '@/services/sync-service'
import type * as BacklinksModule from '@/components/note/backlinks'
import type * as UseNotesQueryModule from '@/hooks/use-notes-query'
import type * as NotesServiceModule from '@/services/notes-service'
import type { DocReadOnly } from '@/sync/yjs-ipc-provider'

// The reveal action's label branches on platform. Pin macOS so these
// assertions read the Finder wording whatever host the suite runs on.
Object.defineProperty(navigator, 'platform', {
  value: 'MacIntel',
  configurable: true,
  // Enumerable so it survives the `{ ...navigator }` spreads some suites
  // use to stub the clipboard.
  enumerable: true
})

const mocks = vi.hoisted(() => ({
  isNoteLocked: false,
  /** What the vault's own health ask says (`useDatabaseReadOnly`). */
  databaseReadOnly: false,
  isNoteExcluded: false,
  /** The links hook and the backlinks panel as they ship, fed by the `notesGetLinks` binding. */
  realLinks: false,
  /** Null: the note's own lock follows `isNoteLocked`. */
  hasOwnNoteLock: null as boolean | null,
  setVaultLock: vi.fn(),
  propertyCanEdit: null as (() => boolean) | null,
  noteState: {
    note: null as Record<string, unknown> | null,
    isLoading: false,
    isFetchedAfterMount: true,
    isFetching: false,
    error: null as Error | null
  },
  refetchNote: vi.fn(),
  createNote: vi.fn(),
  updateNote: vi.fn(),
  renameNote: vi.fn(),
  resolveByTitle: vi.fn(async (): Promise<unknown> => null),
  deleteNote: vi.fn(),
  moveNote: vi.fn(),
  openTab: vi.fn(),
  closeTab: vi.fn(),
  setTabDeleted: vi.fn(),
  updateTabTitleByEntityId: vi.fn(),
  revealInFinder: vi.fn(),
  openExternal: vi.fn(),
  openSidebarItem: vi.fn(),
  invalidateQueries: vi.fn(),
  handleAddProperty: vi.fn(),
  handleDeleteProperty: vi.fn(),
  handlePropertyChange: vi.fn(),
  handlePropertyNameChange: vi.fn(),
  handlePropertyOrderChange: vi.fn(),
  propertyOnBlocked: null as
    | ((action: 'update' | 'add' | 'remove' | 'rename' | 'reorder') => void)
    | null,
  setPropertiesCollapsed: vi.fn(),
  togglePropertiesCollapsed: vi.fn(),
  toggleBookmark: vi.fn(),
  setReminder: vi.fn(),
  setLocalOnly: vi.fn(),
  notesUpdate: vi.fn(),
  resolveWikiLink: vi.fn(),
  registerPendingSave: vi.fn(),
  unregisterPendingSave: vi.fn(),
  pickerOnValueChange: null as ((value: string) => void) | null,
  /** The newest `onMarkdownChange` the editor was handed, kept for late calls. */
  onMarkdownChange: null as ((markdown: string) => void) | null,
  onReadOnlyChange: undefined as ((readOnly: DocReadOnly | null) => void) | undefined,
  contentAreaMounts: 0,
  /** What the tab would persist; the mind-map toggle lives in here. */
  tabViewState: {} as Record<string, unknown>,
  /** The focused tab of the focused group, as the tabs context reports it. */
  focusedTab: { tabId: '/notes/note-1', groupId: 'group-1' },
  spatialCanvasEnabled: true,
  direction: 'ltr' as 'ltr' | 'rtl',
  /** Blocks the mocked editor reports as its live document. */
  editorBlocks: [] as unknown[],
  /** One entry per editor the mocked content area built. */
  editorInstances: [] as unknown[],
  /** The controls the map surface hands up to its toolbar. */
  mindMapFit: vi.fn(),
  /**
   * The live map's camera. True by default — a map that is showing the block is
   * the interesting case, and the fallback path sets it false explicitly.
   */
  mindMapFocus: vi.fn(() => true),
  mindMapCopyImage: vi.fn(),
  mindMapCopyVector: vi.fn(),
  onDeleted: vi.fn(),
  onUpdated: vi.fn(),
  onRenamed: vi.fn(),
  deletedHandler: null as ((event: { id: string }) => void) | null,
  createdHandler: null as ((event: { note: { id: string; title: string } }) => void) | null,
  updatedHandler: null as
    | ((event: { id: string; changes: Record<string, unknown>; source?: string }) => void)
    | null,
  renamedHandler: null as ((event: { id: string; newTitle: string }) => void) | null,
  /** The page's created, delete and rename listeners went live (`onListening`). */
  createdListening: undefined as (() => void) | undefined,
  deletedListening: undefined as (() => void) | undefined,
  renamedListening: undefined as (() => void) | undefined,
  movedListening: undefined as (() => void) | undefined,
  getListItem: vi.fn(),
  droppedHandler: null as (() => void) | null,
  outsideKeptHandler: null as ((event: { id: string }) => void) | null,
  notesGet: vi.fn(),
  getFile: vi.fn(),
  findInPageEnabled: undefined as boolean | undefined,
  findInPage: {
    isOpen: true,
    query: 'ship',
    matchCount: 2,
    currentIndex: 1,
    inputRef: { current: null },
    open: vi.fn(),
    setQuery: vi.fn(),
    next: vi.fn(),
    prev: vi.fn(),
    close: vi.fn()
  }
}))

vi.mock('@memry/i18n/renderer', () => ({
  // Keyless calls still render as the bare key; interpolated ones append their
  // values so a test can prove the caller actually passed them through.
  useT: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key
  }),
  useDirection: () => mocks.direction
}))

vi.mock('react-i18next', () => ({
  getI18n: () => ({ getFixedT: () => (key: string) => key })
}))

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn()
  })
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof ReactQueryModule>()
  return {
    ...actual,
    useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries })
  }
})

vi.mock('@/hooks/use-notes-query', async (importOriginal) => {
  const actual = await importOriginal<typeof UseNotesQueryModule>()
  return {
    graphKeys: { local: (id: string) => ['graph', id] },
    notesKeys: { note: (id: string) => ['notes', 'note', id] },
    // A query that does not read on mount never answers after it from a fresh cache.
    useNote: (_id: string, options?: { readOnMount?: boolean }) => ({
      note: mocks.noteState.note,
      isLoading: mocks.noteState.isLoading,
      isFetching: mocks.noteState.isFetching,
      isFetchedAfterMount: options?.readOnMount === true && mocks.noteState.isFetchedAfterMount,
      error: mocks.noteState.error,
      refetch: mocks.refetchNote
    }),
    useNoteMutations: () => ({
      createNote: { mutateAsync: mocks.createNote },
      updateNote: { mutateAsync: mocks.updateNote },
      renameNote: { mutateAsync: mocks.renameNote },
      deleteNote: { mutateAsync: mocks.deleteNote },
      moveNote: { mutateAsync: mocks.moveNote }
    }),
    useNoteLinksQuery: (...args: Parameters<typeof actual.useNoteLinksQuery>) =>
      mocks.realLinks
        ? actual.useNoteLinksQuery(...args)
        : {
            incoming: [
              {
                sourceId: 'backlink-1',
                sourceTitle: 'Backlink Note',
                sourcePath: 'notes/Work/backlink.md',
                contexts: [{ snippet: 'See [[Test Note]]', linkStart: 4, linkEnd: 17 }]
              },
              // Same sourceId as above, but referenced through a relation property
              // instead of a wikilink — must resolve to a different `id` (see
              // backlinkId in components/note/backlinks/types.ts).
              {
                sourceId: 'backlink-1',
                sourceTitle: 'Backlink Note',
                sourcePath: 'notes/Work/backlink.md',
                contexts: [],
                via: { kind: 'property', propertyName: 'father' }
              }
            ],
            outgoing: [
              { sourceId: 'note-1', targetId: 'existing-note', targetTitle: 'Existing Note' },
              { sourceId: 'note-1', targetId: null, targetTitle: 'New Note' }
            ],
            isLoading: false
          },
    useNoteTagsQuery: () => ({
      tags: [
        { tag: 'work', color: 'blue' },
        { tag: 'later', color: 'green' }
      ]
    })
  }
})

vi.mock('@/features/tag-fields/use-tag-schemas', async (importOriginal) => ({
  ...(await importOriginal<typeof UseTagSchemasModule>()),
  useTagSchemas: () => ({ data: undefined, isLoading: false }),
  useResolvedTag: () => null,
  useObjectIdentity: () => null,
  useObjectIdentityLookup: () => () => null
}))

vi.mock('@/hooks/use-property-section', () => ({
  usePropertySection: ({
    onBlocked,
    canEdit
  }: {
    onBlocked: (action: 'update' | 'add' | 'remove' | 'rename' | 'reorder') => void
    canEdit: () => boolean
  }) => {
    mocks.propertyOnBlocked = onBlocked
    mocks.propertyCanEdit = canEdit
    return {
      properties: [{ id: 'p1', name: 'Status', value: 'Draft', type: 'text' }],
      values: { Status: 'Draft' },
      handleSetFieldValue: vi.fn(),
      newlyAddedPropertyId: null,
      handlePropertyChange: mocks.handlePropertyChange,
      handleAddProperty: mocks.handleAddProperty,
      handleDeleteProperty: mocks.handleDeleteProperty,
      handlePropertyNameChange: mocks.handlePropertyNameChange,
      handlePropertyOrderChange: mocks.handlePropertyOrderChange
    }
  }
}))

vi.mock('@/hooks/use-properties-collapsed', () => ({
  usePropertiesCollapsed: () => [
    false,
    mocks.togglePropertiesCollapsed,
    mocks.setPropertiesCollapsed
  ]
}))

vi.mock('@/hooks/use-tasks-linked-to-note', () => ({
  useTasksLinkedToNote: () => ({
    tasks: [{ id: 'task-1', title: 'Linked task', projectId: 'project-1' }],
    isLoading: false
  })
}))

vi.mock('@/services/notes-service', async (importOriginal) => {
  const actual = await importOriginal<typeof NotesServiceModule>()
  return {
    ...actual,
    getNoteListItem: mocks.getListItem,
    notesService: {
      ...actual.notesService,
      setLocalOnly: mocks.setLocalOnly,
      update: mocks.notesUpdate,
      revealInFinder: mocks.revealInFinder,
      openExternal: mocks.openExternal,
      // #800 getFile probe (note.tsx): null → treated as a real markdown note.
      getFile: mocks.getFile,
      get: mocks.notesGet,
      resolveByTitle: mocks.resolveByTitle,
      // The cover picker lists the vault's attachments when it opens.
      listVaultAttachments: async () => []
    },
    onNoteEventsDropped: (handler: () => void) => {
      mocks.droppedHandler = handler
      return vi.fn()
    },
    onNoteOutsideEditKept: (handler: (event: { id: string }) => void) => {
      mocks.outsideKeptHandler = handler
      return vi.fn()
    },
    onNoteCreated: (
      handler: (event: { note: { id: string; title: string } }) => void,
      listening?: () => void
    ) => {
      mocks.createdHandler = handler
      mocks.createdListening = listening
      return vi.fn()
    },
    onNoteDeleted: (handler: (event: { id: string }) => void, listening?: () => void) => {
      mocks.deletedHandler = handler
      mocks.deletedListening = listening
      mocks.onDeleted(handler)
      return vi.fn()
    },
    onNoteUpdated: (
      handler: (event: { id: string; changes: Record<string, unknown>; source?: string }) => void
    ) => {
      mocks.updatedHandler = handler
      mocks.onUpdated(handler)
      return vi.fn()
    },
    onNoteRenamed: (
      handler: (event: { id: string; newTitle: string }) => void,
      listening?: () => void
    ) => {
      mocks.renamedHandler = handler
      mocks.renamedListening = listening
      mocks.onRenamed(handler)
      return vi.fn()
    },
    onNoteMoved: (_handler: unknown, listening?: () => void) => {
      mocks.movedListening = listening
      return vi.fn()
    }
  }
})

vi.mock('@/services/sync-service', async (importOriginal) => ({
  ...(await importOriginal<typeof SyncServiceModule>()),
  syncService: { downloadNoteFiles: () => Promise.resolve({ success: true }) },
  onSyncStatusChanged: () => () => undefined
}))

vi.mock('@/lib/wikilink-resolver', () => ({
  resolveWikiLink: mocks.resolveWikiLink
}))

vi.mock('@/contexts/tabs', () => {
  // Stable across renders: `useTabViewState` puts these in hook dependencies.
  const tabActions = {
    dispatch: (action: { type: string; payload: { viewState?: Record<string, unknown> } }) => {
      if (action.type !== 'SAVE_TAB_STATE') return
      Object.assign(mocks.tabViewState, action.payload.viewState ?? {})
    },
    getTab: () => ({ viewState: mocks.tabViewState })
  }
  return {
    useTabs: () => ({
      openTab: mocks.openTab,
      closeTab: mocks.closeTab,
      setTabDeleted: mocks.setTabDeleted,
      updateTabTitleByEntityId: mocks.updateTabTitleByEntityId
    }),
    // useOpenPage (wiki/backlink navigation preference) and NotePage actions read from here.
    useTabActions: () => ({
      openTab: mocks.openTab,
      closeTab: mocks.closeTab,
      setTabDeleted: mocks.setTabDeleted,
      updateTabTitleByEntityId: mocks.updateTabTitleByEntityId,
      saveTabState: tabActions.saveTabState
    }),
    useTabActionsOptional: () => tabActions,
    useIsTabActive: (tabId: string, groupId?: string) =>
      tabId === mocks.focusedTab.tabId && groupId === mocks.focusedTab.groupId,
    useActiveTab: () => ({
      id: '/notes/note-1',
      entityId: 'note-1',
      viewState: { highlightText: 'Important', highlightStart: 1, highlightEnd: 10 }
    })
  }
})

vi.mock('@/contexts/tabs/tab-identity', () => ({
  useTabIdentity: () => ({ tabId: '/notes/note-1', groupId: 'group-1' })
}))

// Similar notes and tag suggestions subscribe to note updates too; the
// notes-service mock above keeps only the LAST subscriber, which must stay the
// page's own. The sections are covered in their own tests.
vi.mock('@/hooks/use-note-similarity', () => ({
  useSimilarNotes: () => [],
  useTagSuggestions: () => []
}))

vi.mock('@/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({
    flags: { spatialCanvas: mocks.spatialCanvasEnabled },
    isLoading: false,
    error: null,
    isEnabled: (feature: string) =>
      feature === 'spatialCanvas' ? mocks.spatialCanvasEnabled : true,
    setFlag: vi.fn()
  })
}))

// The map's drawing chunk imports Excalidraw; the accessible tree beside it is
// what these tests read, and what an end-to-end run reads too.
vi.mock('@/components/note/mind-map/mind-map-canvas', () => ({
  MindMapCanvas: ({
    elements,
    onOpenLink,
    onControlsChange
  }: {
    elements: Array<{ id: string; customData?: { memryHref: string } }>
    onOpenLink: (href: string) => void
    onControlsChange?: (controls: Record<string, unknown> | null) => void
  }) => {
    // The real surface hands its controls up once it is live and takes them
    // back when it goes away; the toolbar is wired to nothing until it does.
    useEffect(() => {
      onControlsChange?.({
        fit: mocks.mindMapFit,
        focus: mocks.mindMapFocus,
        copyImage: mocks.mindMapCopyImage,
        copyVector: mocks.mindMapCopyVector
      })
      return () => onControlsChange?.(null)
    }, [onControlsChange])
    return (
      <div data-testid="mind-map-canvas" data-element-count={elements.length}>
        {/* The real surface hit-tests the box under the cursor and hands its
            deep link back — the whole bounding box, as view mode's own link hit
            test used to do for us. The href lives in `customData` rather than
            `link` so the library paints no glyph over the map. Standing in for
            that is all this needs to do; everything downstream is the real
            path. */}
        {elements
          .filter((element) => Boolean(element.customData?.memryHref))
          .map((element) => (
            <button
              key={element.id}
              type="button"
              data-testid={`mind-map-box-${element.id}`}
              onClick={() => onOpenLink(element.customData!.memryHref)}
            >
              {element.customData!.memryHref}
            </button>
          ))}
      </div>
    )
  }
}))

const createNoteFromNote = vi.hoisted(() => vi.fn())

vi.mock('@/hooks/use-create-note-from-note', () => ({
  useCreateNoteFromNote: () => createNoteFromNote
}))

vi.mock('@/hooks/use-sidebar-navigation', () => ({
  useSidebarNavigation: () => ({ openSidebarItem: mocks.openSidebarItem })
}))

vi.mock('@/hooks/use-note-reminders', () => ({
  useNoteReminders: () => ({
    activeReminders: [],
    hasActiveReminder: false,
    actions: {
      setReminder: mocks.setReminder,
      editReminder: vi.fn(),
      deleteReminder: vi.fn()
    }
  })
}))

vi.mock('@/hooks/use-bookmarks', () => ({
  useIsBookmarked: () => ({ isBookmarked: false, toggle: mocks.toggleBookmark })
}))

vi.mock('@/hooks/use-editor-settings', () => ({
  EDITOR_NORMAL_CONTENT_WIDTH: '640px',
  useEditorSettings: () => ({
    settings: { toolbarMode: 'floating', width: 'normal' }
  })
}))

vi.mock('@/hooks/use-find-in-page', () => ({
  useFindInPage: (_container: unknown, enabled?: boolean) => {
    // Captured because whether this hook is switched on is the whole question
    // on a large-file surface: it walks the mounted DOM, and the mounted DOM
    // there is a few dozen virtualized rows out of millions.
    mocks.findInPageEnabled = enabled
    return mocks.findInPage
  }
}))

// The page only decides whether the viewer mounts; its session is the viewer's own test's.
vi.mock('@/hooks/use-large-file-session', () => ({
  useLargeFileSession: () => ({
    state: { status: 'opening' },
    sessionId: null,
    getLine: () => undefined,
    isTruncated: () => false,
    ensureRange: () => {}
  })
}))

vi.mock('@/hooks/use-graph-data', () => ({
  graphKeys: { local: (id: string) => ['graph', id] }
}))

vi.mock('@/lib/save-registry', () => ({
  registerPendingSave: mocks.registerPendingSave,
  unregisterPendingSave: mocks.unregisterPendingSave
}))

// The in-page agent review mounts a real BlockNote editor; these tests cover
// the page with no agent edit pending.
vi.mock('@/components/note/agent-review', () => ({
  AgentReviewSurface: () => null,
  useAgentBodyReview: () => null
}))

vi.mock('@/components/note', () => ({
  NoteLayout: ({
    children,
    headings,
    actions,
    topBar,
    breadcrumb,
    stats,
    sideRail,
    overlay,
    cover,
    marqueeZoneRef,
    onHeadingClick
  }: {
    children: React.ReactNode
    headings: Array<{ id: string }>
    actions: React.ReactNode
    topBar: React.ReactNode
    breadcrumb: React.ReactNode
    stats?: { wordCount?: number }
    sideRail?: React.ReactNode
    overlay?: React.ReactNode
    cover?: React.ReactNode
    marqueeZoneRef: (element: HTMLDivElement | null) => void
    onHeadingClick: (id: string) => void
  }) => (
    <div>
      <div ref={marqueeZoneRef} data-testid="marquee-zone" />
      {cover}
      <div data-testid="heading-count">{headings.length}</div>
      <div data-testid="word-count">{stats?.wordCount}</div>
      <button type="button" onClick={() => onHeadingClick('heading-1')}>
        Jump heading
      </button>
      {/* The outline panel stays visible in map mode, so it is reachable here
          in both modes — which is the point of the assertions that use it. */}
      <button type="button" onClick={() => onHeadingClick('b-h1')}>
        Jump Alpha
      </button>
      {topBar}
      {breadcrumb}
      {actions}
      {children}
      {sideRail}
      {overlay}
    </div>
  ),
  ContentArea: ({
    initialContent,
    externalContentRevision,
    onMarkdownChange,
    onHeadingsChange,
    onLinkClick,
    onInternalLinkClick,
    onInlineTagsChange,
    focusAtEndRef,
    review,
    onReadOnlyChange,
    editable,
    noteTags
  }: {
    initialContent: string
    externalContentRevision?: number
    onMarkdownChange: (markdown: string) => void
    onHeadingsChange: (
      headings: Array<{ id: string; level: number; text: string; position: number }>
    ) => void
    onLinkClick: (href: string) => void
    onInternalLinkClick: (target: string) => void
    onInlineTagsChange: (tags: string[], origin: 'load' | 'edit') => void
    focusAtEndRef: React.RefObject<(() => void) | null>
    review?: { onEditorReady?: (editor: unknown) => void }
    onReadOnlyChange?: (readOnly: DocReadOnly | null) => void
    editable?: boolean
    noteTags?: string[]
  }) => {
    mocks.onMarkdownChange = onMarkdownChange
    mocks.onReadOnlyChange = onReadOnlyChange
    const [content] = useState(initialContent)
    // The editor reads the tags it may promote once, when it binds.
    const [noteTagsAtMount] = useState(noteTags)
    // A fresh mount mints a fresh editor, exactly as the real one does — which
    // is what makes "same instance across a round trip" a real assertion and
    // not a comment.
    const [editor] = useState(() => {
      const instance = {
        get document() {
          return mocks.editorBlocks
        }
      }
      mocks.editorInstances.push(instance)
      return instance
    })
    focusAtEndRef.current = mocks.refetchNote
    // Counting mounts (not renders) is the point: an update from elsewhere must
    // reach the live editor as a prop, never as a fresh editor instance.
    const onEditorReady = review?.onEditorReady
    useEffect(() => {
      mocks.contentAreaMounts += 1
      onEditorReady?.(editor)
      return () => onEditorReady?.(null)
      // oxlint-disable-next-line react/exhaustive-deps
    }, [])
    return (
      <div>
        {/* frozen at mount — changes only when the editor is rebuilt */}
        <div data-testid="editor-content" data-editable={String(editable ?? true)}>
          {content}
        </div>
        {/* the live prop the editor re-reads when the revision moves */}
        <div data-testid="editor-live-content">{initialContent}</div>
        <div data-testid="editor-note-tags-at-mount">{(noteTagsAtMount ?? []).join(',')}</div>
        <div data-testid="editor-external-revision">
          {String(externalContentRevision ?? 'none')}
        </div>
        <div data-id="heading-1" />
        {/* One `[data-id]` per block, exactly as the real editor renders — this
            is what a jump to a block finds, or fails to find. */}
        {(mocks.editorBlocks as Array<{ id: string }>).map((block) => (
          <div key={block.id} data-id={block.id} />
        ))}
        <button type="button" onClick={() => onMarkdownChange('# Changed')}>
          Change markdown
        </button>
        <button
          type="button"
          onClick={() =>
            onHeadingsChange([{ id: 'heading-1', level: 1, text: 'Intro', position: 0 }])
          }
        >
          Change headings
        </button>
        <button type="button" onClick={() => onLinkClick('https://memry.test')}>
          External link
        </button>
        <button type="button" onClick={() => onInternalLinkClick('Existing Note')}>
          Internal note link
        </button>
        <button type="button" onClick={() => onInternalLinkClick('Diagram.pdf')}>
          Internal file link
        </button>
        <button type="button" onClick={() => onInternalLinkClick('New Note')}>
          Internal create link
        </button>
        <button type="button" onClick={() => onInternalLinkClick('Missing.png')}>
          Internal missing file
        </button>
        <button type="button" onClick={() => onInternalLinkClick('Sprint Board')}>
          Internal canvas link
        </button>
        {/* What opening the note reports: the tags the body already carried. */}
        <button type="button" onClick={() => onInlineTagsChange(['work'], 'load')}>
          Load inline tags
        </button>
        <button type="button" onClick={() => onInlineTagsChange(['Work'], 'load')}>
          Load cased inline tags
        </button>
        <button type="button" onClick={() => onInlineTagsChange(['work', 'urgent'], 'edit')}>
          Sync inline tags
        </button>
        <button type="button" onClick={() => onInlineTagsChange([], 'edit')}>
          Clear inline tags
        </button>
      </div>
    )
  }
}))

vi.mock('@/components/note/note-title', () => ({
  NoteTitle: ({
    title,
    onTitleChange,
    placeholder,
    inputRef,
    fresh,
    onFreshEnd,
    disabled
  }: {
    disabled?: boolean
    title: string
    onTitleChange: (title: string) => void
    placeholder?: string
    inputRef?: { current: HTMLTextAreaElement | null }
    fresh?: boolean
    onFreshEnd?: () => void
  }) => (
    <>
      <textarea
        aria-label="Note title field"
        ref={(node) => {
          if (inputRef) inputRef.current = node
        }}
        placeholder={placeholder}
        data-fresh={fresh ? 'true' : 'false'}
        data-disabled={String(!!disabled)}
        onBlur={() => onFreshEnd?.()}
        readOnly
      />
      <button type="button" onClick={() => onTitleChange('Renamed Note')}>
        {title}
      </button>
      <button type="button" onClick={() => onTitleChange('   ')}>
        Blank the title
      </button>
    </>
  )
}))

vi.mock('@/components/note/tags-row', () => ({
  TagsRow: ({
    tags,
    onAddTag,
    onCreateTag,
    onRemoveTag,
    onTagClick
  }: {
    tags: Array<{ id: string; name: string; color: string }>
    onAddTag: (id: string) => void
    onCreateTag: (name: string, color: string) => void
    onRemoveTag: (id: string) => void
    onTagClick: (tag: { name: string; color: string }) => void
  }) => (
    <div>
      <span data-testid="tags-row">{tags.map((tag) => tag.name).join(',')}</span>
      <button type="button" onClick={() => onAddTag('later')}>
        Add tag
      </button>
      <button type="button" onClick={() => onCreateTag('urgent', 'red')}>
        Create tag
      </button>
      <button type="button" onClick={() => onRemoveTag('work')}>
        Remove tag
      </button>
      <button type="button" onClick={() => onTagClick({ name: 'work', color: 'blue' })}>
        Open tag
      </button>
    </div>
  )
}))

vi.mock('@/components/note/info-section', () => ({
  InfoSection: ({
    onToggleExpand,
    onAddProperty,
    onPropertyChange,
    disabled
  }: {
    onToggleExpand: () => void
    onAddProperty: (property: unknown) => void
    onPropertyChange: (id: string, value: unknown) => void
    disabled?: boolean
  }) => (
    <div data-testid="info-section" data-disabled={String(!!disabled)}>
      <button type="button" onClick={onToggleExpand}>
        Toggle properties
      </button>
      <button type="button" onClick={() => onAddProperty({ name: 'Mood', type: 'text' })}>
        Add property
      </button>
      <button type="button" onClick={() => onPropertyChange('p1', 'Done')}>
        Change property
      </button>
    </div>
  )
}))

vi.mock('@/lib/vault-locks-store', async (importOriginal) => ({
  ...(await importOriginal<typeof VaultLocksStoreModule>()),
  useIsNoteLocked: () => mocks.isNoteLocked,
  useHasOwnNoteLock: () => mocks.hasOwnNoteLock ?? mocks.isNoteLocked,
  setVaultLock: mocks.setVaultLock
}))

vi.mock('@/hooks/use-database-read-only', () => ({
  useDatabaseReadOnly: () => mocks.databaseReadOnly
}))

vi.mock('@/components/note/note-cover', () => ({
  NoteCover: ({
    disabled,
    onChange
  }: {
    disabled?: boolean
    onChange?: (event: React.MouseEvent<HTMLElement>) => void
  }) => (
    <div data-testid="note-cover" data-disabled={String(!!disabled)}>
      <button type="button" onClick={onChange}>
        Change cover
      </button>
    </div>
  )
}))

vi.mock('@/lib/excluded-notes-store', () => ({
  useIsNoteExcluded: () => mocks.isNoteExcluded
}))

vi.mock('@/components/note/ghost-affordance-row', () => ({
  GhostAffordanceRow: ({ onAddProperty }: { onAddProperty: (property: unknown) => void }) => (
    <button type="button" onClick={() => onAddProperty({ name: 'Ghost', type: 'text' })}>
      Ghost property
    </button>
  )
}))

vi.mock('@/components/note/backlinks', async (importOriginal) => {
  const actual = await importOriginal<typeof BacklinksModule>()
  return {
    ...actual,
    // Fetches through its own service hook; covered by UnlinkedMentionsSection.test.tsx.
    UnlinkedMentionsSection: () => null,
    BacklinksSection: (props: React.ComponentProps<typeof actual.BacklinksSection>) =>
      mocks.realLinks ? (
        <actual.BacklinksSection {...props} />
      ) : (
        (({
          backlinks,
          onBacklinkClick
        }: {
          backlinks: { id: string }[]
          onBacklinkClick: (noteId: string, mention?: { snippet: string }) => void
        }) => (
          <div>
            <button
              type="button"
              onClick={() => onBacklinkClick('backlink-1', { snippet: '[[Test Note]]' })}
            >
              Open backlink
            </button>
            {backlinks.map((backlink) => (
              <span key={backlink.id} data-testid="backlink-id">
                {backlink.id}
              </span>
            ))}
          </div>
        ))(props)
      )
  }
})

// Stands in for the drawer the tab's host opens over the note; the drawer
// itself is covered by its own tests.
vi.mock('@/components/tasks/hosted-task-detail-drawer', () => ({
  HostedTaskDetailDrawer: ({ taskId }: { taskId: string }) => (
    <aside aria-label="Task details">{taskId}</aside>
  )
}))

vi.mock('@/components/note/linked-tasks', () => ({
  LinkedTasksSection: ({ onTaskClick }: { onTaskClick: (id: string) => void }) => (
    <button type="button" onClick={() => onTaskClick('task-1')}>
      Open linked task
    </button>
  )
}))

vi.mock('@/components/reminder', () => ({
  ReminderPicker: ({
    trigger,
    onSelect
  }: {
    trigger: React.ReactNode
    onSelect: (date: Date) => void
  }) => (
    <div>
      {trigger}
      <button type="button" onClick={() => onSelect(new Date('2026-05-10'))}>
        Pick reminder
      </button>
    </div>
  )
}))

vi.mock('@/components/ui/button', () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...props}>
      {children}
    </button>
  )
}))

vi.mock('@/components/ui/picker', () => ({
  Picker: Object.assign(
    ({
      children,
      onValueChange
    }: {
      children: React.ReactNode
      onValueChange?: (value: string) => void
    }) => {
      mocks.pickerOnValueChange = onValueChange ?? null
      return <div>{children}</div>
    },
    {
      Trigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
      Content: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
      List: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
      Item: ({
        label,
        value,
        icon,
        trailing,
        disabled
      }: {
        label: string
        value: string
        icon?: React.ReactNode
        trailing?: React.ReactNode
        disabled?: boolean
      }) => (
        <button
          type="button"
          data-value={value}
          disabled={disabled}
          onClick={() => mocks.pickerOnValueChange?.(value)}
        >
          {icon}
          {label}
          {trailing}
        </button>
      ),
      Search: () => null,
      Separator: () => <hr />
    }
  )
}))

vi.mock('@/components/ui/switch', () => ({
  Switch: () => <span data-testid="switch" />
}))

vi.mock('@/components/folder-view/move-to-folder-dialog', () => ({
  MoveToFolderDialog: ({
    open,
    noteIds,
    currentFolder,
    onMove
  }: {
    open: boolean
    noteIds: string[]
    currentFolder?: string
    onMove: (folder: string) => void
  }) =>
    open ? (
      <div data-testid="move-dialog">
        <span>{`move:${noteIds.join(',')}:${currentFolder ?? ''}`}</span>
        <button type="button" onClick={() => onMove('Work')}>
          Confirm move
        </button>
      </div>
    ) : null
}))

vi.mock('@/components/ui/alert-dialog', () => ({
  AlertDialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div data-testid="delete-dialog">{children}</div> : null,
  AlertDialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  AlertDialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  AlertDialogCancel: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  AlertDialogAction: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...props}>
      {children}
    </button>
  )
}))

vi.mock('@/components/note/export-dialog', () => ({
  ExportDialog: ({ open, noteTitle }: { open: boolean; noteTitle: string }) =>
    open ? <div>Export {noteTitle}</div> : null
}))

vi.mock('@/components/note/apply-template-to-note-dialog', () => ({
  ApplyTemplateToNoteDialog: ({
    isOpen,
    noteId,
    onClose
  }: {
    isOpen: boolean
    noteId: string | null
    onClose: () => void
  }) =>
    isOpen ? (
      <div>
        Apply template to {noteId}
        <button type="button" onClick={onClose}>
          Close apply template
        </button>
      </div>
    ) : null
}))

vi.mock('@/components/note/version-history', () => ({
  VersionHistory: ({ open, noteTitle }: { open: boolean; noteTitle: string }) =>
    open ? <div>Version {noteTitle}</div> : null
}))

vi.mock('@/components/note/editor-error-boundary', () => ({
  EditorErrorBoundary: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))

vi.mock('@/components/graph/local-graph-panel', () => ({
  LocalGraphPanel: ({
    onClose,
    onOpenFullGraph
  }: {
    onClose: () => void
    onOpenFullGraph: () => void
  }) => (
    <div>
      Local graph
      <button type="button" onClick={onClose}>
        Close local graph
      </button>
      <button type="button" onClick={onOpenFullGraph}>
        Open full graph
      </button>
    </div>
  )
}))

vi.mock('@/components/note/note-breadcrumb', () => ({
  NoteBreadcrumb: ({ noteTitle }: { noteTitle: string }) => <span>{noteTitle}</span>
}))

vi.mock('@/components/find-bar/find-bar', () => ({
  FindBar: ({
    onClose,
    onNext,
    onPrev
  }: {
    onClose: () => void
    onNext: () => void
    onPrev: () => void
  }) => (
    <div>
      <button type="button" onClick={onNext}>
        Find next
      </button>
      <button type="button" onClick={onPrev}>
        Find prev
      </button>
      <button type="button" onClick={onClose}>
        Close find
      </button>
    </div>
  )
}))

/** The id the note page's editor names its saves with (#4137). */
const EDITOR = expect.any(String)

const note = {
  id: 'note-1',
  title: 'Test Note',
  path: 'notes/Test Note.md',
  content: 'Original body',
  tags: ['work', 'idea'],
  headerTags: ['work'],
  frontmatter: { localOnly: false, fullWidth: false },
  wordCount: 2,
  created: new Date('2026-05-01'),
  modified: new Date('2026-05-09')
}

describe('NotePage', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
    mocks.noteState.note = note
    mocks.noteState.isLoading = false
    mocks.noteState.isFetchedAfterMount = true
    mocks.noteState.isFetching = false
    mocks.noteState.error = null
    // `clearAllMocks` keeps a return value set by a test, so the default that
    // stands for a live map is re-asserted here rather than assumed.
    mocks.mindMapFocus.mockReturnValue(true)
    mocks.updateNote.mockResolvedValue({ success: true })
    mocks.renameNote.mockResolvedValue({ success: true })
    mocks.deleteNote.mockResolvedValue({ success: true })
    mocks.moveNote.mockResolvedValue({ success: true })
    mocks.revealInFinder.mockResolvedValue(undefined)
    mocks.openExternal.mockResolvedValue(undefined)
    mocks.createNote.mockResolvedValue({
      success: true,
      note: { id: 'created-note', title: 'New Note' }
    })
    mocks.setLocalOnly.mockResolvedValue({ success: true })
    mocks.notesUpdate.mockResolvedValue({ success: true })
    mocks.getFile.mockReset().mockResolvedValue(null)
    mocks.pickerOnValueChange = null
    mocks.onMarkdownChange = null
    mocks.propertyOnBlocked = null
    mocks.isNoteLocked = false
    mocks.databaseReadOnly = false
    mocks.isNoteExcluded = false
    mocks.realLinks = false
    mocks.hasOwnNoteLock = null
    mocks.setVaultLock.mockReset().mockResolvedValue(undefined)
    mocks.propertyCanEdit = null
    mocks.contentAreaMounts = 0
    mocks.tabViewState = {}
    mocks.focusedTab = { tabId: '/notes/note-1', groupId: 'group-1' }
    mocks.spatialCanvasEnabled = true
    mocks.direction = 'ltr'
    mocks.editorInstances = []
    mocks.mindMapCopyImage.mockResolvedValue(undefined)
    mocks.mindMapCopyVector.mockResolvedValue(undefined)
    mocks.editorBlocks = [
      { id: 'b-intro', type: 'paragraph', content: [{ type: 'text', text: 'Preamble' }] },
      {
        id: 'b-h1',
        type: 'heading',
        props: { level: 1 },
        content: [{ type: 'text', text: 'Alpha' }]
      },
      {
        id: 'b-h2',
        type: 'heading',
        props: { level: 3 },
        content: [{ type: 'text', text: 'Alpha detail' }]
      }
    ]
    Element.prototype.scrollIntoView = vi.fn()
    mocks.resolveWikiLink.mockImplementation((target: string) => {
      if (target === 'Existing Note')
        return Promise.resolve({ type: 'note', id: 'existing-note', title: 'Existing Note' })
      if (target === 'Diagram.pdf')
        return Promise.resolve({ type: 'file', id: 'file-1', title: 'Diagram.pdf', icon: 'file' })
      if (target === 'New Note') return Promise.resolve({ type: 'create', title: 'New Note' })
      if (target === 'Sprint Board')
        return Promise.resolve({ type: 'canvas', id: 'canvas-1', title: 'Sprint Board' })
      return Promise.resolve({ type: 'not-found' })
    })
  })

  it('creates a new note from this note through the more menu (#2329)', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)

    fireEvent.click(await screen.findByRole('button', { name: 'newNoteFromNote.action' }))

    expect(createNoteFromNote).toHaveBeenCalledWith('note-1')
  })

  it('opens a canvas a wiki link names (#1983)', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)

    fireEvent.click(await screen.findByText('Internal canvas link'))

    await waitFor(() =>
      expect(mocks.openTab).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'canvas',
          title: 'Sprint Board',
          path: '/canvas/canvas-1',
          entityId: 'canvas-1'
        }),
        expect.anything()
      )
    )
  })

  it('renders empty, loading, and error states', async () => {
    const { rerender } = renderWithProviders(<NotePage />)
    expect(screen.getByText('page.empty.title')).toBeInTheDocument()

    mocks.noteState.isLoading = true
    rerender(<NotePage noteId="note-1" />)
    expect(screen.queryByText('Test Note')).not.toBeInTheDocument()

    mocks.noteState.isLoading = false
    mocks.noteState.error = new Error('load failed')
    rerender(<NotePage noteId="note-1" />)
    expect(await screen.findByText('load failed')).toBeInTheDocument()
    fireEvent.click(screen.getByText('button.retry'))
    expect(mocks.refetchNote).toHaveBeenCalled()
  })

  it('focuses an empty title named by its placeholder on a just-created note', async () => {
    markNewNoteTitlePending('note-1')
    renderWithProviders(<NotePage noteId="note-1" />)

    const field = await screen.findByRole('textbox', { name: 'Note title field' })
    expect(field).toHaveAttribute('data-fresh', 'true')
    expect(field).toHaveAttribute('placeholder', 'New note')
    await waitFor(() => expect(field).toHaveFocus())
    expect(isNewNoteTitlePending('note-1')).toBe(false)

    act(() => field.blur())
    expect(field).toHaveAttribute('data-fresh', 'false')
    expect(field).toHaveAttribute('placeholder', 'editor.title.untitled')
  })

  it('focuses the title of a just-created note whose file probe answers after the note', async () => {
    let answerProbe!: (file: null) => void
    mocks.getFile.mockReturnValue(new Promise<null>((resolve) => (answerProbe = resolve)))
    markNewNoteTitlePending('note-1')
    renderWithProviders(<NotePage noteId="note-1" />)
    // Frames pass with the note loaded and the page still waiting on the probe.
    for (let frame = 0; frame < 3; frame++) {
      await act(() => new Promise((resolve) => requestAnimationFrame(resolve)))
    }
    expect(screen.queryByRole('textbox', { name: 'Note title field' })).toBeNull()

    await act(async () => answerProbe(null))
    const field = await screen.findByRole('textbox', { name: 'Note title field' })
    await waitFor(() => expect(field).toHaveFocus())
    expect(isNewNoteTitlePending('note-1')).toBe(false)
  })

  it('refuses a blank title instead of letting the rename contract reject it', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)

    fireEvent.click(await screen.findByRole('button', { name: 'Blank the title' }))

    expect(mocks.renameNote).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('page.toast.titleRequired')
  })

  it('tells the user when the new title is shared by a note in another folder', async () => {
    mocks.resolveByTitle.mockResolvedValueOnce({
      id: 'note-2',
      path: 'notes/Work/Renamed Note.md',
      title: 'Renamed Note',
      fileType: 'markdown'
    })
    mocks.renameNote.mockResolvedValueOnce({ success: true, note: { title: 'Renamed Note' } })
    renderWithProviders(<NotePage noteId="note-1" />)

    fireEvent.click(await screen.findByRole('button', { name: 'Test Note' }))

    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith(
        'page.toast.duplicateTitle:{"title":"Renamed Note","folder":"notes/Work"}'
      )
    )
  })

  it('saves title, tags, properties, backlinks, and linked task navigation', async () => {
    renderWithProviders(
      <TaskDetailHost>
        <NotePage noteId="note-1" />
      </TaskDetailHost>
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Test Note' }))
    expect(mocks.renameNote).toHaveBeenCalledWith({ id: 'note-1', newTitle: 'Renamed Note' })

    expect(screen.getByTestId('tags-row')).toHaveTextContent(/^work$/)

    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }))
    expect(mocks.updateNote).toHaveBeenCalledWith({
      id: 'note-1',
      headerTags: { add: ['later'] }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Create tag' }))
    expect(mocks.updateNote).toHaveBeenCalledWith({
      id: 'note-1',
      headerTags: { add: ['urgent'] }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Remove tag' }))
    expect(mocks.updateNote).toHaveBeenCalledWith({
      id: 'note-1',
      headerTags: { remove: ['work'] }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Open tag' }))
    expect(mocks.openSidebarItem).toHaveBeenCalledWith({
      type: 'tag',
      title: 'work',
      path: '/tags/work',
      entityId: 'work',
      color: 'blue'
    })

    fireEvent.click(screen.getByRole('button', { name: 'Add property' }))
    expect(mocks.setPropertiesCollapsed).toHaveBeenCalledWith(false)
    expect(mocks.handleAddProperty).toHaveBeenCalledWith({ name: 'Mood', type: 'text' })

    fireEvent.click(screen.getByRole('button', { name: 'Open backlink' }))
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'note', entityId: 'backlink-1' }),
      { reuseActiveTab: true }
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open linked task' }))
    expect(await screen.findByRole('complementary', { name: 'Task details' })).toHaveTextContent(
      'task-1'
    )
    expect(mocks.openTab).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'tasks' }))
  })

  it('assigns distinct backlink ids to a wikilink entry and a property entry sharing a sourceId', async () => {
    // Exercises the real page transform (only BacklinksSection itself is
    // mocked) — this is what actually computes `id` via backlinkId(). If the
    // transform reverted to `id: bl.sourceId` for every entry, both spans
    // below would carry the same text.
    renderWithProviders(<NotePage noteId="note-1" />)

    await screen.findByRole('button', { name: 'Test Note' })
    const ids = screen.getAllByTestId('backlink-id').map((el) => el.textContent)
    expect(ids).toEqual(['backlink-1', 'backlink-1:property:father'])
  })

  it('shows every link a dense source holds and how many have no snippet', async () => {
    mocks.realLinks = true
    const getLinks = vi.spyOn(commands, 'notesGetLinks').mockResolvedValue({
      outgoing: [],
      incoming: [
        {
          sourceId: 'dense',
          sourcePath: 'notes/Dense.md',
          sourceTitle: 'Dense',
          contexts: [
            { snippet: 'one [[Test Note]]', linkStart: 4, linkEnd: 17 },
            { snippet: 'two [[Test Note]]', linkStart: 4, linkEnd: 17 }
          ],
          mentionCount: 60,
          truncated: true
        }
      ]
    })

    renderWithProviders(<NotePage noteId="note-1" />)

    expect(await screen.findByText('60')).toBeInTheDocument()
    expect(getLinks).toHaveBeenCalledWith('note-1')
    expect(screen.getByRole('listitem')).toHaveTextContent('backlinks.moreInNote:{"count":58}')
  })

  it('omits the review rail when there are no comments, keeping note controls', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)

    expect(screen.queryByLabelText('comments.railAria')).not.toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Add tag' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add property' })).toBeInTheDocument()
    expect(screen.getByTestId('editor-content')).toHaveTextContent('Original body')
  })

  it('debounces markdown saves and reports typed inline tags', async () => {
    vi.useFakeTimers()
    renderWithProviders(<NotePage noteId="note-1" />)

    fireEvent.click(await screen.findByRole('button', { name: 'editor.toolbar.showLocalGraph' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByText('Local graph')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Change markdown' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })

    expect(mocks.updateNote).toHaveBeenCalledWith({
      id: 'note-1',
      content: '# Changed',
      editor: EDITOR
    })
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['graph', 'note-1'] })

    fireEvent.click(screen.getByRole('button', { name: 'Sync inline tags' }))
    expect(mocks.updateNote).toHaveBeenCalledWith({
      id: 'note-1',
      headerTags: { add: ['work', 'urgent'], remove: [], source: 'inline' }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Clear inline tags' }))
    expect(mocks.updateNote).toHaveBeenCalledWith({
      id: 'note-1',
      headerTags: { add: [], remove: ['work', 'urgent'], source: 'inline' }
    })
  })

  it('hands the editor the inline tags of a body the index has not tagged yet', async () => {
    // #given a note just added to the vault: its body has a tag the index has not projected
    mocks.noteState.note = { ...note, tags: ['work'], content: 'Tagged #fresh here.' }

    renderWithProviders(<NotePage noteId="note-1" />)

    // #then the editor binds with it, so the first open shows the chip
    expect(await screen.findByTestId('editor-note-tags-at-mount')).toHaveTextContent('work,fresh')
  })

  it('hands the editor one chip for a tag the header and the body both name', async () => {
    // #given the header holds `Work` and the body spells it `#work` and `#WORK`
    mocks.noteState.note = {
      ...note,
      tags: ['Work'],
      content: 'Tagged #work and #fresh and #WORK #Fresh.'
    }

    renderWithProviders(<NotePage noteId="note-1" />)

    // #then each tag is listed once, in the header's spelling first
    expect(await screen.findByTestId('editor-note-tags-at-mount')).toHaveTextContent(/^Work,fresh$/)
  })

  it('does not write the note when opening it reports its inline tags', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)
    await screen.findByRole('button', { name: 'Load inline tags' })

    // #when the editor reports the tag set it loaded with
    fireEvent.click(screen.getByRole('button', { name: 'Load inline tags' }))
    fireEvent.click(screen.getByRole('button', { name: 'Load cased inline tags' }))
    await act(async () => {
      await Promise.resolve()
    })

    expect(mocks.updateNote).not.toHaveBeenCalledWith(
      expect.objectContaining({ headerTags: expect.anything() })
    )
  })

  it('removes a tag when the user deletes the inline tag the note opened with', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)
    await screen.findByRole('button', { name: 'Load inline tags' })
    fireEvent.click(screen.getByRole('button', { name: 'Load inline tags' }))

    // #when the user deletes it
    fireEvent.click(screen.getByRole('button', { name: 'Clear inline tags' }))

    expect(mocks.updateNote).toHaveBeenCalledWith({
      id: 'note-1',
      headerTags: { add: [], remove: ['work'], source: 'inline' }
    })
  })

  it('flushes pending markdown saves through the registry and unmount cleanup', async () => {
    vi.useFakeTimers()
    const first = renderWithProviders(<NotePage noteId="note-1" />)

    fireEvent.click(await screen.findByRole('button', { name: 'Change markdown' }))
    const flush = mocks.registerPendingSave.mock.calls[0]?.[1] as (() => Promise<void>) | undefined
    await act(async () => {
      await flush?.()
    })

    expect(mocks.updateNote).toHaveBeenCalledWith({
      id: 'note-1',
      content: '# Changed',
      editor: EDITOR
    })
    first.unmount()
    expect(mocks.unregisterPendingSave).toHaveBeenCalledWith('note-page:note-1', flush)

    vi.clearAllMocks()
    mocks.updateNote.mockResolvedValue({ success: true })
    const second = renderWithProviders(<NotePage noteId="note-1" />)

    fireEvent.click(await screen.findByRole('button', { name: 'Change markdown' }))
    second.unmount()

    expect(mocks.updateNote).toHaveBeenCalledWith({
      id: 'note-1',
      content: '# Changed',
      editor: EDITOR
    })
    expect(mocks.unregisterPendingSave).toHaveBeenCalledWith(
      'note-page:note-1',
      mocks.registerPendingSave.mock.calls[0]?.[1]
    )
  })

  // The editor's teardown flush serializes its last debounced edit async, so it
  // lands after this page's cleanup already flushed and left the save registry
  // (#1900).
  it('saves an edit reported after the page unmounted straight to that note', async () => {
    vi.useFakeTimers()
    const view = renderWithProviders(<NotePage noteId="note-1" />)
    await screen.findByRole('button', { name: 'Change markdown' })
    const reportLateEdit = mocks.onMarkdownChange!

    view.unmount()
    mocks.updateNote.mockClear()
    reportLateEdit('# Typed while closing')

    expect(mocks.updateNote).toHaveBeenCalledWith({
      id: 'note-1',
      content: '# Typed while closing',
      editor: EDITOR
    })
  })

  it('keeps a late edit for the previous note out of the next note’s pending save', async () => {
    vi.useFakeTimers()
    const view = renderWithProviders(<NotePage noteId="note-1" />)
    await screen.findByRole('button', { name: 'Change markdown' })
    const reportLateEdit = mocks.onMarkdownChange!

    view.rerender(<NotePage noteId="note-2" />)
    mocks.updateNote.mockClear()
    reportLateEdit('# Typed in note one')

    expect(mocks.updateNote).toHaveBeenCalledWith({
      id: 'note-1',
      content: '# Typed in note one',
      editor: EDITOR
    })

    // Quit flushes whatever note two has pending; note one's text is not it.
    const flushNoteTwo = mocks.registerPendingSave.mock.calls.find(
      ([key]) => key === 'note-page:note-2'
    )?.[1] as (() => Promise<void>) | undefined
    expect(flushNoteTwo).toBeInstanceOf(Function)
    await act(async () => {
      await flushNoteTwo?.()
      await vi.runOnlyPendingTimersAsync()
    })
    expect(mocks.updateNote).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'note-2' }))
    expect(mocks.updateNote).toHaveBeenCalledTimes(1)
  })

  it('handles toolbar actions, external links, headings, and marquee focus', async () => {
    const openSpy = vi.spyOn(commands, 'shellOpenLink').mockResolvedValue(null)
    renderWithProviders(<NotePage noteId="note-1" />)

    fireEvent.click(await screen.findByRole('button', { name: 'Pick reminder' }))
    expect(mocks.setReminder).toHaveBeenCalledWith(new Date('2026-05-10'), undefined)

    fireEvent.click(screen.getByTitle('editor.toolbar.addBookmark'))
    expect(mocks.toggleBookmark).toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'External link' }))
    expect(openSpy).toHaveBeenCalledWith('https://memry.test')

    fireEvent.click(screen.getByRole('button', { name: 'Jump heading' }))
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'start'
    })

    mocks.refetchNote.mockClear()
    fireEvent.mouseDown(screen.getByTestId('marquee-zone'), { button: 0 })
    expect(mocks.refetchNote).toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'editor.toolbar.showLocalGraph' }))
    expect(await screen.findByText('Local graph')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open full graph' }))
    expect(mocks.openTab).toHaveBeenCalledWith(expect.objectContaining({ type: 'graph' }))

    fireEvent.click(screen.getByRole('button', { name: 'Close local graph' }))
    expect(screen.queryByText('Local graph')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'editor.toolbar.versionHistory' }))
    expect(await screen.findByText('Version Test Note')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'editor.toolbar.export' }))
    expect(await screen.findByText('Export Test Note')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'editor.toolbar.fullWidth' }))
    await waitFor(() =>
      expect(mocks.notesUpdate).toHaveBeenCalledWith({
        id: 'note-1',
        frontmatter: { fullWidth: true }
      })
    )

    fireEvent.click(screen.getByRole('button', { name: 'editor.toolbar.setLocalOnly' }))
    await waitFor(() => expect(mocks.setLocalOnly).toHaveBeenCalledWith('note-1', true))
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['notes', 'localOnlyCount'] })

    openSpy.mockRestore()
  })

  it('routes wiki links to notes, files, creation, and missing-file errors', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)

    fireEvent.click(await screen.findByRole('button', { name: 'Internal note link' }))
    await waitFor(() =>
      expect(mocks.openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'note', entityId: 'existing-note' }),
        { reuseActiveTab: true }
      )
    )

    fireEvent.click(screen.getByRole('button', { name: 'Internal file link' }))
    await waitFor(() =>
      expect(mocks.openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'file', entityId: 'file-1' }),
        { reuseActiveTab: true }
      )
    )

    // Clicking a dead link now asks first (#1716); Create puts the new note
    // next to the linking note (#6759).
    fireEvent.click(screen.getByRole('button', { name: 'Internal create link' }))
    fireEvent.click(await screen.findByText('wikiLinkCreateDialog.create'))
    await waitFor(() =>
      expect(mocks.openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'note', entityId: 'created-note' }),
        { reuseActiveTab: true }
      )
    )
    expect(mocks.createNote).toHaveBeenCalledWith({ title: 'New Note', folder: 'notes' })

    fireEvent.click(screen.getByRole('button', { name: 'Internal missing file' }))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('page.toast.fileNotFound:{"target":"Missing.png"}')
    )

    // Cancel creates nothing.
    mocks.createNote.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Internal create link' }))
    fireEvent.click(await screen.findByText('button.cancel'))
    await waitFor(() =>
      expect(screen.queryByText('wikiLinkCreateDialog.create')).not.toBeInTheDocument()
    )
    expect(mocks.createNote).not.toHaveBeenCalled()

    mocks.createNote.mockResolvedValueOnce({ success: false })
    fireEvent.click(screen.getByRole('button', { name: 'Internal create link' }))
    fireEvent.click(await screen.findByText('wikiLinkCreateDialog.create'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('page.toast.createLinkedFailed'))

    mocks.resolveWikiLink.mockRejectedValueOnce(new Error('resolve failed'))
    fireEvent.click(screen.getByRole('button', { name: 'Internal note link' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('page.toast.openLinkedFailed'))
  })

  it('opens an outgoing link through the wiki-link path, asking before creating a missing one', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)

    const outgoing = within(
      await screen.findByRole('region', { name: 'outgoingLinks.sectionAria' })
    )

    fireEvent.click(outgoing.getByRole('button', { name: 'Existing Note' }))
    await waitFor(() =>
      expect(mocks.openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'note', entityId: 'existing-note' }),
        { reuseActiveTab: true }
      )
    )

    fireEvent.click(outgoing.getByRole('button', { name: 'New Note outgoingLinks.unresolved' }))
    fireEvent.click(await screen.findByText('wikiLinkCreateDialog.create'))
    await waitFor(() =>
      expect(mocks.openTab).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'note', entityId: 'created-note' }),
        { reuseActiveTab: true }
      )
    )
  })

  it('reacts to note events and find controls', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)

    expect(mocks.registerPendingSave).toHaveBeenCalledWith('note-page:note-1', expect.any(Function))

    await screen.findByRole('button', { name: 'Find next' })

    act(() => {
      mocks.deletedHandler?.({ id: 'note-1' })
      mocks.renamedHandler?.({ id: 'note-1', newTitle: 'Remote title' })
      mocks.updatedHandler?.({
        id: 'note-1',
        source: 'external',
        changes: { content: 'Remote body' }
      })
    })

    expect(mocks.setTabDeleted).toHaveBeenCalledWith('note-1', true)
    expect(mocks.updateTabTitleByEntityId).toHaveBeenCalledWith('note-1', 'Remote title')

    fireEvent.click(screen.getByRole('button', { name: 'Find next' }))
    fireEvent.click(screen.getByRole('button', { name: 'Find prev' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close find' }))
    expect(mocks.findInPage.next).toHaveBeenCalled()
    expect(mocks.findInPage.prev).toHaveBeenCalled()
    expect(mocks.findInPage.close).toHaveBeenCalled()
  })

  // Was "remounts the editor for agent-driven note content updates". The update
  // still has to become visible; it must now do so through the live editor
  // instead of destroying and rebuilding it. `editor-content` is frozen at mount,
  // so it staying stale while `editor-live-content` moves is exactly the proof.
  it('hands an agent-driven content update to the live editor instead of remounting it', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)
    expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')
    expect(mocks.contentAreaMounts).toBe(1)

    act(() => {
      mocks.updatedHandler?.({
        id: 'note-1',
        source: 'internal',
        changes: { content: 'Agent edited body' }
      })
    })

    expect(screen.getByTestId('editor-live-content')).toHaveTextContent('Agent edited body')
    expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('1')
    expect(mocks.contentAreaMounts).toBe(1)
  })

  describe('when note events were dropped', () => {
    const revision = () => screen.getByTestId('editor-external-revision').textContent
    let answer: (note: unknown) => void
    beforeEach(() => {
      mocks.notesGet.mockImplementation(
        () =>
          new Promise((resolve) => {
            answer = resolve
          })
      )
    })

    it('hands text changed on disk to the editor, though the note query took it first', async () => {
      const page = renderWithProviders(<NotePage noteId="note-1" />)
      expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')
      expect(revision()).toBe('0')

      act(() => mocks.droppedHandler?.())
      expect(mocks.notesGet).toHaveBeenCalledWith('note-1')
      // The note query refetches on the same signal and answers first.
      mocks.noteState.note = { ...note, content: 'Edited while dropped' }
      page.rerender(<NotePage noteId="note-1" />)
      await act(async () => answer({ id: 'note-1', content: 'Edited while dropped' }))

      expect(revision()).toBe('1')
      expect(screen.getByTestId('editor-live-content')).toHaveTextContent('Edited while dropped')
      expect(mocks.contentAreaMounts).toBe(1)
    })

    it('leaves the editor alone for the same text, a large note, or typing not saved yet', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')
      const dropAndRead = async (fresh: unknown) => {
        act(() => mocks.droppedHandler?.())
        await act(async () => answer(fresh))
      }

      await dropAndRead({ id: 'note-1', content: 'Original body' })
      await dropAndRead({ id: 'note-1', content: '', contentOmitted: true })
      act(() => mocks.onMarkdownChange?.('Typed, not saved'))
      await dropAndRead({ id: 'note-1', content: 'Edited on disk' })

      expect(mocks.notesGet).toHaveBeenCalledTimes(3)
      expect(revision()).toBe('0')
    })

    it('keeps text a save wrote while the read was out', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

      act(() => mocks.droppedHandler?.())
      act(() => mocks.onMarkdownChange?.('Saved during read'))
      await waitFor(() => expect(mocks.updateNote).toHaveBeenCalled(), { timeout: 3000 })
      // The read ran before the save landed on disk.
      await act(async () => answer({ id: 'note-1', content: 'Edited on disk' }))

      expect(revision()).toBe('0')
    })

    it('reads nothing while a save runs', async () => {
      mocks.updateNote.mockImplementation(() => new Promise(() => undefined))
      renderWithProviders(<NotePage noteId="note-1" />)
      expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')
      act(() => mocks.onMarkdownChange?.('Saving now'))
      await waitFor(() => expect(mocks.updateNote).toHaveBeenCalled(), { timeout: 3000 })

      act(() => mocks.droppedHandler?.())
      expect(mocks.notesGet).not.toHaveBeenCalled()
    })
  })

  it('hands an on-disk external content update to the live editor without remounting', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)
    expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')
    expect(mocks.contentAreaMounts).toBe(1)

    act(() => {
      mocks.updatedHandler?.({
        id: 'note-1',
        source: 'external',
        changes: { content: 'Edited on disk' }
      })
    })

    expect(screen.getByTestId('editor-live-content')).toHaveTextContent('Edited on disk')
    expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('1')
    expect(mocks.contentAreaMounts).toBe(1)
  })

  // The note query refetches on each outside edit's event and reads the file. A read slower
  // than the next outside edit returns that edit before its own event arrives (#3967).
  it('takes an outside edit the note query read before its event arrived', async () => {
    const page = renderWithProviders(<NotePage noteId="note-1" />)
    expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')
    const outsideEdit = (content: string) =>
      act(() => {
        mocks.updatedHandler?.({ id: 'note-1', source: 'external', changes: { content } })
      })

    outsideEdit('First edit')
    mocks.noteState.note = { ...note, content: 'First edit\n\nSecond edit' }
    page.rerender(<NotePage noteId="note-1" />)
    outsideEdit('First edit\n\nSecond edit')

    expect(screen.getByTestId('editor-live-content')).toHaveTextContent('Second edit')
    expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('2')
  })

  // Tauri sends a note event on its own thread, so the reply of the edit that caused it can come
  // first (#3967): a header tag's reply carries the template its app edit wrote into the body.
  it('hands an app edit to the editor when the reply that carried it came before its event', async () => {
    const page = renderWithProviders(<NotePage noteId="note-1" />)
    expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

    mocks.noteState.note = { ...note, content: 'Template body' }
    page.rerender(<NotePage noteId="note-1" />)
    act(() => {
      mocks.updatedHandler?.({
        id: 'note-1',
        source: 'external',
        changes: { content: 'Template body' }
      })
    })

    expect(screen.getByTestId('editor-live-content')).toHaveTextContent('Template body')
    expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('1')
  })

  // The save's reply reads the note after the save's turn: an outside edit in between is in its
  // `note`, and only `savedContent` says what the save wrote (#3967).
  it("takes an outside edit the save's reply read after the save", async () => {
    vi.useFakeTimers()
    mocks.updateNote.mockResolvedValue({
      success: true,
      note: { ...note, content: 'Agent wrote this' },
      savedContent: 'Typed'
    })
    renderWithProviders(<NotePage noteId="note-1" />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    act(() => mocks.onMarkdownChange?.('Typed'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    act(() => {
      mocks.updatedHandler?.({
        id: 'note-1',
        source: 'external',
        changes: { content: 'Agent wrote this' }
      })
    })

    expect(screen.getByTestId('editor-live-content')).toHaveTextContent('Agent wrote this')
    expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('1')
  })

  // A tab switch unmounts the page and its event subscription; on return the note opens from the
  // query's cache and only the read on mount brings an outside edit made meanwhile (#3967).
  describe('a note opened from the cache', () => {
    const freshRead = (page: ReturnType<typeof renderWithProviders>, content: string) => {
      mocks.noteState.note = { ...note, content }
      mocks.noteState.isFetchedAfterMount = true
      page.rerender(<NotePage noteId="note-1" />)
    }

    it('takes the outside edit its read on mount found', async () => {
      mocks.noteState.isFetchedAfterMount = false
      const page = renderWithProviders(<NotePage noteId="note-1" />)
      expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

      freshRead(page, 'Edited while closed')

      expect(screen.getByTestId('editor-live-content')).toHaveTextContent('Edited while closed')
      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('1')
    })

    it('keeps typing over it and says so once the typing saves', async () => {
      vi.useFakeTimers()
      mocks.updateNote.mockResolvedValue({
        success: true,
        keptReplacedHash: contentHash('Edited while closed')
      })
      mocks.noteState.isFetchedAfterMount = false
      const page = renderWithProviders(<NotePage noteId="note-1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      act(() => mocks.onMarkdownChange?.('Typed at once'))
      freshRead(page, 'Edited while closed')
      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000)
      })

      expect(mocks.updateNote).toHaveBeenCalledWith({
        id: 'note-1',
        content: 'Typed at once',
        keepReplaced: true,
        editor: EDITOR
      })
      expect(toast).toHaveBeenCalledTimes(1)
    })

    it('leaves the editor alone when the read on mount finds the cached text', async () => {
      mocks.noteState.isFetchedAfterMount = false
      const page = renderWithProviders(<NotePage noteId="note-1" />)
      expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

      freshRead(page, 'Original body')

      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    })

    it('waits for the read on mount, past a text the cache took meanwhile', async () => {
      mocks.noteState.isFetchedAfterMount = false
      const page = renderWithProviders(<NotePage noteId="note-1" />)
      expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

      // A move or a save's answer sets the cached note while the read still runs.
      mocks.noteState.isFetching = true
      freshRead(page, 'Set in the cache')
      mocks.noteState.isFetching = false
      freshRead(page, 'Edited while closed')

      expect(screen.getByTestId('editor-live-content')).toHaveTextContent('Edited while closed')
      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('1')
    })

    it('does not roll the editor back to a read that started before its own save', async () => {
      vi.useFakeTimers()
      mocks.noteState.isFetchedAfterMount = false
      const page = renderWithProviders(<NotePage noteId="note-1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      act(() => mocks.onMarkdownChange?.('Typed'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000)
      })
      expect(mocks.updateNote).toHaveBeenCalledWith({
        id: 'note-1',
        content: 'Typed',
        editor: EDITOR
      })

      freshRead(page, 'Edited while closed')

      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    })
  })

  // An event that comes while a save runs may be the save's echo, an edit the save went over, or
  // one that landed after it: the reply and a read of the file tell which (#3967).
  describe('an outside edit while a save runs', () => {
    let finishSave: (result: unknown) => void = () => undefined
    beforeEach(() => {
      mocks.updateNote.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishSave = resolve
          })
      )
    })
    const saveStarted = async () => {
      const page = renderWithProviders(<NotePage noteId="note-1" />)
      expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')
      act(() => mocks.onMarkdownChange?.('Typed'))
      await waitFor(() => expect(mocks.updateNote).toHaveBeenCalled(), { timeout: 3000 })
      return page
    }
    const event = (content: string) =>
      act(() => {
        mocks.updatedHandler?.({ id: 'note-1', source: 'external', changes: { content } })
      })

    it('takes an edit that landed after the save', async () => {
      mocks.notesGet.mockResolvedValue({ id: 'note-1', content: 'Edited outside' })
      await saveStarted()

      event('Edited outside')
      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
      await act(async () => finishSave({ success: true, savedContent: 'Typed' }))

      await waitFor(() =>
        expect(screen.getByTestId('editor-live-content')).toHaveTextContent('Edited outside')
      )
      expect(toast).not.toHaveBeenCalled()
    })

    it('says so when the save went over the edit', async () => {
      mocks.notesGet.mockResolvedValue({ id: 'note-1', content: 'Typed' })
      await saveStarted()

      event('Edited outside')
      await act(async () =>
        finishSave({
          success: true,
          savedContent: 'Typed',
          keptReplacedHash: contentHash('Edited outside')
        })
      )

      await waitFor(() => expect(toast).toHaveBeenCalledTimes(1))
      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    })

    it('says so when the save went over an edit whose event came before its own echo', async () => {
      mocks.notesGet.mockResolvedValue({ id: 'note-1', content: 'Typed' })
      await saveStarted()

      event('Edited outside')
      event('Typed')
      await act(async () =>
        finishSave({
          success: true,
          savedContent: 'Typed',
          keptReplacedHash: contentHash('Edited outside')
        })
      )

      await waitFor(() => expect(toast).toHaveBeenCalledTimes(1))
      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    })

    it('says so once when the save went over an edit held before it and one during it', async () => {
      mocks.notesGet.mockResolvedValue({ id: 'note-1', content: 'Typed' })
      renderWithProviders(<NotePage noteId="note-1" />)
      expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')
      act(() => mocks.onMarkdownChange?.('Typed'))
      event('Held outside')
      await waitFor(() => expect(mocks.updateNote).toHaveBeenCalled(), { timeout: 3000 })

      event('Edited outside')
      await act(async () =>
        finishSave({
          success: true,
          savedContent: 'Typed',
          keptReplacedHash: contentHash('Edited outside')
        })
      )
      await waitFor(() => expect(mocks.notesGet).toHaveBeenCalled())
      await act(async () => undefined)

      expect(toast).toHaveBeenCalledTimes(1)
    })

    it('says so once when the reply says it kept an outside edit', async () => {
      mocks.notesGet.mockResolvedValue({ id: 'note-1', content: 'Typed' })
      await saveStarted()

      event('Edited outside')
      await act(async () =>
        finishSave({
          success: true,
          savedContent: 'Typed',
          keptOutsideEdit: true,
          keptReplacedHash: contentHash('Edited outside')
        })
      )
      await waitFor(() => expect(mocks.notesGet).toHaveBeenCalled())
      await act(async () => undefined)

      expect(toast).toHaveBeenCalledTimes(1)
    })

    it('reads the file when events were dropped while the save ran', async () => {
      let file = 'Original body'
      mocks.notesGet.mockImplementation(async () => ({ id: 'note-1', content: file }))
      await saveStarted()

      act(() => mocks.droppedHandler?.())
      event('Typed')
      file = 'Edited outside'
      await act(async () => finishSave({ success: true, savedContent: 'Typed' }))

      await waitFor(() =>
        expect(screen.getByTestId('editor-live-content')).toHaveTextContent('Edited outside')
      )
    })

    it('does not roll the editor back to a read that a newer save passed', async () => {
      let answerRead: (value: unknown) => void = () => undefined
      mocks.notesGet.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerRead = resolve
          })
      )
      await saveStarted()
      event('Edited outside')
      await act(async () => finishSave({ success: true, savedContent: 'Typed' }))
      await waitFor(() => expect(mocks.notesGet).toHaveBeenCalled())

      act(() => mocks.onMarkdownChange?.('Typed again'))
      await waitFor(() => expect(mocks.updateNote).toHaveBeenCalledTimes(2), { timeout: 3000 })
      await act(async () => answerRead({ id: 'note-1', content: 'Edited outside' }))

      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    })

    it('keeps the typing a refused save left, and the edit that came meanwhile out of the editor', async () => {
      mocks.notesGet.mockResolvedValue({ id: 'note-1', content: 'Edited outside' })
      await saveStarted()

      event('Edited outside')
      await act(async () => finishSave({ success: false, note: null, error: 'changed' }))
      await waitFor(() => expect(mocks.notesGet).toHaveBeenCalled())
      await act(async () => undefined)
      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')

      // The typing is still unsaved: the next save writes it, over the edit it held.
      mocks.updateNote.mockResolvedValue({
        success: true,
        keptReplacedHash: contentHash('Edited outside')
      })
      const flush = mocks.registerPendingSave.mock.calls.at(-1)?.[1] as () => Promise<void>
      await act(async () => flush())
      expect(mocks.updateNote).toHaveBeenLastCalledWith({
        id: 'note-1',
        content: 'Typed',
        keepReplaced: true,
        editor: EDITOR
      })
      expect(toast).toHaveBeenCalledTimes(1)
    })

    it("keeps a flush's echo out of the editor when a save before it answers first", async () => {
      let finishFlush: (result: unknown) => void = () => undefined
      await saveStarted()
      act(() => mocks.onMarkdownChange?.('Typed more'))
      mocks.updateNote.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFlush = resolve
          })
      )
      const flush = mocks.registerPendingSave.mock.calls.at(-1)?.[1] as () => Promise<void>
      let flushed: Promise<void> = Promise.resolve()
      act(() => {
        flushed = flush()
      })

      await act(async () => finishSave({ success: true, savedContent: 'Typed' }))
      event('Typed more')
      await act(async () => {
        finishFlush({ success: true, savedContent: 'Typed more' })
        await flushed
      })

      expect(mocks.notesGet).not.toHaveBeenCalled()
      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    })

    it('takes the file as its own when an older save answers last', async () => {
      let finishFlush: (result: unknown) => void = () => undefined
      mocks.notesGet.mockResolvedValue({ id: 'note-1', content: 'Typed more' })
      await saveStarted()
      act(() => mocks.onMarkdownChange?.('Typed more'))
      mocks.updateNote.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFlush = resolve
          })
      )
      const flush = mocks.registerPendingSave.mock.calls.at(-1)?.[1] as () => Promise<void>
      let flushed: Promise<void> = Promise.resolve()
      act(() => {
        flushed = flush()
      })

      event('Edited outside')
      await act(async () => {
        finishFlush({
          success: true,
          savedContent: 'Typed more',
          keptReplacedHash: contentHash('Edited outside')
        })
        await flushed
      })
      await act(async () => finishSave({ success: true, savedContent: 'Typed' }))
      await waitFor(() => expect(mocks.notesGet).toHaveBeenCalled())

      await waitFor(() => expect(toast).toHaveBeenCalledTimes(1))
      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    })

    it('takes an outside revert to the text from before the save', async () => {
      mocks.notesGet.mockResolvedValue({ id: 'note-1', content: 'Original body' })
      await saveStarted()

      event('Typed')
      event('Original body')
      await act(async () => finishSave({ success: true, savedContent: 'Typed' }))

      await waitFor(() =>
        expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('1')
      )
      expect(screen.getByTestId('editor-live-content')).toHaveTextContent('Original body')
      expect(toast).not.toHaveBeenCalled()
    })

    it.each([
      ['with', true],
      ['without', false]
    ])(
      'keeps the newer save as the baseline when the older one answers last, %s an outside event',
      async (_, withOutside) => {
        let finishFlush: (result: unknown) => void = () => undefined
        mocks.notesGet.mockResolvedValue({ id: 'note-1', content: 'Typed more' })
        await saveStarted()
        act(() => mocks.onMarkdownChange?.('Typed more'))
        mocks.updateNote.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishFlush = resolve
            })
        )
        const flush = mocks.registerPendingSave.mock.calls.at(-1)?.[1] as () => Promise<void>
        let flushed: Promise<void> = Promise.resolve()
        act(() => {
          flushed = flush()
        })
        if (withOutside) event('Edited outside')
        await act(async () => {
          finishFlush({ success: true, savedContent: 'Typed more' })
          await flushed
        })
        await act(async () => finishSave({ success: true, savedContent: 'Typed' }))
        await act(async () => undefined)
        mocks.updateNote.mockClear()

        // Typing back to the older text is a change: the file holds the newer one.
        act(() => mocks.onMarkdownChange?.('Typed'))
        await waitFor(
          () =>
            expect(mocks.updateNote).toHaveBeenCalledWith({
              id: 'note-1',
              content: 'Typed',
              editor: EDITOR
            }),
          { timeout: 3000 }
        )
      }
    )

    it("hands another note's read on mount to its editor while this note's save runs", async () => {
      mocks.notesGet.mockResolvedValue({ id: 'note-1', content: 'Typed' })
      const page = await saveStarted()

      // A wiki link opens a note from the cache; its read on mount finds an outside edit.
      mocks.noteState.note = { ...note, id: 'note-2', title: 'Two', content: 'Cached two' }
      mocks.noteState.isFetchedAfterMount = false
      page.rerender(<NotePage noteId="note-2" />)
      expect(await screen.findByTestId('editor-content')).toHaveTextContent('Cached two')
      mocks.noteState.note = { ...note, id: 'note-2', title: 'Two', content: 'Edited two' }
      mocks.noteState.isFetchedAfterMount = true
      page.rerender(<NotePage noteId="note-2" />)
      await act(async () => finishSave({ success: true, savedContent: 'Typed' }))
      await act(async () => undefined)

      expect(toast).not.toHaveBeenCalled()
      expect(screen.getByTestId('editor-live-content')).toHaveTextContent('Edited two')
      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('1')
      // The other note's reply left this note's baseline alone.
      act(() => mocks.onMarkdownChange?.('Typed'))
      await waitFor(
        () =>
          expect(mocks.updateNote).toHaveBeenCalledWith({
            id: 'note-2',
            content: 'Typed',
            editor: EDITOR
          }),
        { timeout: 3000 }
      )
    })

    it('keeps the saves of a note the page left apart from the next note', async () => {
      mocks.notesGet.mockImplementation(async (id: string) => ({
        id,
        content: id === 'note-1' ? 'Typed' : 'Two typed'
      }))
      const page = await saveStarted()
      event('Edited outside')

      mocks.noteState.note = { ...note, id: 'note-2', title: 'Two', content: 'Cached two' }
      page.rerender(<NotePage noteId="note-2" />)
      expect(await screen.findByTestId('editor-content')).toHaveTextContent('Cached two')
      let finishTwo: (result: unknown) => void = () => undefined
      mocks.updateNote.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishTwo = resolve
          })
      )
      act(() => mocks.onMarkdownChange?.('Two typed'))
      await waitFor(
        () =>
          expect(mocks.updateNote).toHaveBeenCalledWith({
            id: 'note-2',
            content: 'Two typed',
            editor: EDITOR
          }),
        { timeout: 3000 }
      )

      await act(async () => finishSave({ success: true, savedContent: 'Typed' }))
      act(() => {
        mocks.updatedHandler?.({
          id: 'note-2',
          source: 'internal',
          changes: { content: 'Two typed' }
        })
      })
      await act(async () => finishTwo({ success: true, savedContent: 'Two typed' }))
      await act(async () => undefined)

      expect(mocks.notesGet).not.toHaveBeenCalled()
      expect(toast).not.toHaveBeenCalled()
      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    })

    it("reads nothing for the save's own echo, and reads but tells nothing for the echo of the save before", async () => {
      mocks.notesGet.mockResolvedValue({ id: 'note-1', content: 'Typed' })
      await saveStarted()

      event('Typed')
      await act(async () => finishSave({ success: true, savedContent: 'Typed' }))
      expect(mocks.notesGet).not.toHaveBeenCalled()

      // The echo of an older save is the text this one started from.
      mocks.notesGet.mockResolvedValue({ id: 'note-1', content: 'Typed more' })
      mocks.updateNote.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishSave = resolve
          })
      )
      act(() => mocks.onMarkdownChange?.('Typed more'))
      await waitFor(() => expect(mocks.updateNote).toHaveBeenCalledTimes(2), { timeout: 3000 })
      event('Typed')
      await act(async () => finishSave({ success: true, savedContent: 'Typed more' }))
      await waitFor(() => expect(mocks.notesGet).toHaveBeenCalled())

      expect(toast).not.toHaveBeenCalled()
      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    })
  })

  it("keeps a flush's echo that came before its reply out of the editor", async () => {
    let finishFlush: (result: unknown) => void = () => undefined
    mocks.updateNote.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFlush = resolve
        })
    )
    renderWithProviders(<NotePage noteId="note-1" />)
    expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

    act(() => mocks.onMarkdownChange?.('Flushed'))
    const flush = mocks.registerPendingSave.mock.calls.at(-1)?.[1] as () => Promise<void>
    let flushed: Promise<void> = Promise.resolve()
    act(() => {
      flushed = flush()
    })
    act(() => {
      mocks.updatedHandler?.({ id: 'note-1', source: 'internal', changes: { content: 'Flushed' } })
    })
    // A large note's reply carries no text: the flush's own is the baseline.
    await act(async () => {
      finishFlush({ success: true })
      await flushed
    })

    expect(mocks.notesGet).not.toHaveBeenCalled()
    expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
  })

  it('says so when a flush went over an outside edit', async () => {
    let finishFlush: (result: unknown) => void = () => undefined
    mocks.updateNote.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFlush = resolve
        })
    )
    mocks.notesGet.mockResolvedValue({ id: 'note-1', content: 'Flushed' })
    renderWithProviders(<NotePage noteId="note-1" />)
    expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

    act(() => mocks.onMarkdownChange?.('Flushed'))
    const flush = mocks.registerPendingSave.mock.calls.at(-1)?.[1] as () => Promise<void>
    let flushed: Promise<void> = Promise.resolve()
    act(() => {
      flushed = flush()
    })
    act(() => {
      mocks.updatedHandler?.({ id: 'note-1', source: 'external', changes: { content: 'Edited' } })
    })
    await act(async () => {
      finishFlush({
        success: true,
        savedContent: 'Flushed',
        keptReplacedHash: contentHash('Edited')
      })
      await flushed
    })

    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1))
  })

  it('keeps typing a refused flush left unsaved', async () => {
    mocks.updateNote.mockResolvedValueOnce({ success: false, note: null, error: 'changed' })
    renderWithProviders(<NotePage noteId="note-1" />)
    expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

    act(() => mocks.onMarkdownChange?.('Flushed'))
    const flush = mocks.registerPendingSave.mock.calls.at(-1)?.[1] as () => Promise<void>
    await act(async () => {
      await expect(flush()).rejects.toThrow('changed')
    })
    // The editor says the same text again: it is still not the file's.
    act(() => mocks.onMarkdownChange?.('Flushed'))
    await waitFor(() => expect(mocks.updateNote).toHaveBeenCalledTimes(2), { timeout: 3000 })
  })

  it('leaves the typing a refused flush did not write to the next flush', async () => {
    mocks.updateNote.mockResolvedValueOnce({ success: false, note: null, error: 'changed' })
    renderWithProviders(<NotePage noteId="note-1" />)
    expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

    act(() => mocks.onMarkdownChange?.('Flushed'))
    const flush = mocks.registerPendingSave.mock.calls.at(-1)?.[1] as () => Promise<void>
    await act(async () => {
      await expect(flush()).rejects.toThrow('changed')
    })
    await act(async () => flush())

    expect(mocks.updateNote).toHaveBeenCalledTimes(2)
    expect(mocks.updateNote).toHaveBeenLastCalledWith({
      id: 'note-1',
      content: 'Flushed',
      editor: EDITOR
    })
  })

  it('leaves typing not saved yet in the editor when an outside edit arrives, an emptied body too', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)
    expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

    act(() => mocks.onMarkdownChange?.('Typed, not saved'))
    act(() => {
      mocks.updatedHandler?.({ id: 'note-1', source: 'external', changes: { content: '' } })
    })

    // The typing is the user's newest text, and its save follows.
    expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    await waitFor(
      () =>
        expect(mocks.updateNote).toHaveBeenCalledWith({
          id: 'note-1',
          content: 'Typed, not saved',
          keepReplaced: true,
          editor: EDITOR
        }),
      { timeout: 3000 }
    )
  })

  describe('typing saved over an outside edit', () => {
    // A save over a body that changed: the core keeps the file it replaced.
    beforeEach(() => {
      mocks.updateNote.mockResolvedValue({
        success: true,
        keptReplacedHash: contentHash('Written by an agent')
      })
    })
    const outsideEdit = (content: string) =>
      act(() => {
        mocks.updatedHandler?.({ id: 'note-1', source: 'external', changes: { content } })
      })
    const saveLands = async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000)
      })
    }

    it('tells the user once, with a way into version history', async () => {
      vi.useFakeTimers()
      renderWithProviders(<NotePage noteId="note-1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      act(() => mocks.onMarkdownChange?.('Typed, not saved'))
      outsideEdit('Written by an agent')
      expect(toast).not.toHaveBeenCalled()
      await saveLands()

      expect(mocks.updateNote).toHaveBeenCalledWith({
        id: 'note-1',
        content: 'Typed, not saved',
        keepReplaced: true,
        editor: EDITOR
      })
      expect(toast).toHaveBeenCalledTimes(1)
      const [message, options] = vi.mocked(toast).mock.calls[0] as [
        string,
        { action: { label: string; onClick: () => void } }
      ]
      expect(message).toBe('page.toast.outsideEditReplaced')
      expect(options.action.label).toBe('page.toast.showVersions')
      // Long enough to reach for while the eyes are on the typing, as other action toasts.
      expect(options).toMatchObject({ duration: 10_000 })
      act(() => options.action.onClick())
      expect(screen.getByText('Version Test Note')).toBeInTheDocument()

      // The next save replaces nothing from outside.
      act(() => mocks.onMarkdownChange?.('Typed again'))
      await saveLands()
      expect(toast).toHaveBeenCalledTimes(1)
    })

    it('keeps the held outside edit past a failed save, for the save that lands', async () => {
      vi.useFakeTimers()
      mocks.updateNote.mockResolvedValueOnce({ success: false, error: 'disk full' })
      renderWithProviders(<NotePage noteId="note-1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      act(() => mocks.onMarkdownChange?.('Typed, not saved'))
      outsideEdit('Written by an agent')
      await saveLands()
      expect(toast).not.toHaveBeenCalled()

      act(() => mocks.onMarkdownChange?.('Typed, saved this time'))
      await saveLands()
      expect(toast).toHaveBeenCalledTimes(1)
    })

    it('tells of a held outside edit once, when the save sent leaving the note lands', async () => {
      vi.useFakeTimers()
      const view = renderWithProviders(<NotePage noteId="note-1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      act(() => mocks.onMarkdownChange?.('Typed, not saved'))
      outsideEdit('Written by an agent')

      view.rerender(<NotePage noteId="note-2" />)
      view.rerender(<NotePage noteId="note-1" />)
      act(() => mocks.onMarkdownChange?.('Typed on coming back'))
      await saveLands()

      expect(mocks.updateNote).toHaveBeenCalledWith({
        id: 'note-1',
        content: 'Typed, not saved',
        keepReplaced: true,
        editor: EDITOR
      })
      expect(mocks.updateNote).toHaveBeenLastCalledWith({
        id: 'note-1',
        content: 'Typed on coming back',
        editor: EDITOR
      })
      expect(toast).toHaveBeenCalledTimes(1)
    })

    // The refused save took the typing that held the outside edit off with it: the edit is in the
    // file, and the next save does not go over it.
    it('forgets a held outside edit when the save sent leaving the note is refused', async () => {
      vi.useFakeTimers()
      mocks.updateNote.mockResolvedValueOnce({ success: false, error: 'disk full' })
      const view = renderWithProviders(<NotePage noteId="note-1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      act(() => mocks.onMarkdownChange?.('Typed, not saved'))
      outsideEdit('Written by an agent')

      view.rerender(<NotePage noteId="note-2" />)
      view.rerender(<NotePage noteId="note-1" />)
      act(() => mocks.onMarkdownChange?.('Typed on coming back'))
      await saveLands()

      expect(mocks.updateNote).toHaveBeenLastCalledWith({
        id: 'note-1',
        content: 'Typed on coming back',
        editor: EDITOR
      })
      expect(toast).not.toHaveBeenCalled()
    })

    // The toast of an editor that moved on opens the replaced note in its tab with its versions.
    it('opens version history when its tab asks for it, once', async () => {
      mocks.tabViewState = { versionHistory: true }
      renderWithProviders(<NotePage noteId="note-1" />)

      expect(await screen.findByText('Version Test Note')).toBeInTheDocument()
      expect(mocks.tabViewState.versionHistory).toBe(false)
    })

    // Kept, the request would open history later: on a retry, or when the closed tab reopens.
    it.each([
      ['fails to load', { note: null, error: new Error('load failed') }],
      ['is gone', { note: null, error: null }]
    ])('drops the request of a note that %s', async (_, state) => {
      Object.assign(mocks.noteState, state)
      mocks.tabViewState = { versionHistory: true }
      renderWithProviders(<NotePage noteId="note-1" />)

      await waitFor(() => expect(mocks.tabViewState.versionHistory).toBe(false))
    })

    it('keeps the request while the note loads', () => {
      Object.assign(mocks.noteState, { note: null, isLoading: true })
      mocks.tabViewState = { versionHistory: true }
      renderWithProviders(<NotePage noteId="note-1" />)

      expect(mocks.tabViewState.versionHistory).toBe(true)
    })

    it('tells the user when a flush lands the typing', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

      act(() => mocks.onMarkdownChange?.('Typed, not saved'))
      outsideEdit('Written by an agent')
      const flush = mocks.registerPendingSave.mock.calls.at(-1)?.[1] as () => Promise<void>
      await act(async () => {
        await flush()
      })

      expect(toast).toHaveBeenCalledTimes(1)
    })

    it('tells the user when the core kept an outside edit under typing its file did not have', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

      act(() => mocks.outsideKeptHandler?.({ id: 'note-2' }))
      expect(toast).not.toHaveBeenCalled()
      act(() => mocks.outsideKeptHandler?.({ id: 'note-1' }))

      expect(toast).toHaveBeenCalledTimes(1)
      const [message, options] = vi.mocked(toast).mock.calls[0] as [
        string,
        { action: { label: string; onClick: () => void } }
      ]
      expect(message).toBe('page.toast.outsideEditReplaced')
      act(() => options.action.onClick())
      expect(screen.getByText('Version Test Note')).toBeInTheDocument()
    })

    it('tells the user when the save went over an outside edit the editor had no event for', async () => {
      vi.useFakeTimers()
      mocks.updateNote.mockResolvedValue({
        success: true,
        keptOutsideEdit: true,
        keptReplacedHash: contentHash('A file the editor never had')
      })
      renderWithProviders(<NotePage noteId="note-1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      act(() => mocks.onMarkdownChange?.('Typed, not saved'))
      await saveLands()

      expect(toast).toHaveBeenCalledTimes(1)
      expect(vi.mocked(toast).mock.calls[0]?.[0]).toBe('page.toast.outsideEditReplaced')
    })

    it('stays quiet when the outside text is what the typing saves, or no save follows', async () => {
      vi.useFakeTimers()
      renderWithProviders(<NotePage noteId="note-1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      act(() => mocks.onMarkdownChange?.('Same text'))
      outsideEdit('Same text')
      await saveLands()
      outsideEdit('Edited on disk')
      act(() => mocks.onMarkdownChange?.('Typed after it'))
      await saveLands()

      expect(mocks.updateNote).toHaveBeenCalledWith({
        id: 'note-1',
        content: 'Typed after it',
        editor: EDITOR
      })
      expect(toast).not.toHaveBeenCalled()
    })
  })

  it('keeps newer typing pending when an older save finishes, so an outside edit still waits', async () => {
    let finish: (result: unknown) => void = () => undefined
    mocks.updateNote.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    renderWithProviders(<NotePage noteId="note-1" />)
    expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

    act(() => mocks.onMarkdownChange?.('First typing'))
    await waitFor(() => expect(mocks.updateNote).toHaveBeenCalledTimes(1), { timeout: 3000 })
    act(() => mocks.onMarkdownChange?.('Newer typing'))
    await act(async () => finish({ success: true }))
    act(() => {
      mocks.updatedHandler?.({
        id: 'note-1',
        source: 'external',
        changes: { content: 'Edited outside' }
      })
    })

    expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    await waitFor(
      () =>
        expect(mocks.updateNote).toHaveBeenLastCalledWith({
          id: 'note-1',
          content: 'Newer typing',
          keepReplaced: true,
          editor: EDITOR
        }),
      { timeout: 3000 }
    )
  })

  it('tries a failed save again a second later', async () => {
    mocks.updateNote.mockRejectedValueOnce(new Error('disk busy, try again'))
    renderWithProviders(<NotePage noteId="note-1" />)
    expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

    act(() => mocks.onMarkdownChange?.('Typed once'))

    await waitFor(() => expect(mocks.updateNote).toHaveBeenCalledTimes(2), { timeout: 4000 })
    expect(mocks.updateNote).toHaveBeenLastCalledWith({
      id: 'note-1',
      content: 'Typed once',
      editor: EDITOR
    })
  })

  it('a registry flush saves the typing once and stops its timer', async () => {
    vi.useFakeTimers()
    renderWithProviders(<NotePage noteId="note-1" />)
    await screen.findByTestId('editor-content')

    act(() => mocks.onMarkdownChange?.('Flushed typing'))
    const flush = mocks.registerPendingSave.mock.calls[0]?.[1] as () => Promise<void>
    await act(async () => {
      await flush()
    })
    await act(async () => {
      vi.advanceTimersByTime(1500)
    })

    expect(mocks.updateNote).toHaveBeenCalledTimes(1)
    expect(mocks.updateNote).toHaveBeenCalledWith({
      id: 'note-1',
      content: 'Flushed typing',
      editor: EDITOR
    })
  })

  // The other direction: a local edit round-tripping through the save path must
  // not look like an external update. `handleMarkdownChange` stamps
  // `lastSavedContent`, so the echoed event is dropped — no revision bump, no
  // reload, nothing to clobber what the user is typing.
  it('does not bump the editor revision for a note update echoing a local save', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)
    await screen.findByTestId('editor-content')

    fireEvent.click(screen.getByRole('button', { name: 'Change markdown' }))
    // handleMarkdownChange debounces the save by a real 1000ms before it stamps
    // lastSavedContent, which is what makes the echo recognisable.
    await waitFor(() => expect(mocks.updateNote).toHaveBeenCalled(), { timeout: 3000 })
    await act(async () => {
      await Promise.resolve()
    })

    act(() => {
      mocks.updatedHandler?.({
        id: 'note-1',
        source: 'internal',
        changes: { content: '# Changed' }
      })
    })

    expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    expect(mocks.contentAreaMounts).toBe(1)
  })

  // The file a save leaves can differ from the typing (a final newline): its echo is the save's.
  const saveLands: Record<string, () => Promise<void>> = {
    'the debounced save': () => vi.advanceTimersByTimeAsync(1000).then(() => undefined),
    'a registry flush': () => {
      const flush = mocks.registerPendingSave.mock.calls.at(-1)?.[1] as () => Promise<void>
      return flush()
    }
  }
  it.each(Object.keys(saveLands))(
    'does not reload the editor for the echo of the file %s wrote',
    async (path) => {
      vi.useFakeTimers()
      mocks.updateNote.mockResolvedValue({
        success: true,
        note: { ...note, content: 'Read after the save' },
        savedContent: 'Typed body\n'
      })
      renderWithProviders(<NotePage noteId="note-1" />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      act(() => mocks.onMarkdownChange?.('Typed body'))
      await act(async () => {
        await saveLands[path]?.()
      })
      expect(mocks.updateNote).toHaveBeenCalledWith({
        id: 'note-1',
        content: 'Typed body',
        editor: EDITOR
      })
      act(() => {
        mocks.updatedHandler?.({
          id: 'note-1',
          source: 'internal',
          changes: { content: 'Typed body\n' }
        })
      })

      expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    }
  )

  // The CRDT write-back fires 500ms after any Y.Doc change — including local
  // typing, ahead of the 1000ms save — and it now carries `content`. Remounting
  // on it would destroy the editor mid-keystroke, and the IPC CRDT provider has
  // already applied those bytes anyway.
  it('does not remount the editor for CRDT write-back updates', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)
    expect(await screen.findByTestId('editor-content')).toHaveTextContent('Original body')

    act(() => {
      mocks.updatedHandler?.({
        id: 'note-1',
        source: 'sync',
        changes: { content: 'Write-back body' }
      })
    })

    expect(screen.getByTestId('editor-content')).toHaveTextContent('Original body')
    expect(screen.getByTestId('editor-external-revision')).toHaveTextContent('0')
    expect(mocks.contentAreaMounts).toBe(1)
  })

  // S14-1: a delete or rename sent before the page's listeners went live reached nobody.
  it('reads the note row again once its listeners are live, for a missed delete', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)
    await screen.findByRole('button', { name: 'Test Note' })
    mocks.getListItem.mockResolvedValueOnce(null)

    act(() => {
      mocks.createdListening?.()
      mocks.deletedListening?.()
      mocks.renamedListening?.()
      mocks.movedListening?.()
    })

    await waitFor(() => expect(mocks.setTabDeleted).toHaveBeenCalledWith('note-1', true))
    expect(mocks.getListItem).toHaveBeenCalledWith('note-1')
    expect(mocks.notesGet).not.toHaveBeenCalledWith('note-1')
  })

  // #3517: a note that arrives before its created listener is live sends `notes:created` to nobody,
  // and a row check made then would mark it deleted for good: the check waits for that listener.
  it('reads the note row again only once its created listener is live too', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)
    await screen.findByRole('button', { name: 'Test Note' })
    mocks.getListItem.mockResolvedValueOnce(null)

    act(() => {
      mocks.deletedListening?.()
      mocks.renamedListening?.()
      mocks.movedListening?.()
    })
    expect(mocks.getListItem).not.toHaveBeenCalled()

    act(() => {
      mocks.createdListening?.()
    })
    await waitFor(() => expect(mocks.setTabDeleted).toHaveBeenCalledWith('note-1', true))
  })

  // #3517: a note opened before it reached this device has no row yet, so the check above read it
  // as deleted. Its arrival (`notes:created`) takes that back.
  it('takes back a deleted mark when the note is created', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)
    await screen.findByRole('button', { name: 'Test Note' })
    mocks.getListItem.mockResolvedValueOnce(null)
    act(() => {
      mocks.createdListening?.()
      mocks.deletedListening?.()
      mocks.renamedListening?.()
      mocks.movedListening?.()
    })
    await waitFor(() => expect(mocks.setTabDeleted).toHaveBeenCalledWith('note-1', true))

    act(() => {
      mocks.createdHandler?.({ note: { id: 'other', title: 'Other' } })
    })
    expect(mocks.setTabDeleted).not.toHaveBeenCalledWith('note-1', false)
    act(() => {
      mocks.createdHandler?.({ note: { id: 'note-1', title: 'Arrived' } })
    })

    expect(mocks.setTabDeleted).toHaveBeenLastCalledWith('note-1', false)
    expect(mocks.updateTabTitleByEntityId).toHaveBeenLastCalledWith('note-1', 'Arrived')
  })

  it('reads the note row again once its listeners are live, for a missed rename', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)
    await screen.findByRole('button', { name: 'Test Note' })
    mocks.getListItem.mockResolvedValueOnce({ id: 'note-1', title: 'Remote title', path: 'x.md' })

    act(() => {
      mocks.createdListening?.()
      mocks.deletedListening?.()
      mocks.renamedListening?.()
      mocks.movedListening?.()
    })

    await waitFor(() =>
      expect(mocks.updateTabTitleByEntityId).toHaveBeenCalledWith('note-1', 'Remote title')
    )
    expect(mocks.setTabDeleted).not.toHaveBeenCalled()
  })

  it('drops a re-read that a rename overtook', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)
    await screen.findByRole('button', { name: 'Test Note' })
    let answer = (_item: { id: string; title: string; path: string }): void => undefined
    mocks.getListItem.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      })
    )
    act(() => {
      mocks.createdListening?.()
      mocks.deletedListening?.()
      mocks.renamedListening?.()
      mocks.movedListening?.()
    })
    await waitFor(() => expect(mocks.getListItem).toHaveBeenCalledWith('note-1'))

    act(() => {
      mocks.renamedHandler?.({ id: 'note-1', newTitle: 'Newer title' })
    })
    await act(async () => {
      answer({ id: 'note-1', title: 'Older title', path: 'x.md' })
      await Promise.resolve()
    })

    expect(mocks.updateTabTitleByEntityId).toHaveBeenLastCalledWith('note-1', 'Newer title')
    expect(mocks.updateTabTitleByEntityId).not.toHaveBeenCalledWith('note-1', 'Older title')
  })

  it('blocks mutations after the note is deleted', async () => {
    renderWithProviders(<NotePage noteId="note-1" />)

    await screen.findByRole('button', { name: 'Test Note' })

    act(() => {
      mocks.deletedHandler?.({ id: 'note-1' })
    })

    vi.clearAllMocks()
    mocks.updateNote.mockResolvedValue({ success: true })
    mocks.renameNote.mockResolvedValue({ success: true })

    fireEvent.click(screen.getByRole('button', { name: 'Test Note' }))
    expect(mocks.renameNote).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('page.toast.cannotRenameDeleted')

    fireEvent.click(screen.getByRole('button', { name: 'Change markdown' }))
    expect(mocks.updateNote).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('page.toast.cannotSaveDeleted')

    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create tag' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag' }))
    expect(mocks.updateNote).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('phaseI.toasts.cannotAddTagThisNoteWasDeleted')
    expect(toast.error).toHaveBeenCalledWith('phaseI.toasts.cannotRemoveTagThisNoteWasDeleted')

    fireEvent.click(screen.getByRole('button', { name: 'editor.toolbar.setLocalOnly' }))
    expect(mocks.setLocalOnly).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(
      'phaseI.toasts.cannotChangeLocalOnlyThisNoteWasDeleted'
    )

    fireEvent.click(screen.getByRole('button', { name: 'editor.toolbar.fullWidth' }))
    expect(mocks.notesUpdate).not.toHaveBeenCalled()

    act(() => {
      mocks.propertyOnBlocked?.('remove')
    })
    expect(toast.error).toHaveBeenCalledWith('Cannot delete property - this note was deleted')
  })

  describe('a locked note (#2606)', () => {
    it('disables the properties section', async () => {
      mocks.isNoteLocked = true
      renderWithProviders(<NotePage noteId="note-1" />)

      expect(await screen.findByTestId('info-section')).toHaveAttribute('data-disabled', 'true')
    })

    it('disables the local-only toggle on a locked note', async () => {
      mocks.isNoteLocked = true
      renderWithProviders(<NotePage noteId="note-1" />)

      expect(
        await screen.findByRole('button', { name: 'editor.toolbar.setLocalOnly' })
      ).toBeDisabled()
    })

    it('leaves the properties section enabled on an unlocked note', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)

      expect(await screen.findByTestId('info-section')).toHaveAttribute('data-disabled', 'false')
    })

    it('says the note is locked, not deleted, when a property edit is refused', async () => {
      mocks.isNoteLocked = true
      renderWithProviders(<NotePage noteId="note-1" />)
      await screen.findByTestId('info-section')

      act(() => {
        mocks.propertyOnBlocked?.('update')
      })

      expect(toast.error).toHaveBeenCalledWith('errors:vaultLock.noteReadOnly')
      expect(toast.error).not.toHaveBeenCalledWith('Cannot update property - this note was deleted')
      expect(mocks.propertyCanEdit?.()).toBe(false)
    })

    it('locks an unlocked note from the note menu', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)

      fireEvent.click(await screen.findByRole('button', { name: 'vaultLock.lockNote' }))

      await waitFor(() => expect(mocks.setVaultLock).toHaveBeenCalledWith('note', 'note-1', true))
      expect(mocks.propertyCanEdit?.()).toBe(true)
    })

    it("unlocks the note's own lock, and says why when it fails", async () => {
      mocks.isNoteLocked = true
      mocks.setVaultLock.mockRejectedValueOnce(new Error('disk is read-only'))
      renderWithProviders(<NotePage noteId="note-1" />)

      fireEvent.click(await screen.findByRole('button', { name: 'vaultLock.unlockNote' }))

      await waitFor(() => expect(mocks.setVaultLock).toHaveBeenCalledWith('note', 'note-1', false))
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('disk is read-only'))
    })

    it('shows the lock notice when the editor host refuses the note as locked', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      await screen.findByTestId('info-section')
      expect(screen.queryByTestId('note-locked-indicator')).not.toBeInTheDocument()

      act(() => mocks.onReadOnlyChange?.('locked'))
      expect(screen.getByTestId('note-locked-indicator')).toBeInTheDocument()

      act(() => mocks.onReadOnlyChange?.(null))
      expect(screen.queryByTestId('note-locked-indicator')).not.toBeInTheDocument()
    })

    it('takes edits again and drops the notice once a note opened locked is unlocked', async () => {
      // #given a note that was locked when it opened: the store and the host both say so
      mocks.isNoteLocked = true
      const page = renderWithProviders(<NotePage noteId="note-1" />)
      await screen.findByTestId('info-section')
      act(() => mocks.onReadOnlyChange?.('locked'))
      expect(screen.getByTestId('note-locked-indicator')).toBeInTheDocument()
      expect(screen.getByTestId('editor-content')).toHaveAttribute('data-editable', 'false')

      // #when it is unlocked: the store hears it, and the provider's reopen answers unlocked
      mocks.isNoteLocked = false
      page.rerender(<NotePage noteId="note-1" />)
      act(() => mocks.onReadOnlyChange?.(null))

      // #then
      expect(screen.queryByTestId('note-locked-indicator')).not.toBeInTheDocument()
      expect(screen.getByTestId('editor-content')).toHaveAttribute('data-editable', 'true')
    })

    // The editor host opened the note `database-read-only` (#4268): the editor shows the
    // notice and takes no typing, and the title and properties take no edit either.
    it('makes the title and properties read-only while the database is read-only', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      await screen.findByTestId('info-section')
      expect(screen.getByLabelText('Note title field')).toHaveAttribute('data-disabled', 'false')
      expect(mocks.propertyCanEdit?.()).toBe(true)

      act(() => mocks.onReadOnlyChange?.('database-read-only'))

      expect(screen.getByLabelText('Note title field')).toHaveAttribute('data-disabled', 'true')
      expect(screen.getByTestId('info-section')).toHaveAttribute('data-disabled', 'true')
      expect(mocks.propertyCanEdit?.()).toBe(false)
      act(() => mocks.propertyOnBlocked?.('update'))
      expect(toast.error).toHaveBeenCalledWith('editor.databaseReadOnly')
    })

    // #4271: a large file mounts no editor to report `database-read-only`, so the vault's own
    // answer holds its fields, its cover and the commands that edit them.
    it('keeps a large-file note read-only while the database is read-only', async () => {
      mocks.databaseReadOnly = true
      mocks.noteState.note = {
        ...note,
        content: '',
        contentOmitted: true,
        sizeClass: 'large-file',
        largeFile: { reason: 'file-bytes', fileBytes: 18_700_000, largestBlockBytes: null },
        frontmatter: { ...note.frontmatter, cover: 'wash:sage' }
      }
      renderWithProviders(<NotePage noteId="note-1" />)
      await screen.findByTestId('large-file-viewer')

      expect(screen.getByLabelText('Note title field')).toHaveAttribute('data-disabled', 'true')
      expect(screen.getByTestId('info-section')).toHaveAttribute('data-disabled', 'true')
      expect(mocks.propertyCanEdit?.()).toBe(false)
      expect(screen.getByTestId('note-cover')).toHaveAttribute('data-disabled', 'true')
      expect(screen.getByRole('button', { name: 'editor.toolbar.rename' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'names.addMenu' })).toBeDisabled()
    })

    // A picker opened while the database was still answering writable would fail on pick.
    it('closes an open cover picker when the database turns read-only', async () => {
      mocks.noteState.note = {
        ...note,
        frontmatter: { ...note.frontmatter, cover: 'wash:sage' }
      }
      const page = renderWithProviders(<NotePage noteId="note-1" />)
      fireEvent.click(await screen.findByRole('button', { name: 'Change cover' }))
      expect(await screen.findByRole('dialog')).toBeInTheDocument()

      mocks.databaseReadOnly = true
      page.rerender(<NotePage noteId="note-1" />)

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    })

    it("keeps one note's lock notice off the large file the tab shows next", async () => {
      const page = renderWithProviders(<NotePage noteId="note-1" />)
      await screen.findByTestId('info-section')
      act(() => mocks.onReadOnlyChange?.('locked'))
      expect(screen.getByTestId('note-locked-indicator')).toBeInTheDocument()

      // A large file mounts no editor, so nothing reports its read-only state.
      mocks.noteState.note = {
        ...note,
        id: 'note-2',
        content: '',
        contentOmitted: true,
        sizeClass: 'large-file',
        largeFile: { reason: 'file-bytes', fileBytes: 18_700_000, largestBlockBytes: null }
      }
      page.rerender(<NotePage noteId="note-2" />)
      await screen.findByTestId('large-file-viewer')

      expect(screen.queryByTestId('note-locked-indicator')).not.toBeInTheDocument()
    })

    it('offers no lock toggle for a note locked only by its folder', async () => {
      mocks.isNoteLocked = true
      mocks.hasOwnNoteLock = false
      renderWithProviders(<NotePage noteId="note-1" />)

      await screen.findByRole('button', { name: 'editor.toolbar.setLocalOnly' })
      expect(screen.queryByRole('button', { name: 'vaultLock.lockNote' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'vaultLock.unlockNote' })).not.toBeInTheDocument()
    })
  })

  describe('a note in an excluded folder (#3530)', () => {
    it('opens read-only and says why', async () => {
      mocks.isNoteExcluded = true
      renderWithProviders(<NotePage noteId="note-1" />)

      expect(await screen.findByTestId('info-section')).toHaveAttribute('data-disabled', 'true')
      expect(screen.getByTestId('note-locked-indicator')).toHaveTextContent(
        'vaultLock.excludedIndicator'
      )
      expect(screen.getByRole('button', { name: 'editor.toolbar.setLocalOnly' })).toBeDisabled()
      expect(screen.queryByRole('button', { name: 'vaultLock.lockNote' })).not.toBeInTheDocument()
    })

    it('says the note is excluded when a property edit is refused', async () => {
      mocks.isNoteExcluded = true
      renderWithProviders(<NotePage noteId="note-1" />)
      await screen.findByTestId('info-section')

      act(() => {
        mocks.propertyOnBlocked?.('update')
      })

      expect(toast.error).toHaveBeenCalledWith('errors:note.excluded')
    })

    it('a locked note keeps its own notice', async () => {
      mocks.isNoteLocked = true
      renderWithProviders(<NotePage noteId="note-1" />)

      expect(await screen.findByTestId('note-locked-indicator')).toHaveTextContent(
        'vaultLock.readOnlyIndicator'
      )
    })
  })

  describe('note-view menu file actions', () => {
    it('opens find in page from the menu', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      fireEvent.click(await screen.findByRole('button', { name: 'editor.toolbar.find' }))
      expect(mocks.findInPage.open).toHaveBeenCalled()
    })

    it('copies the vault-relative path to the clipboard', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined)
      Object.assign(navigator, { clipboard: { writeText } })

      renderWithProviders(<NotePage noteId="note-1" />)
      fireEvent.click(await screen.findByRole('button', { name: 'editor.toolbar.copyPath' }))

      await waitFor(() => expect(writeText).toHaveBeenCalledWith('notes/Test Note.md'))
      expect(toast.success).toHaveBeenCalledWith('page.toast.pathCopied')
    })

    it('reveals the note in the OS file manager', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      fireEvent.click(await screen.findByRole('button', { name: 'fileActions.revealInFinder' }))
      await waitFor(() => expect(mocks.revealInFinder).toHaveBeenCalledWith('note-1'))
    })

    it('opens the note in the default app', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      fireEvent.click(await screen.findByRole('button', { name: 'fileActions.openInDefaultApp' }))
      await waitFor(() => expect(mocks.openExternal).toHaveBeenCalledWith('note-1'))
    })

    it('dispatches a reveal-in-sidebar event', async () => {
      const listener = vi.fn()
      window.addEventListener('reveal-in-sidebar', listener)
      renderWithProviders(<NotePage noteId="note-1" />)

      fireEvent.click(await screen.findByRole('button', { name: 'editor.toolbar.revealInSidebar' }))

      expect(listener).toHaveBeenCalledTimes(1)
      const event = listener.mock.calls[0][0] as CustomEvent
      expect(event.detail).toEqual({ path: '/notes/note-1', entityId: 'note-1' })
      window.removeEventListener('reveal-in-sidebar', listener)
    })

    it('moves the note to a folder via the dialog', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)

      // Dialog is closed until the menu item is chosen
      expect(screen.queryByTestId('move-dialog')).not.toBeInTheDocument()

      fireEvent.click(await screen.findByRole('button', { name: 'editor.toolbar.moveToFolder' }))
      const dialog = await screen.findByTestId('move-dialog')
      // current folder is derived from the note path
      expect(dialog).toHaveTextContent('move:note-1:notes')

      fireEvent.click(screen.getByRole('button', { name: 'Confirm move' }))
      await waitFor(() =>
        expect(mocks.moveNote).toHaveBeenCalledWith({ id: 'note-1', newFolder: 'Work' })
      )
      expect(toast.success).toHaveBeenCalledWith('page.toast.moved')
    })

    it('deletes the note after confirmation and closes its tab', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)

      // Confirmation not shown until the delete item is chosen
      expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument()

      fireEvent.click(await screen.findByRole('button', { name: 'editor.toolbar.delete' }))
      expect(screen.getByTestId('delete-dialog')).toBeInTheDocument()
      // Nothing deleted just by opening the dialog
      expect(mocks.deleteNote).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'page.deleteConfirm.confirm' }))
      await waitFor(() => expect(mocks.deleteNote).toHaveBeenCalledWith('note-1'))
      expect(mocks.closeTab).toHaveBeenCalledWith('/notes/note-1')
    })

    it('does not delete when the delete op reports failure', async () => {
      mocks.deleteNote.mockResolvedValueOnce({ success: false, error: 'nope' })
      renderWithProviders(<NotePage noteId="note-1" />)

      fireEvent.click(await screen.findByRole('button', { name: 'editor.toolbar.delete' }))
      fireEvent.click(screen.getByRole('button', { name: 'page.deleteConfirm.confirm' }))

      await waitFor(() => expect(mocks.deleteNote).toHaveBeenCalledWith('note-1'))
      expect(mocks.closeTab).not.toHaveBeenCalled()
      expect(toast.error).toHaveBeenCalledWith('nope')
      // A failure leaves the question open, to try again.
      expect(screen.getByTestId('delete-dialog')).toBeInTheDocument()
    })

    it('gives way to the trash question about this note, and stays closed on Keep', async () => {
      mocks.deleteNote.mockImplementationOnce(async (id: string) =>
        (await askPermanentDelete(id, 'Original'))
          ? { success: true }
          : { success: false, error: 'kept' }
      )
      renderWithProviders(<NotePage noteId="note-1" />)

      fireEvent.click(await screen.findByRole('button', { name: 'editor.toolbar.delete' }))
      fireEvent.click(screen.getByRole('button', { name: 'page.deleteConfirm.confirm' }))
      await waitFor(() => expect(currentTrashQuestion()?.noteId).toBe('note-1'))
      await waitFor(() => expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument())

      act(() => answerTrashQuestion(currentTrashQuestion(), false))
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('kept'))
      expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument()
      expect(mocks.closeTab).not.toHaveBeenCalled()
    })

    it('keeps its delete dialog for a trash question about another note', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      fireEvent.click(await screen.findByRole('button', { name: 'editor.toolbar.delete' }))

      act(() => void askPermanentDelete('note-2', 'Other'))
      expect(screen.getByTestId('delete-dialog')).toBeInTheDocument()
      act(() => answerTrashQuestion(currentTrashQuestion(), false))
    })

    it('surfaces an error toast when copy path fails', async () => {
      const writeText = vi.fn().mockRejectedValue(new Error('clipboard blocked'))
      Object.assign(navigator, { clipboard: { writeText } })

      renderWithProviders(<NotePage noteId="note-1" />)
      fireEvent.click(await screen.findByRole('button', { name: 'editor.toolbar.copyPath' }))

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('clipboard blocked'))
    })

    it('surfaces an error toast when reveal in Finder fails', async () => {
      mocks.revealInFinder.mockRejectedValueOnce(new Error('reveal failed'))
      renderWithProviders(<NotePage noteId="note-1" />)

      fireEvent.click(await screen.findByRole('button', { name: 'fileActions.revealInFinder' }))
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('reveal failed'))
    })

    it('surfaces an error toast when open in default app fails', async () => {
      mocks.openExternal.mockRejectedValueOnce(new Error('open failed'))
      renderWithProviders(<NotePage noteId="note-1" />)

      fireEvent.click(await screen.findByRole('button', { name: 'fileActions.openInDefaultApp' }))
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('open failed'))
    })

    it('surfaces an error toast when the move op reports failure', async () => {
      mocks.moveNote.mockResolvedValueOnce({ success: false, error: 'move blocked' })
      renderWithProviders(<NotePage noteId="note-1" />)

      fireEvent.click(await screen.findByRole('button', { name: 'editor.toolbar.moveToFolder' }))
      fireEvent.click(screen.getByRole('button', { name: 'Confirm move' }))

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('move blocked'))
    })

    it('surfaces an error toast when delete throws', async () => {
      mocks.deleteNote.mockRejectedValueOnce(new Error('delete crashed'))
      renderWithProviders(<NotePage noteId="note-1" />)

      fireEvent.click(await screen.findByRole('button', { name: 'editor.toolbar.delete' }))
      fireEvent.click(screen.getByRole('button', { name: 'page.deleteConfirm.confirm' }))

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('delete crashed'))
      expect(mocks.closeTab).not.toHaveBeenCalled()
    })
  })

  // ==========================================================================
  // Large-file class: an explanation, never an empty editor
  // ==========================================================================

  describe('large-file class', () => {
    it('opens the read-only viewer instead of mounting an empty editor', async () => {
      // #given a note the main process classified as large-file: no body was
      // delivered, so mounting the editor would show a blank document
      mocks.noteState.note = {
        ...note,
        content: '',
        contentOmitted: true,
        sizeClass: 'large-file',
        largeFile: { reason: 'file-bytes', fileBytes: 18_700_000, largestBlockBytes: null }
      }

      // #when
      renderWithProviders(<NotePage noteId="note-1" />)

      // #then — the read-only viewer is what the user sees, quoting the file
      // size against the byte ceiling...
      const viewer = await screen.findByTestId('large-file-viewer')
      expect(viewer).toHaveTextContent('page.largeFile.reason.fileBytes')
      expect(viewer).toHaveTextContent('17.8 MB')
      // ...and the editor never mounted, so there is no empty document to mistake
      // for data loss
      expect(mocks.contentAreaMounts).toBe(0)
      expect(screen.queryByTestId('editor-content')).not.toBeInTheDocument()
    })

    it('names the block bound when that is what the file broke', async () => {
      // #given the log-dump shape: under the byte ceiling, one giant block
      mocks.noteState.note = {
        ...note,
        content: '',
        contentOmitted: true,
        sizeClass: 'large-file',
        largeFile: { reason: 'block-bytes', fileBytes: 900_000, largestBlockBytes: 890_000 }
      }

      // #when
      renderWithProviders(<NotePage noteId="note-1" />)

      // #then — the reason has to name the block bound, or "too large" reads as
      // a lie for a file well under the byte ceiling. The test i18n renders keys
      // rather than English, so the key and its interpolation are the assertion.
      const viewer = await screen.findByTestId('large-file-viewer')
      expect(viewer).toHaveTextContent('page.largeFile.reason.blockBytes')
      expect(viewer).not.toHaveTextContent('page.largeFile.reason.fileBytes')
      // the size quoted is the offending block, not the whole file
      expect(viewer).toHaveTextContent('869.1 KB')
      // and the badge rides along, so a read-only file never looks editable
      expect(viewer).toHaveTextContent('page.largeFile.badge')
    })

    it('sends Find to the file viewer instead of walking the mounted rows', async () => {
      // #given a large-file note
      mocks.noteState.note = {
        ...note,
        content: '',
        contentOmitted: true,
        sizeClass: 'large-file',
        largeFile: { reason: 'file-bytes', fileBytes: 18_700_000, largestBlockBytes: null }
      }
      renderWithProviders(<NotePage noteId="note-1" />)
      await screen.findByTestId('large-file-viewer')

      // #when the user asks to find
      fireEvent.click(await screen.findByRole('button', { name: 'editor.toolbar.find' }))

      // #then — the DOM-walking find bar never answers here. It would report a
      // count of the handful of rows on screen as if it were the file's.
      expect(mocks.findInPageEnabled).toBe(false)
      expect(mocks.findInPage.open).not.toHaveBeenCalled()
    })

    it('still mounts the editor for an ordinary note', async () => {
      // #given the default note, which carries no sizeClass at all — the shape
      // every existing vault produces
      renderWithProviders(<NotePage noteId="note-1" />)

      // #then
      expect(await screen.findByTestId('editor-content')).toBeInTheDocument()
      expect(screen.queryByTestId('large-file-viewer')).not.toBeInTheDocument()
      expect(mocks.contentAreaMounts).toBe(1)
      // ...and find still walks the editor, which is where the text is
      expect(mocks.findInPageEnabled).toBe(true)
    })

    it('leaves the keyboard to the other split group when the same note is open in both', async () => {
      // #given the same note in two groups, with focus in the other one: the focused tab's
      // entity is this note, but it is not this page's tab
      mocks.focusedTab = { tabId: '/notes/note-1-other', groupId: 'group-2' }

      // #when
      renderWithProviders(<NotePage noteId="note-1" />)
      await screen.findByTestId('editor-content')

      // #then this page does not answer find
      expect(mocks.findInPageEnabled).toBe(false)
    })
  })

  describe('apply template', () => {
    it('opens the full apply dialog for this note from the more menu', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)

      fireEvent.click(await screen.findByRole('button', { name: 'tree.actions.applyTemplate' }))
      expect(await screen.findByText('Apply template to note-1')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Close apply template' }))
      expect(screen.queryByText('Apply template to note-1')).not.toBeInTheDocument()
    })

    it('hides apply and insert for a large file but keeps save as template', async () => {
      mocks.noteState.note = {
        ...note,
        content: '',
        contentOmitted: true,
        sizeClass: 'large-file',
        largeFile: { reason: 'file-bytes', fileBytes: 18_700_000, largestBlockBytes: null }
      }
      renderWithProviders(<NotePage noteId="note-1" />)
      await screen.findByTestId('large-file-viewer')

      expect(screen.getByRole('button', { name: 'editor.toolbar.saveAsTemplate' })).toBeVisible()
      expect(
        screen.queryByRole('button', { name: 'tree.actions.applyTemplate' })
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'editor.slashMenu.insertTemplate.title' })
      ).not.toBeInTheDocument()
    })
  })

  describe('mind map', () => {
    const openMap = async (): Promise<HTMLElement> => {
      const toggle = await screen.findByTestId('note-mind-map-toggle')
      fireEvent.click(toggle)
      return await screen.findByTestId('note-mind-map')
    }

    it('offers the toggle alongside the reminder and bookmark actions', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)

      const toggle = await screen.findByTestId('note-mind-map-toggle')
      expect(toggle).toHaveAttribute('aria-pressed', 'false')
      expect(toggle).toHaveAccessibleName('editor.toolbar.showMindMap')
      expect(toggle).not.toBeDisabled()
      // The other two note actions are still where they were.
      expect(screen.getByRole('button', { name: 'Pick reminder' })).toBeInTheDocument()
      expect(screen.getByTitle('editor.toolbar.addBookmark')).toBeInTheDocument()
    })

    it('does not offer the map when the spatial-canvas feature is off', async () => {
      mocks.spatialCanvasEnabled = false
      renderWithProviders(<NotePage noteId="note-1" />)

      await screen.findByTestId('editor-content')
      expect(screen.queryByTestId('note-mind-map-toggle')).not.toBeInTheDocument()
      expect(screen.queryByTestId('note-mind-map')).not.toBeInTheDocument()
    })

    it('shows the map, then gives the note back, and never touches the overflow menu', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      const menuBefore = (await screen.findByTestId('note-more-menu')).outerHTML

      const map = await openMap()
      expect(map).toBeInTheDocument()
      expect(await screen.findByTestId('note-mind-map-toggle')).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      // Header, breadcrumb and the note's own menu are untouched in both modes:
      // the same button in the same place doing different work is how people
      // delete things by accident.
      expect(screen.getAllByText('Test Note').length).toBeGreaterThan(0)
      expect(screen.getByTestId('note-more-menu').outerHTML).toBe(menuBefore)

      fireEvent.click(screen.getByTestId('note-mind-map-toggle'))
      await waitFor(() => expect(screen.queryByTestId('note-mind-map')).not.toBeInTheDocument())
      expect(screen.getByTestId('note-mind-map-toggle')).toHaveAttribute('aria-pressed', 'false')
      expect(screen.getByTestId('note-more-menu').outerHTML).toBe(menuBefore)
    })

    it('keeps the very same editor instance across a round trip', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      await screen.findByTestId('editor-content')
      expect(mocks.editorInstances).toHaveLength(1)
      const before = mocks.editorInstances[0]

      await openMap()
      fireEvent.click(screen.getByTestId('note-mind-map-toggle'))
      await waitFor(() => expect(screen.queryByTestId('note-mind-map')).not.toBeInTheDocument())

      // The direct guarantee behind undo history, the cursor, the selection and
      // the CRDT binding: not "it re-rendered", but the identical object.
      expect(mocks.editorInstances).toHaveLength(1)
      expect(mocks.editorInstances[0]).toBe(before)
      expect(mocks.contentAreaMounts).toBe(1)
    })

    it('hides the body without collapsing it, and takes it out of the tab order', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      const bodyBefore = await screen.findByTestId('note-body')
      expect(bodyBefore).not.toHaveAttribute('inert')

      await openMap()

      const body = screen.getByTestId('note-body')
      // Same node — nothing was torn down and rebuilt.
      expect(body).toBe(bodyBefore)
      expect(body).toHaveAttribute('inert')
      expect(body).toHaveAttribute('aria-hidden', 'true')
      // `invisible` keeps the layout box; `hidden` would collapse the scroll
      // height and reset the offset the user came back to.
      expect(body.className).toContain('invisible')
      expect(body.className).not.toContain('hidden')
      expect(screen.getByTestId('editor-content')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('note-mind-map-toggle'))
      await waitFor(() => expect(screen.getByTestId('note-body')).not.toHaveAttribute('inert'))
      expect(screen.getByTestId('note-body')).toBe(bodyBefore)
    })

    it('writes the map into tab view state and reopens there', async () => {
      const first = renderWithProviders(<NotePage noteId="note-1" />)
      await openMap()
      expect(mocks.tabViewState).toMatchObject({ noteMindMap: true })
      first.unmount()

      // A restored tab lands straight in map view.
      renderWithProviders(<NotePage noteId="note-1" />)
      expect(await screen.findByTestId('note-mind-map')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('note-mind-map-toggle'))
      await waitFor(() => expect(mocks.tabViewState.noteMindMap).toBe(false))
    })

    it('projects every node into a real tree beside the drawing', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      await openMap()

      const tree = await screen.findByRole('tree')
      const items = within(tree).getAllByRole('treeitem')
      // Root, one heading, and the deeper heading under it — the paragraph is
      // not a node, and the skipped level minted no phantom between them.
      expect(items.map((item) => item.textContent)).toEqual([
        'Test NoteAlphaAlpha detail',
        'AlphaAlpha detail',
        'Alpha detail'
      ])
      expect(items.map((item) => item.getAttribute('aria-level'))).toEqual(['1', '2', '3'])
      expect(screen.getByTestId('mind-map-canvas')).toBeInTheDocument()
    })

    it('announces a ticked item and the content its heading only counts', async () => {
      mocks.editorBlocks = [
        {
          id: 'h-1',
          type: 'heading',
          props: { level: 1 },
          content: [{ type: 'text', text: 'Ship' }]
        },
        { id: 'tbl-1', type: 'table', content: { rows: [] } },
        {
          id: 'task-1',
          type: 'taskBlock',
          props: { taskId: 't1', title: 'Cut the build', checked: true }
        }
      ]
      renderWithProviders(<NotePage noteId="note-1" />)
      await openMap()

      const tree = await screen.findByRole('tree')
      const [, section, task] = within(tree).getAllByRole('treeitem')
      // The table is not a node; it is a translated, pluralised badge on the
      // heading above it — through the translation layer, not hard-coded here.
      expect(section).toHaveTextContent('mindMap.badge.table:{"count":1}')
      expect(section).not.toHaveAttribute('aria-checked')
      // "Struck through" for a reader who cannot see the drawing.
      expect(task).toHaveAttribute('aria-checked', 'true')
      expect(task).toHaveAttribute('data-mind-map-kind', 'task')
      expect(task).toHaveAttribute('data-mind-map-block', 'task-1')
    })

    it('labels the map region with the note and its node count', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      await openMap()

      const region = screen.getByRole('img')
      expect(region).toHaveAccessibleName('mindMap.regionLabel:{"title":"Test Note","count":3}')
    })

    it('keeps the map toolbar inside the map, and only while the map shows', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      await screen.findByTestId('editor-content')
      // Note mode: the map has no controls anywhere, because there is no map.
      expect(screen.queryByTestId('mind-map-toolbar')).not.toBeInTheDocument()

      const map = await openMap()
      const toolbar = await screen.findByRole('toolbar', { name: 'mindMap.toolbar.label' })
      // Inside the map area — never a second meaning for the note's own menu.
      expect(map).toContainElement(toolbar)
      expect(
        within(toolbar)
          .getAllByRole('button')
          .map((b) => b.getAttribute('aria-label'))
      ).toEqual([
        'mindMap.toolbar.fit',
        'mindMap.toolbar.copyImage',
        'mindMap.toolbar.copyVector',
        'mindMap.toolbar.saveCanvas'
      ])

      // Wired to the live surface, not to a rebuilt copy of the map.
      fireEvent.click(screen.getByTestId('mind-map-toolbar-fit'))
      expect(mocks.mindMapFit).toHaveBeenCalledTimes(1)
      fireEvent.click(screen.getByTestId('mind-map-toolbar-copy-image'))
      expect(mocks.mindMapCopyImage).toHaveBeenCalledTimes(1)
      fireEvent.click(screen.getByTestId('mind-map-toolbar-copy-vector'))
      expect(mocks.mindMapCopyVector).toHaveBeenCalledTimes(1)

      fireEvent.click(screen.getByTestId('note-mind-map-toggle'))
      await waitFor(() => expect(screen.queryByTestId('mind-map-toolbar')).not.toBeInTheDocument())
    })

    it('opens a note with no headings on the root alone, and keeps the toggle live', async () => {
      mocks.editorBlocks = [
        { id: 'b-1', type: 'paragraph', content: [{ type: 'text', text: 'Just prose.' }] }
      ]
      renderWithProviders(<NotePage noteId="note-1" />)
      await openMap()

      const tree = await screen.findByRole('tree')
      expect(within(tree).getAllByRole('treeitem')).toHaveLength(1)
      expect(screen.getByTestId('note-mind-map-empty-hint')).toHaveTextContent('mindMap.emptyHint')
      // A disabled control explains nothing; the hint does.
      expect(screen.getByTestId('note-mind-map-toggle')).not.toBeDisabled()
    })

    /** The tree item standing for a block, which is what a reader activates. */
    const treeItemFor = (blockId: string): HTMLElement => {
      const item = screen
        .getByRole('tree')
        .querySelector<HTMLElement>(`[data-mind-map-block="${blockId}"]`)
      if (!item) throw new Error(`no tree item for ${blockId}`)
      return item
    }

    /** The drawn box standing for a block: Excalidraw gives back its link. */
    const drawnBoxFor = (href: string): HTMLElement => screen.getByText(href)

    const blockElement = (blockId: string): Element => {
      const element = document.querySelector(`[data-id="${blockId}"]`)
      if (!element) throw new Error(`no block ${blockId}`)
      return element
    }

    const expectLandedOnAlpha = async (scrolls: MockInstance): Promise<void> => {
      // Both halves: the map has to go, or the body it hid cannot be seen, and
      // the block has to be scrolled to, or the user is merely back at the top.
      await waitFor(() => expect(screen.queryByTestId('note-mind-map')).not.toBeInTheDocument())
      expect(scrolls).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
    }

    it('lands on the heading a map node names, and gives the note back', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      await openMap()
      const scrolls = vi.spyOn(blockElement('b-h1'), 'scrollIntoView')

      fireEvent.click(treeItemFor('b-h1'))

      await expectLandedOnAlpha(scrolls)
    })

    it('activates a node from the keyboard exactly as a click does', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      await openMap()
      const scrolls = vi.spyOn(blockElement('b-h1'), 'scrollIntoView')

      fireEvent.keyDown(treeItemFor('b-h1'), { key: 'Enter' })

      await expectLandedOnAlpha(scrolls)
    })

    it('lands on the same heading from the drawing', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      await openMap()
      const scrolls = vi.spyOn(blockElement('b-h1'), 'scrollIntoView')

      // A block anchor, minted for this session: the drawing's only handle on
      // which node a click landed on is the deep link the box carries.
      fireEvent.click(drawnBoxFor('memry://note/note-1#^b-h1'))

      await expectLandedOnAlpha(scrolls)
    })

    it('returns to the top of the note from the root node', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)
      await openMap()
      const scrolls = vi.spyOn(screen.getByTestId('note-body'), 'scrollIntoView')

      // The root is the title, which is not a block — so its link has no anchor.
      fireEvent.click(drawnBoxFor('memry://note/note-1'))

      await waitFor(() => expect(screen.queryByTestId('note-mind-map')).not.toBeInTheDocument())
      expect(scrolls).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
    })

    it('moves the map camera from the outline panel rather than leaving the map', async () => {
      renderWithProviders(<NotePage noteId="note-1" />)

      await openMap()
      const scrolls = vi.spyOn(blockElement('b-h1'), 'scrollIntoView')

      fireEvent.click(screen.getByRole('button', { name: 'Jump Alpha' }))

      // The panel sits over the picture on purpose, and on a map too big to see
      // at once it is the only way to reach a far branch. So this click is a
      // camera move: the map stays, and the note underneath is not scrolled.
      expect(mocks.mindMapFocus).toHaveBeenCalledWith('memry://note/note-1#^b-h1')
      expect(screen.getByTestId('note-mind-map')).toBeInTheDocument()
      expect(scrolls).not.toHaveBeenCalled()
    })

    it('falls back to the note when the map is not showing that block', async () => {
      // A heading folded behind a "+N more", or dropped at the node cap.
      mocks.mindMapFocus.mockReturnValue(false)
      renderWithProviders(<NotePage noteId="note-1" />)

      await openMap()
      // One spy for both runs: the block is the same node throughout, because
      // the body was hidden rather than unmounted.
      const scrolls = vi.spyOn(blockElement('b-h1'), 'scrollIntoView')
      fireEvent.click(treeItemFor('b-h1'))
      await expectLandedOnAlpha(scrolls)
      const mapCalls = [...scrolls.mock.calls]
      scrolls.mockClear()

      fireEvent.click(screen.getByTestId('note-mind-map-toggle'))
      await screen.findByTestId('note-mind-map')
      fireEvent.click(screen.getByRole('button', { name: 'Jump Alpha' }))

      // The fallback IS the old behaviour, unchanged, so a heading click never
      // does nothing.
      await expectLandedOnAlpha(scrolls)
      expect(scrolls.mock.calls).toEqual(mapCalls)
    })

    /** Blocks holding a link inside a heading and a link inside a list item. */
    const linkedBlocks = [
      {
        id: 'b-h1',
        type: 'heading',
        props: { level: 1 },
        content: [
          { type: 'text', text: 'Reading' },
          { type: 'wikiLink', props: { target: 'Existing Note', alias: '' } }
        ]
      },
      {
        id: 'b-item',
        type: 'bulletListItem',
        content: [{ type: 'wikiLink', props: { target: 'Diagram.pdf', alias: '' } }]
      }
    ]

    const linkItems = (): HTMLElement[] =>
      Array.from(
        screen.getByRole('tree').querySelectorAll<HTMLElement>('[data-mind-map-kind="wikiLink"]')
      )

    it('draws a wiki link written in a heading and one written in a list item', async () => {
      mocks.editorBlocks = linkedBlocks
      renderWithProviders(<NotePage noteId="note-1" />)
      await openMap()

      // Both positions produce a node, and neither is left decorating the label
      // that happened to contain it.
      expect(linkItems().map((item) => item.textContent)).toEqual([
        'Existing Note mindMap.linkHint',
        'Diagram.pdf mindMap.linkHint'
      ])
      expect(screen.getByRole('tree').textContent).toContain('Reading')
    })

    it('opens the linked note from a wiki-link node, the way every other surface does', async () => {
      mocks.editorBlocks = linkedBlocks
      renderWithProviders(<NotePage noteId="note-1" />)
      await openMap()

      fireEvent.click(linkItems()[0])

      // Straight through the page's own wiki-link path — the same resolver, the
      // same tab call, and so the same open-in-new-tab preference the user set.
      // No map-specific tab rule exists to drift from it.
      await waitFor(() =>
        expect(mocks.openTab).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'note', entityId: 'existing-note' }),
          { reuseActiveTab: true }
        )
      )
      expect(mocks.resolveWikiLink).toHaveBeenCalledWith('Existing Note')
      // The map is a view of THIS note; opening another one is not a reason to
      // put it away.
      expect(screen.getByTestId('note-mind-map')).toBeInTheDocument()
    })

    it('opens a linked file from the keyboard exactly as from a click', async () => {
      mocks.editorBlocks = linkedBlocks
      renderWithProviders(<NotePage noteId="note-1" />)
      await openMap()

      fireEvent.keyDown(linkItems()[1], { key: 'Enter' })

      await waitFor(() =>
        expect(mocks.openTab).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'file', entityId: 'file-1' }),
          { reuseActiveTab: true }
        )
      )
    })

    it('opens the linked note from the drawing too', async () => {
      mocks.editorBlocks = linkedBlocks
      renderWithProviders(<NotePage noteId="note-1" />)
      await openMap()

      // A link box carries a handle of its OWN, never the one on the heading
      // that held it, or a click here would scroll to that heading instead.
      const nodeId = linkItems()[0].dataset.mindMapNode
      fireEvent.click(drawnBoxFor(`memry://note/note-1#^${nodeId}`))

      await waitFor(() =>
        expect(mocks.openTab).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'note', entityId: 'existing-note' }),
          { reuseActiveTab: true }
        )
      )
    })

    it('opens the task a task node stands for, not the block that mentions it', async () => {
      mocks.editorBlocks = [
        { id: 'b-task', type: 'taskBlock', props: { taskId: 'task-1', title: 'Linked task' } }
      ]
      renderWithProviders(
        <TaskDetailHost>
          <NotePage noteId="note-1" />
        </TaskDetailHost>
      )
      await openMap()

      fireEvent.click(treeItemFor('b-task'))

      // The linked-tasks panel's own handler: the map gives the note back and
      // the task opens in the drawer over it.
      expect(await screen.findByRole('complementary', { name: 'Task details' })).toHaveTextContent(
        'task-1'
      )
      expect(screen.queryByTestId('note-mind-map')).not.toBeInTheDocument()
    })

    describe('caps and folding', () => {
      /** More bullets under one heading than the map draws at once. */
      const overflowing = (count: number): unknown[] => [
        {
          id: 'b-h1',
          type: 'heading',
          props: { level: 1 },
          content: [{ type: 'text', text: 'Alpha' }]
        },
        ...Array.from({ length: count }, (_, index) => ({
          id: `b-item-${index + 1}`,
          type: 'bulletListItem',
          content: [{ type: 'text', text: `Item ${index + 1}` }]
        }))
      ]

      const treeItems = (): HTMLElement[] =>
        within(screen.getByRole('tree')).getAllByRole('treeitem')

      const marker = (): HTMLElement | null =>
        screen.getByRole('tree').querySelector<HTMLElement>('[data-mind-map-kind="more"]')

      it('opens a folded branch in place and never writes down that it did', async () => {
        mocks.editorBlocks = overflowing(15)
        renderWithProviders(<NotePage noteId="note-1" />)
        await openMap()

        // Root, the heading, the children that fit, and one marker for the rest
        // — translated and pluralised through the app's own layer.
        expect(treeItems()).toHaveLength(15)
        expect(marker()).toHaveTextContent('mindMap.more:{"count":3}')

        // Through the drawing, which is where a user actually clicks: the
        // bitmap hands back the box's deep link and nothing else.
        fireEvent.click(drawnBoxFor('memry://note/note-1#^mm-b-h1-more'))

        await waitFor(() => expect(marker()).toBeNull())
        expect(treeItems()).toHaveLength(17)
        // In place: the map is still open. A fold is undone where it is, and
        // the one node kind that is not a place in the note does not navigate.
        expect(screen.getByTestId('note-mind-map')).toBeInTheDocument()

        // Nothing about the expansion reached tab state. Node ids are minted
        // from block ids, so a stored one is stale the moment the note changes.
        expect(mocks.tabViewState).toMatchObject({ noteMindMap: true })
        expect(JSON.stringify(mocks.tabViewState)).not.toContain('mm-')
        expect(JSON.stringify(mocks.tabViewState)).not.toContain('more')
      })

      it('forgets an expansion when the map closes', async () => {
        mocks.editorBlocks = overflowing(15)
        renderWithProviders(<NotePage noteId="note-1" />)
        await openMap()
        fireEvent.click(drawnBoxFor('memry://note/note-1#^mm-b-h1-more'))
        await waitFor(() => expect(marker()).toBeNull())

        fireEvent.click(screen.getByTestId('note-mind-map-toggle'))
        await waitFor(() => expect(screen.queryByTestId('note-mind-map')).not.toBeInTheDocument())
        fireEvent.click(screen.getByTestId('note-mind-map-toggle'))
        await screen.findByTestId('note-mind-map')

        // Back to the folded shape: expansion lives exactly as long as the map.
        expect(marker()).toHaveTextContent('mindMap.more:{"count":3}')
        expect(treeItems()).toHaveLength(15)
      })

      it('says above the map when it is at its limit, and stays quiet otherwise', async () => {
        renderWithProviders(<NotePage noteId="note-1" />)
        await openMap()
        expect(screen.getByTestId('note-mind-map-cap-notice')).toBeEmptyDOMElement()

        fireEvent.click(screen.getByTestId('note-mind-map-toggle'))
        await waitFor(() => expect(screen.queryByTestId('note-mind-map')).not.toBeInTheDocument())

        // A note far past the whole-map budget: wide, and three levels deep.
        mocks.editorBlocks = Array.from({ length: 12 }, (_, top) => [
          {
            id: `h1-${top}`,
            type: 'heading',
            props: { level: 1 },
            content: [{ type: 'text', text: `Section ${top}` }]
          },
          ...Array.from({ length: 12 }, (_slot, mid) => [
            {
              id: `h2-${top}-${mid}`,
              type: 'heading',
              props: { level: 2 },
              content: [{ type: 'text', text: `Part ${top}.${mid}` }]
            },
            {
              id: `b-${top}-${mid}`,
              type: 'bulletListItem',
              content: [{ type: 'text', text: `Item ${top}.${mid}` }]
            }
          ]).flat()
        ]).flat()
        await openMap()

        const notice = await screen.findByTestId('note-mind-map-cap-notice')
        expect(notice).toHaveTextContent('mindMap.nodeCapNotice:{"count":200}')
        // Above the picture and outside it — an image role's contents are
        // presentational, so a notice inside it would reach nobody.
        expect(screen.getByRole('img')).not.toContainElement(notice)
      })
    })
  })
})
