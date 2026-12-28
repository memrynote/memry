import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { taskKeys } from '@/features/tasks/task-cache-patch'
import { useTasksOptional } from '@/contexts/tasks'
import { renderWithProviders as render } from '@tests/utils/render'
import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { commands } from '../../../../../generated/bindings'
import * as Y from 'yjs'
import { getDefaultReactSlashMenuItems } from '@blocknote/react'
import {
  parseCriticMarkup,
  readCriticMarkupMarksFromYDoc,
  serializeCriticMarkup,
  writeCriticMarkupMarksToYDoc,
  type CriticMarkupMark
} from '@memry/shared'
import { WIKI_LINK_EDIT_PLUGIN_KEY } from './wiki-link-edit-plugin'
import type * as SettingsServiceModule from '@/services/settings-service'
import type * as AttachmentPickerDialogModule from './attachment-picker-dialog'
import type * as BlockSideMenuModule from './block-side-menu'
import type { ReviewDocBinding } from './types'

type NoteEventHandler = (event: { id: string }) => void
const noteEvents = vi.hoisted(() => new Set<NoteEventHandler>())

const contentAreaMocks = vi.hoisted(() => ({
  editor: null as any,
  blockNoteOptions: null as any,
  blocks: new Map<string, any>(),
  suggestionControllers: [] as any[],
  sideMenuControllers: [] as any[],
  requestBlockMove: null as null | ((blockId: string) => void),
  pasteSelect: null as
    | null
    | ((option: 'url' | 'mention' | 'embed' | 'bookmark', url: string) => void),
  handleChange: vi.fn(),
  flushPendingMarkdown: vi.fn(async (_deliver?: (markdown: string) => void) => {}),
  readMarkdown: vi.fn(async () => ''),
  retryAI: vi.fn(),
  openSidebarItem: vi.fn(),
  analyzeTaskIntents: vi.fn(),
  editorSettings: {
    isLoading: true,
    settings: { convertChecklistsToTasks: true }
  },
  editorSettingsListeners: new Set<() => void>(),
  openPdfDisplayMenu: vi.fn(),
  tasksService: {
    listProjects: vi.fn(),
    listForItem: vi.fn(),
    getLinkedTasks: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    complete: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    bulkDelete: vi.fn()
  },
  getTaskSettings: vi.fn(),
  notesService: {
    uploadAttachment: vi.fn(),
    get: vi.fn(),
    appendBlocks: vi.fn()
  },
  templatesService: {
    list: vi.fn(),
    get: vi.fn()
  },
  insertTemplateBlocks: vi.fn(),
  fetchLinkPreview: vi.fn(),
  toastError: vi.fn(),
  toast: vi.fn(),
  defaultFileItemClick: vi.fn(),
  pickImageForCell: vi.fn(),
  openSuggestionMenu: vi.fn(),
  registerPlugin: vi.fn(),
  createLinkMentionContent: vi.fn(
    (url: string, domain: string, title?: string, favicon?: string) => ({
      type: 'linkMention',
      props: { url, domain, title, favicon }
    })
  ),
  useSyncState: { status: 'error' },
  editorChanges: [] as unknown[],
  getChanges: vi.fn(function (this: { editorChanges: unknown[] }) {
    return this.editorChanges
  }),
  yjsState: {
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- the compiler needs it: removing it fails typecheck because BlockNote's generic block types differ from what lint infers
    fragment: undefined as unknown,
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- the compiler needs it: removing it fails typecheck because BlockNote's generic block types differ from what lint infers
    doc: null as unknown,
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- the compiler needs it: removing it fails typecheck because BlockNote's generic block types differ from what lint infers
    provider: null as unknown,
    isReady: true,
    readOnly: null as string | null,
    isRemoteUpdateRef: { current: false }
  },
  aiContext: {
    ready: true,
    error: null as string | null,
    retry: null as null | (() => void)
  },
  wikiHover: {
    isVisible: false,
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- the compiler needs it: removing it fails typecheck because BlockNote's generic block types differ from what lint infers
    preview: null as unknown,
    position: null as null | { x: number; y: number },
    handleCardMouseEnter: vi.fn(),
    handleCardMouseLeave: vi.fn()
  }
}))

// The picker itself is covered by `attachment-picker-dialog.test.tsx`; here
// only the routing matters, so it stands in as a probe for which kind was asked
// for. Rendering the real one would reach `listVaultAttachments` over IPC.
vi.mock('./attachment-picker-dialog', async (importOriginal) => ({
  ...(await importOriginal<typeof AttachmentPickerDialogModule>()),
  AttachmentPickerDialog: ({ kind }: { kind: string }) => (
    <div data-testid="attachment-picker-dialog" data-kind={kind} />
  )
}))

// The block menu's "Move to" is reached through the side menu, which needs layout jsdom does
// not have: the controller keeps its real render and hands its move request to the tests, and
// the note picker stands in as one row naming the target.
vi.mock('./block-side-menu', async (importOriginal) => {
  const actual = await importOriginal<typeof BlockSideMenuModule>()
  return {
    ...actual,
    BlockSideMenuController: (props: Parameters<typeof actual.BlockSideMenuController>[0]) => {
      contentAreaMocks.requestBlockMove = props.onRequestMove ?? null
      return actual.BlockSideMenuController(props)
    }
  }
})

vi.mock('./move-block-dialog', () => ({
  MoveBlockDialog: ({ onSelect }: { onSelect: (targetNoteId: string) => void }) => (
    <button type="button" onClick={() => onSelect('note-2')}>
      move to note-2
    </button>
  )
}))

vi.mock('./toolbar-block-type-select', () => ({
  ToolbarBlockTypeSelect: () => <button type="button">block type</button>
}))

vi.mock('./slash-menu-controller', () => ({
  SlashMenuController: (props: Record<string, unknown>) => {
    contentAreaMocks.suggestionControllers.push({ ...props, triggerCharacter: '/' })
    return <div data-testid="suggestion-/" />
  }
}))

vi.mock('@blocknote/react', () => ({
  useCreateBlockNote: vi.fn((options) => {
    contentAreaMocks.blockNoteOptions = options
    return contentAreaMocks.editor
  }),
  FormattingToolbar: () => <div data-testid="formatting-toolbar" />,
  FormattingToolbarController: ({
    formattingToolbar
  }: {
    formattingToolbar: () => React.ReactNode
  }) => <div data-testid="formatting-toolbar-controller">{formattingToolbar()}</div>,
  BasicTextStyleButton: () => <button type="button">style</button>,
  ColorStyleButton: () => <button type="button">color</button>,
  CreateLinkButton: () => <button type="button">link</button>,
  LinkToolbarController: () => null,
  useBlockNoteEditor: vi.fn(() => contentAreaMocks.editor),
  useComponentsContext: vi.fn(() => ({
    FormattingToolbar: {
      Button: ({ onClick, label }: { onClick: () => void; label: string }) => (
        <button type="button" onClick={onClick}>
          {label}
        </button>
      )
    },
    // `TableBorderHandles` re-points `Generic.Menu.Dropdown` at `.bn-container`
    // so a table menu is not clipped by the table's own scroll wrapper.
    Generic: {
      Menu: {
        Root: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
        Trigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
        Dropdown: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
      }
    }
  })),
  useEditorState: vi.fn(() => ({ hasSelection: false, isMultiBlock: false })),
  // ContentArea pulls the canonical markdown serializer in for the block side
  // menu's "Move to", and that module reaches the custom block specs — so the
  // spec factory has to exist even though no block is rendered here.
  createReactBlockSpec: vi.fn((config: unknown) => ({ config, implementation: {} })),
  useExtensionState: vi.fn(() => undefined),
  SideMenu: () => <div data-testid="side-menu" />,
  SideMenuController: (props: Record<string, unknown>) => {
    contentAreaMocks.sideMenuControllers.push(props)
    return <div data-testid="side-menu-controller" />
  },
  RemoveBlockItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SuggestionMenuController: (props: Record<string, unknown>) => {
    contentAreaMocks.suggestionControllers.push(props)
    return <div data-testid={`suggestion-${props.triggerCharacter}`} />
  },
  GridSuggestionMenuController: (props: Record<string, unknown>) => {
    contentAreaMocks.suggestionControllers.push(props)
    return <div data-testid={`grid-suggestion-${props.triggerCharacter}`} />
  },
  getDefaultReactSlashMenuItems: vi.fn(() => [
    { key: 'paragraph', title: 'Paragraph', aliases: ['text'] },
    { key: 'heading', title: 'Heading', aliases: ['title'] },
    { key: 'image', title: 'Image', aliases: ['image', 'img', 'picture'], group: 'Media' },
    {
      key: 'file',
      title: 'File',
      subtext: 'Embedded file',
      aliases: ['file', 'upload'],
      group: 'Media',
      onItemClick: contentAreaMocks.defaultFileItemClick
    }
  ]),
  FilePanelController: () => <div data-testid="file-panel-controller" />,
  UploadTab: () => <div data-testid="upload-tab" />,
  // `TableBorderHandles` reaches for the table-handle extension so the nubs on
  // the cell borders can open BlockNote's own row/column/cell menus. It renders
  // nothing until a cell is hovered, which jsdom (no layout) never reports —
  // these only have to exist.
  useExtension: vi.fn(() => ({ freezeHandles: vi.fn(), unfreezeHandles: vi.fn() })),
  useEditorSelectionChange: vi.fn(),
  useEditorChange: vi.fn(),
  ComponentsContext: {
    Provider: ({ children }: { children: React.ReactNode }) => children
  },
  TableCellMenu: () => <div data-testid="table-cell-menu" />,
  TableHandleMenu: () => <div data-testid="table-handle-menu" />,
  // The keyboard menu's items, for the same reason: it only renders once the
  // caret is measured inside a cell, which needs layout jsdom does not have.
  AddButton: () => <div data-testid="table-add-button" />,
  DeleteButton: () => <div data-testid="table-delete-button" />
}))

vi.mock('sonner', () => ({
  toast: Object.assign(contentAreaMocks.toast, {
    error: contentAreaMocks.toastError,
    success: vi.fn()
  })
}))

vi.mock('@blocknote/shadcn', () => ({
  BlockNoteView: ({
    children,
    editable,
    onChange
  }: {
    children: React.ReactNode
    editable?: boolean
    onChange: (editor: unknown, context: { getChanges: () => unknown[] }) => void
  }) => (
    <div data-testid="blocknote-view" data-editable={String(editable)}>
      <button type="button" onClick={() => onChange(null, contentAreaMocks)}>
        change
      </button>
      {/* BlockNote's shape: the id is on the block, the type on its content. */}
      <div data-id="standalone">
        <div data-content-type="checkListItem">checklist target</div>
      </div>
      <div data-id="obsidian-check">
        <div data-content-type="checkListItem">obsidian checklist target</div>
      </div>
      <div data-id="blocked-check">
        <div data-content-type="checkListItem">blocked checklist target</div>
      </div>
      <div data-id="long-tag-check">
        <div data-content-type="checkListItem">long tag checklist target</div>
      </div>
      <div data-id="task-prev">
        <button type="button" data-task-title-trigger="">
          task title
        </button>
      </div>
      {children}
    </div>
  ),
  // Read at import by `@/lib/blocknote-shadcn-components`.
  ShadCNDefaultComponents: { DropdownMenu: {}, Select: {} }
}))

vi.mock('@blocknote/xl-ai', () => ({
  AIExtension: vi.fn(() => vi.fn(() => ({ key: 'ai' }))),
  AIMenuController: () => <div data-testid="ai-menu" />,
  AIToolbarButton: () => <button type="button">ask ai</button>,
  getAISlashMenuItems: vi.fn(() => [{ title: 'AI Write', aliases: ['ai'] }])
}))

vi.mock('@blocknote/xl-ai/locales', () => ({ en: {} }))

vi.mock('next-themes', () => ({
  useTheme: () => ({ resolvedTheme: 'dark' })
}))

let materialized: (event: { noteId: string }) => void
vi.mock('@/services/attachment-events', () => ({
  onAttachmentMaterialized: (callback: typeof materialized) => {
    materialized = callback
    return () => undefined
  }
}))
vi.mock('@/services/settings-service', async (importOriginal) => {
  const real = await importOriginal<typeof SettingsServiceModule>()
  return {
    ...real,
    settingsService: { ...real.settingsService, getTaskSettings: contentAreaMocks.getTaskSettings }
  }
})

vi.mock('@/services/notes-service', () => ({
  notesService: contentAreaMocks.notesService,
  onNoteMoved: (handler: NoteEventHandler) => {
    noteEvents.add(handler)
    return () => noteEvents.delete(handler)
  },
  onNoteRenamed: (handler: NoteEventHandler) => {
    noteEvents.add(handler)
    return () => noteEvents.delete(handler)
  }
}))

vi.mock('@/features/tag-fields/use-tag-schemas', () => ({
  tagSchemaQueryKey: ['tags', 'schema-snapshot'],
  useTagSchemas: () => ({ data: undefined, isLoading: false }),
  useEditTagSchema: () => vi.fn(),
  useObjectIdentityLookup: () => () => null
}))

vi.mock('@/services/templates-service', () => ({
  templatesService: contentAreaMocks.templatesService,
  onTemplateCreated: vi.fn(() => vi.fn()),
  onTemplateUpdated: vi.fn(() => vi.fn()),
  onTemplateDeleted: vi.fn(() => vi.fn())
}))

vi.mock('./insert-template', () => ({
  insertTemplateBlocks: contentAreaMocks.insertTemplateBlocks
}))

vi.mock('@/services/tasks-service', () => ({
  tasksService: contentAreaMocks.tasksService,
  // The task prefetch provider re-reads the note's project links whenever a
  // project changes, so the editor mounts a subscription here.
  onProjectChange: () => vi.fn(),
  // And it follows task parents, which set how deep a listed task shows.
  onTaskCreated: () => vi.fn(),
  onTaskUpdated: () => vi.fn(),
  onTaskMoved: () => vi.fn()
}))

vi.mock('@/sync/use-yjs-collaboration', () => ({
  useYjsCollaboration: vi.fn(() => contentAreaMocks.yjsState)
}))

vi.mock('@/contexts/sync-context', () => ({
  useSync: vi.fn(() => ({ state: contentAreaMocks.useSyncState })),
  // Tolerant by contract: null must read as "no sync information", which keeps
  // the body-sync pending hint out of every test that is not about it.
  useSyncOptional: vi.fn(() => null)
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuthOptional: vi.fn(() => null)
}))

vi.mock('@/hooks/use-wiki-link-hover', () => ({
  useWikiLinkHover: vi.fn(() => contentAreaMocks.wikiHover)
}))

vi.mock('@/contexts/ai-inline-context', () => ({
  useAIInlineContext: vi.fn(() => ({
    ...contentAreaMocks.aiContext,
    retry: contentAreaMocks.retryAI
  }))
}))

vi.mock('@/hooks/use-sidebar-navigation', () => ({
  useSidebarNavigation: vi.fn(() => ({ openSidebarItem: contentAreaMocks.openSidebarItem }))
}))

vi.mock('@/contexts/tasks', () => ({
  useTasksOptional: vi.fn(() => ({ projects: [] })),
  useTaskProjectsOptional: vi.fn(() => ({ projects: [] })),
  useTaskProjectDefinitionsOptional: vi.fn(() => [])
}))

vi.mock('@/lib/url-metadata', () => ({
  extractDomain: vi.fn((url: string) => new URL(url).hostname),
  fetchLinkPreview: contentAreaMocks.fetchLinkPreview
}))

vi.mock('@/lib/youtube-utils', () => ({
  extractYouTubeVideoId: vi.fn((url: string) => (url.includes('youtu') ? 'video-1' : null))
}))

vi.mock('./link-mention', () => ({
  createLinkMentionContent: contentAreaMocks.createLinkMentionContent
}))

vi.mock('./scan-task-intents', () => ({
  analyzeTaskIntents: contentAreaMocks.analyzeTaskIntents
}))

// Unread by default: a read setting that is on rescans the note once, and that
// extra analyzer call would take the intents a test queues for its own changes.
vi.mock('@/hooks/use-editor-settings', () => ({
  useEditorSettings: () =>
    useSyncExternalStore(
      (listener) => {
        contentAreaMocks.editorSettingsListeners.add(listener)
        return () => contentAreaMocks.editorSettingsListeners.delete(listener)
      },
      () => contentAreaMocks.editorSettings
    )
}))

vi.mock('./hooks', () => ({
  useBlockNoteSetup: vi.fn(() => ({ aiReady: true })),
  useEditorSync: vi.fn(() => ({
    handleChange: contentAreaMocks.handleChange,
    flushPendingMarkdown: contentAreaMocks.flushPendingMarkdown,
    readMarkdown: contentAreaMocks.readMarkdown
  })),
  useWikiLinkSuggestions: vi.fn(() => ({
    getWikiLinkItems: vi.fn(async () => [{ title: 'Wiki' }]),
    handleWikiLinkSelect: vi.fn()
  })),
  useWikiLinkBroken: vi.fn(),
  useTagSuggestions: vi.fn(() => ({
    handleTagSuggestionSelect: vi.fn()
  })),
  useEditorDragDrop: vi.fn(() => ({
    isDragging: false,
    dropTarget: null,
    handleDragOver: vi.fn(),
    handleDragLeave: vi.fn(),
    handleDrop: vi.fn()
  })),
  useEditorFileUpload: vi.fn(() => ({ pasteClipboardFiles: vi.fn() })),
  useTableCellImage: vi.fn(() => ({
    pickImageForCell: contentAreaMocks.pickImageForCell
  })),
  useBlockMarqueeSelection: vi.fn(() => ({
    marqueeRect: null,
    highlightRects: [],
    selectedBlockIds: new Set(),
    isActive: false,
    clearSelection: vi.fn()
  })),
  usePasteLinkMenu: vi.fn(({ onSelect }: { onSelect: typeof contentAreaMocks.pasteSelect }) => {
    contentAreaMocks.pasteSelect = onSelect
    return {
      state: {
        isOpen: true,
        position: { x: 4, y: 5 },
        options: ['url', 'mention', 'embed'],
        selectedIndex: 1
      },
      handleSelect: vi.fn()
    }
  }),
  usePdfDisplayMenu: vi.fn(() => ({
    state: null,
    open: contentAreaMocks.openPdfDisplayMenu,
    select: vi.fn()
  }))
}))

vi.mock('./wiki-link-menu', () => ({
  WikiLinkMenu: () => <div data-testid="wiki-menu" />
}))

vi.mock('./tag-suggestion-popover', () => ({
  TagSuggestionPopover: () => <div data-testid="tag-suggestions" />
}))

vi.mock('./wiki-link-preview-card', () => ({
  WikiLinkPreviewCard: ({
    onTagClick,
    onNoteClick
  }: {
    onTagClick: (tag: string) => void
    onNoteClick?: (noteId: string) => void
  }) => (
    <div data-testid="wiki-preview">
      <button type="button" onClick={() => onTagClick('alpha')}>
        tag alpha
      </button>
      <button type="button" onClick={() => onNoteClick?.('note-b')}>
        note beta
      </button>
    </div>
  )
}))

vi.mock('./block-drop-indicator', () => ({
  BlockDropIndicator: () => <div data-testid="block-drop-indicator" />,
  EmptyDocumentDropIndicator: () => <div data-testid="empty-drop-indicator" />
}))

vi.mock('./callout-block', () => ({
  getCalloutSlashMenuItem: vi.fn(() => ({ title: 'Callout', aliases: ['quote'] })),
  getCustomCalloutSlashMenuItems: vi.fn(() => [])
}))

vi.mock('./callout-types-store', () => ({
  useCalloutTypes: vi.fn(() => [])
}))

vi.mock('./task-block', () => ({
  getTaskSlashMenuItem: vi.fn(() => ({ title: 'Task', aliases: ['todo'] }))
}))

vi.mock('./block-marquee-overlay', () => ({
  BlockMarqueeOverlay: () => <div data-testid="marquee-overlay" />
}))

vi.mock('./paste-link-menu', () => ({
  PasteLinkMenu: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="paste-link-menu" /> : null
}))

vi.mock('./ai-menu', () => ({
  CustomAIMenu: () => null
}))

vi.mock('./editor-schema', () => ({ editorSchema: {} }))

import { ContentArea } from './ContentArea'
import type * as ScanTaskIntents from './scan-task-intents'
import { markTaskRemovalsHandled } from './task-removal'
import { useYjsCollaboration } from '@/sync/use-yjs-collaboration'
import { useAuthOptional } from '@/contexts/auth-context'
import { useEditorSync } from './hooks'
import { useCriticMarkupReview } from '../review/use-critic-markup-review'

function createBlock(id: string, overrides: Record<string, unknown> = {}) {
  const block = {
    id,
    type: 'paragraph',
    props: {},
    content: [{ type: 'text', text: id, styles: {} }],
    children: [],
    ...overrides
  }
  contentAreaMocks.blocks.set(id, block)
  return block
}

function textCell(text: string): any[] {
  return [{ type: 'text', text, styles: {} }]
}

// A table block's content is `{ type: 'tableContent', rows }`, not the inline
// array every other block carries.
function createTableBlock(id: string, rows: any[][]): any {
  return createBlock(id, {
    type: 'table',
    content: { type: 'tableContent', rows: rows.map((cells) => ({ cells })) }
  })
}

// `editor.document` is a getter over a fixed block list; swap in a document the
// test owns so the link-preview walk has something to find.
function setDocument(blocks: any[]): void {
  Object.defineProperty(contentAreaMocks.editor, 'document', {
    value: blocks,
    configurable: true
  })
}

const OBSIDIAN_LINE = 'Buy milk #Errand 📅 2026-01-01 ⏫ ✅ 2026-01-07 ❌ 2026-01-08'
const OBSIDIAN_SUB_LINE = 'Book flight 📅 2026-01-01 ⏫'
const BLOCKED_LINE = 'Buy milk 🆔 dcf64c 📅 2026-01-01'
const LONG_TAG = '#' + 'a'.repeat(75)
const LONG_TAG_LINE = `Buy milk ${LONG_TAG} 📅 2026-01-01`

function resetEditor(): void {
  contentAreaMocks.blocks = new Map()
  const standalone = createBlock('standalone', {
    type: 'checkListItem',
    content: [{ type: 'text', text: 'Standalone #urgent', styles: {} }]
  })
  createBlock('obsidian-check', {
    type: 'checkListItem',
    content: [{ type: 'text', text: OBSIDIAN_LINE, styles: {} }]
  })
  createBlock('obsidian-sub', {
    type: 'checkListItem',
    content: [{ type: 'text', text: OBSIDIAN_SUB_LINE, styles: {} }]
  })
  createBlock('blocked-check', {
    type: 'checkListItem',
    content: [{ type: 'text', text: BLOCKED_LINE, styles: {} }]
  })
  createBlock('long-tag-check', {
    type: 'checkListItem',
    content: [{ type: 'text', text: LONG_TAG_LINE, styles: {} }]
  })
  const subCheck = createBlock('sub-check', {
    type: 'checkListItem',
    content: [{ type: 'text', text: 'Sub task', styles: {} }]
  })
  const draft = createBlock('draft', {
    type: 'taskBlock',
    props: { taskId: '', title: 'Draft title', checked: false, parentTaskId: 'parent-task' }
  })
  const demoted = createBlock('demoted', {
    type: 'taskBlock',
    props: { taskId: 'task-demoted', title: 'Demoted', parentTaskId: '' }
  })
  const orphan = createBlock('orphan', {
    type: 'taskBlock',
    props: { taskId: 'task-orphan', title: 'Orphan', parentTaskId: 'old-parent' }
  })
  const taskPrev = createBlock('task-prev', { type: 'taskBlock' })
  const para = createBlock('para')
  const urlBlock = createBlock('url-block', {
    content: [{ type: 'text', text: 'https://youtu.be/video-1', styles: {} }]
  })

  contentAreaMocks.editor = {
    get document() {
      return [taskPrev, para, subCheck, standalone, draft, demoted, orphan, urlBlock]
    },
    getBlock: vi.fn((id: string) => contentAreaMocks.blocks.get(id)),
    updateBlock: vi.fn((block: any, update: Record<string, unknown>) => {
      if ('type' in update) block.type = update.type
      if ('content' in update) block.content = update.content
      if ('props' in update) block.props = { ...block.props, ...(update.props as object) }
    }),
    insertBlocks: vi.fn(),
    removeBlocks: vi.fn(),
    // The portal flows watch the change stream for deleted source blocks.
    onChange: vi.fn(() => () => {}),
    // Plain text runs only: every checkbox built above is one.
    // `checkbox-task-conversion.test.ts` covers the real serializer.
    blocksToMarkdownLossy: vi.fn(
      ([block]: any[]) => `- [ ] ${block.content.map((c: any) => c.text).join('')}`
    ),
    // `getDiagramSlashMenuItems` only offers its row when the editor's schema
    // actually carries the block, so the stub has to say whether it does. The
    // real schema does (`editor-schema.ts`), and the parity gate in
    // `editor-schema.test.ts` is what proves that; here it only has to be
    // present so the row is built. The empty `dictionary` is what makes the
    // package fall back to its bundled English strings — which ContentArea then
    // relabels with Memry's own, so nothing in this file reads them.
    schema: { blockSchema: { diagram: {} } },
    dictionary: {},
    getExtension: vi.fn(() => ({ openSuggestionMenu: contentAreaMocks.openSuggestionMenu })),
    getTextCursorPosition: vi.fn(() => ({ block: urlBlock })),
    prosemirrorView: {
      focus: vi.fn(),
      dom: { blur: vi.fn() },
      // `TableBorderHandles` reads the caret's cell off the selection to ring
      // it; jsdom has no table here, so this only has to resolve to nothing.
      isDestroyed: false,
      state: { selection: { from: 0 } },
      domAtPos: vi.fn(() => ({ node: document.body, offset: 0 }))
    },
    _tiptapEditor: {
      state: { selection: { empty: true, $from: { parentOffset: 0 } } },
      destroy: vi.fn(),
      registerPlugin: contentAreaMocks.registerPlugin,
      unregisterPlugin: vi.fn()
    }
  }
}

// The real analyzer refuses to re-offer a block that was added to
// `dismissedBlocksRef`, and that set is private to ContentArea. Standing in for
// it here is what makes a retry test a retry test: a draft the code dismissed
// on a failed attempt is one this never offers again.
function draftUnlessDismissed(_blocks: unknown, dismissed: Set<string>) {
  return {
    ...emptyIntents(new Set()),
    draftTaskBlock: dismissed.has('draft') ? null : { blockId: 'draft', title: 'Draft title' }
  }
}

function emptyIntents(currentTaskIds = new Set<string>()) {
  return {
    subtaskCandidate: null,
    standaloneCandidate: null,
    plainByContext: [] as string[],
    emptyCheckbox: null,
    draftTaskBlock: null,
    demotedTaskBlocks: [],
    unindentedTaskBlocks: [],
    currentTaskIds
  }
}

describe('ContentArea', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    // The editor scans the content it opened with once on mount, before any
    // `change`. That first call gets empty intents here, so the values a test
    // queues with `mockReturnValueOnce` still land on the changes it fires.
    contentAreaMocks.analyzeTaskIntents
      .mockReset()
      .mockReturnValue(emptyIntents())
      .mockReturnValueOnce(emptyIntents())
    contentAreaMocks.suggestionControllers = []
    contentAreaMocks.sideMenuControllers = []
    contentAreaMocks.pasteSelect = null
    contentAreaMocks.blockNoteOptions = null
    contentAreaMocks.useSyncState = { status: 'error' }
    contentAreaMocks.editorChanges = []
    contentAreaMocks.editorSettings = {
      isLoading: true,
      settings: { convertChecklistsToTasks: true }
    }
    contentAreaMocks.yjsState = {
      fragment: undefined,
      doc: null,
      provider: null,
      isReady: true,
      isRemoteUpdateRef: { current: false }
    }
    contentAreaMocks.aiContext = { ready: true, error: null, retry: null }
    contentAreaMocks.wikiHover = {
      isVisible: false,
      preview: null,
      position: null,
      handleCardMouseEnter: vi.fn(),
      handleCardMouseLeave: vi.fn()
    }
    contentAreaMocks.handleChange.mockResolvedValue(undefined)
    contentAreaMocks.fetchLinkPreview.mockResolvedValue({
      domain: 'youtu.be',
      title: 'Video',
      favicon: 'icon.png',
      siteName: 'YouTube'
    })
    contentAreaMocks.tasksService.listProjects.mockResolvedValue({
      projects: [{ id: 'project-1', name: 'Inbox', isDefault: true }]
    })
    contentAreaMocks.tasksService.listForItem.mockResolvedValue([])
    contentAreaMocks.getTaskSettings.mockResolvedValue({ defaultProjectId: null })
    contentAreaMocks.tasksService.get.mockResolvedValue({
      id: 'parent-task',
      projectId: 'project-1'
    })
    contentAreaMocks.tasksService.create.mockResolvedValue({
      success: true,
      task: { id: 'created-task', title: 'Created task', projectId: 'project-1' }
    })
    contentAreaMocks.tasksService.complete.mockResolvedValue({ success: true })
    contentAreaMocks.tasksService.update.mockResolvedValue({ success: true })
    contentAreaMocks.tasksService.delete.mockResolvedValue({ success: true })
    contentAreaMocks.tasksService.bulkDelete.mockResolvedValue({ success: true, count: 1 })
    contentAreaMocks.notesService.uploadAttachment.mockResolvedValue({
      success: true,
      path: 'attachments/file.png'
    })
    contentAreaMocks.notesService.get.mockResolvedValue({
      id: 'note-1',
      path: 'Notes/My note.md',
      title: 'My note'
    })
    contentAreaMocks.templatesService.list.mockResolvedValue({
      templates: [
        { id: 'meeting', name: 'Meeting Notes', description: 'Agenda and actions', isBuiltIn: true }
      ]
    })
    contentAreaMocks.templatesService.get.mockResolvedValue({
      id: 'meeting',
      name: 'Meeting Notes',
      content: '# {{title}}\n\nAgenda'
    })
    contentAreaMocks.insertTemplateBlocks.mockResolvedValue({ ok: true, insertedBlockIds: ['b1'] })
    resetEditor()
  })

  it('destroys the editor and releases the window handle when it unmounts', async () => {
    const editor = contentAreaMocks.editor
    const win = window as unknown as { ProseMirror?: unknown }
    // `useCreateBlockNote` parks the newest instance here; nothing ever clears it.
    win.ProseMirror = editor._tiptapEditor

    const { unmount } = render(<ContentArea noteId="note-1" />)
    expect(editor._tiptapEditor.destroy).not.toHaveBeenCalled()

    unmount()
    // Teardown is deferred by a microtask so StrictMode's remount can cancel it,
    // then waits for the markdown flush.
    await waitFor(() => expect(editor._tiptapEditor.destroy).toHaveBeenCalledTimes(1))
    expect(win.ProseMirror).toBeUndefined()
  })

  // The flush lands after the page has unmounted or moved to another note, so
  // the page's live review state is no longer this document's (#1900).
  it("merges a teardown flush with its own review marks, not the page's live review state", async () => {
    const onMarkdownChange = vi.fn()
    const onPlainMarkdownChange = vi.fn((markdown: string) => `live:${markdown}`)
    const marks = [
      { id: 'add-1', kind: 'addition' as const, visibleText: 'Typed', start: 0, end: 5 }
    ]
    contentAreaMocks.flushPendingMarkdown.mockImplementationOnce(async (deliver) => {
      deliver?.('Typed on close')
    })

    const { unmount } = render(
      <ContentArea
        noteId="note-1"
        onMarkdownChange={onMarkdownChange}
        review={{ plainMarkdown: '', marks, hoveredMarkId: null, onPlainMarkdownChange }}
      />
    )
    unmount()

    const expected = serializeCriticMarkup('Typed on close', marks)
    expect(expected).not.toBe('Typed on close')
    await waitFor(() => expect(onMarkdownChange).toHaveBeenCalledWith(expected))
    expect(onPlainMarkdownChange).not.toHaveBeenCalled()
  })

  it('leaves no DOM listener or animation frame behind after unmount', () => {
    const addEventListener = EventTarget.prototype.addEventListener
    const removeEventListener = EventTarget.prototype.removeEventListener
    const requestAnimationFrame = window.requestAnimationFrame
    const cancelAnimationFrame = window.cancelAnimationFrame

    const live = new Map<string, AbortSignal | undefined>()
    const key = (target: EventTarget, type: string, listener: unknown, options: unknown): string =>
      `${(target as { tagName?: string }).tagName ?? target.constructor.name}:${type}:${
        (listener as { name?: string })?.name ?? 'anon'
        // oxlint-disable-next-line typescript/no-base-to-string -- test key only: the non-object branch holds booleans, undefined or strings
      }:${typeof options === 'object' ? JSON.stringify(options) : String(options)}`

    // React 19 installs its delegated root listeners on the test container and
    // deliberately keeps them past unmount — they are the runtime's, not ours.
    const isReactRootListener = (listener: unknown): boolean =>
      typeof listener === 'function' && listener.name.startsWith('bound dispatch')

    EventTarget.prototype.addEventListener = function (
      this: EventTarget,
      type: string,
      listener: never,
      options?: boolean | AddEventListenerOptions
    ) {
      if (!isReactRootListener(listener)) {
        const signal = typeof options === 'object' ? options.signal : undefined
        live.set(key(this, type, listener, options), signal)
      }
      return addEventListener.call(this, type, listener, options)
    }
    EventTarget.prototype.removeEventListener = function (
      this: EventTarget,
      type: string,
      listener: never,
      options?: never
    ) {
      live.delete(key(this, type, listener, options))
      return removeEventListener.call(this, type, listener, options)
    }

    const liveFrames = new Set<number>()
    window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
      const handle = requestAnimationFrame(callback)
      liveFrames.add(handle)
      return handle
    }
    window.cancelAnimationFrame = (handle: number): void => {
      liveFrames.delete(handle)
      cancelAnimationFrame(handle)
    }

    try {
      const { unmount } = render(<ContentArea noteId="note-1" />)
      live.clear()
      liveFrames.clear()
      const { unmount: unmountTracked } = render(<ContentArea noteId="note-2" />)
      expect(live.size).toBeGreaterThan(0)

      unmountTracked()
      unmount()

      // The browser also removes listeners when their signal aborts.
      expect(
        [...live].filter(([, signal]) => !signal?.aborted).map(([listener]) => listener)
      ).toEqual([])
      expect([...liveFrames]).toEqual([])
    } finally {
      EventTarget.prototype.addEventListener = addEventListener
      EventTarget.prototype.removeEventListener = removeEventListener
      window.requestAnimationFrame = requestAnimationFrame
      window.cancelAnimationFrame = cancelAnimationFrame
    }
  })

  it('shows the collaboration loading skeleton while a synced note is not ready', () => {
    contentAreaMocks.useSyncState = { status: 'syncing' }
    contentAreaMocks.yjsState = {
      fragment: undefined,
      doc: null,
      provider: null,
      isReady: false,
      isRemoteUpdateRef: { current: false }
    }

    const { container } = render(<ContentArea noteId="note-1" className="custom-class" />)

    expect(container.querySelector('.animate-pulse')).toBeTruthy()
    expect(screen.queryByTestId('blocknote-view')).not.toBeInTheDocument()
  })

  // BlockNote 0.47 defaults `tables.headers` to false, which removes the table
  // handle menu's header-row toggle entirely — while the markdown the note is
  // saved as always writes a header separator. The editor has to offer the row
  // the file format is going to insist on.
  it('enables the table header row toggle', () => {
    render(<ContentArea noteId="note-1" />)

    expect(contentAreaMocks.blockNoteOptions.tables).toMatchObject({ headers: true })
  })

  // BBF-112: BlockNote's own link click opened the raw href next to the
  // address the `onLinkClick` listener opens, so a titled link opened twice.
  it('leaves a link click to onLinkClick when it is given', () => {
    const open = vi.spyOn(commands, 'shellOpenLink').mockResolvedValue(null)
    render(<ContentArea noteId="note-1" onLinkClick={vi.fn()} />)

    expect(contentAreaMocks.blockNoteOptions.links.onClick(new MouseEvent('click'))).toBe(true)
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
  })

  // Same default, same consequence: BlockNote hides the cell colour menu unless
  // both flags are on, which left a table the one place in a note where colour
  // could not be reached (#1639).
  it('enables the table cell colour menu', () => {
    render(<ContentArea noteId="note-1" />)

    expect(contentAreaMocks.blockNoteOptions.tables).toMatchObject({
      cellBackgroundColor: true,
      cellTextColor: true
    })
  })

  // The signed-out clobber: with no session the editor was never bound to a
  // Y.Doc, so keystrokes reached markdown alone and the sign-in that rebuilt the
  // doc from the server wrote it back over them. The local doc is the editor's
  // store; the session only decides whether anything is synced.
  it.each([
    ['never signed in', 'unknown'],
    ['signed out', 'error'],
    ['sync paused', 'paused']
  ])('binds the local Y.Doc with no sync session (%s)', (_case, status) => {
    contentAreaMocks.useSyncState = { status }
    const doc = new Y.Doc()
    const fragment = doc.getXmlFragment('blocks')
    contentAreaMocks.yjsState = {
      fragment,
      doc,
      provider: { doc, isSynced: false },
      isReady: true,
      isRemoteUpdateRef: { current: false }
    }

    render(<ContentArea noteId="note-1" />)

    expect(vi.mocked(useYjsCollaboration)).toHaveBeenCalledWith(
      expect.objectContaining({ noteId: 'note-1', enabled: true })
    )
    expect(contentAreaMocks.blockNoteOptions.collaboration.fragment).toBe(fragment)
  })

  it.each(['locked', 'large-file', 'purged', 'database-read-only'])(
    'takes no edits of a note the host opened read-only (%s)',
    (readOnly) => {
      const doc = new Y.Doc()
      contentAreaMocks.yjsState = {
        fragment: doc.getXmlFragment('blocks'),
        doc,
        provider: { doc, isSynced: true },
        isReady: true,
        readOnly,
        isRemoteUpdateRef: { current: false }
      }

      const onReadOnlyChange = vi.fn()
      render(<ContentArea noteId="note-1" onReadOnlyChange={onReadOnlyChange} />)

      expect(screen.getByTestId('blocknote-view')).toHaveAttribute('data-editable', 'false')
      // The page shows the lock notice by it.
      expect(onReadOnlyChange).toHaveBeenLastCalledWith(readOnly)
    }
  )

  // The page shows a lock's notice; this device-wide reason has none there, so the editor says
  // why it takes no typing (#4190).
  it('says this device cannot save when the host opened the note over a read-only database', () => {
    const doc = new Y.Doc()
    contentAreaMocks.yjsState = {
      fragment: doc.getXmlFragment('blocks'),
      doc,
      provider: { doc, isSynced: true },
      isReady: true,
      readOnly: 'database-read-only',
      isRemoteUpdateRef: { current: false }
    }

    render(<ContentArea noteId="note-1" />)

    expect(screen.getByTestId('note-database-read-only')).toHaveTextContent(
      "Read-only. This device can't save changes."
    )
    expect(screen.getByTestId('blocknote-view')).toHaveAttribute('data-editable', 'false')
  })

  // Typing into the empty body would start a second body beside the server's (#2536).
  it('says why a note waiting for its server body takes no typing', () => {
    const doc = new Y.Doc()
    contentAreaMocks.yjsState = {
      fragment: doc.getXmlFragment('blocks'),
      doc,
      provider: { doc, isSynced: true },
      isReady: true,
      readOnly: 'body-not-pulled',
      isRemoteUpdateRef: { current: false }
    }

    render(<ContentArea noteId="note-1" />)

    expect(screen.getByTestId('note-body-not-pulled')).toHaveTextContent(
      "Waiting for sync — read-only until this note's synced contents arrive"
    )
    expect(screen.getByTestId('blocknote-view')).toHaveAttribute('data-editable', 'false')
  })

  // No pull runs as this user until they sign in again (#5342).
  describe('waiting for its server body while signed out', () => {
    function waitForBody(): void {
      const doc = new Y.Doc()
      contentAreaMocks.yjsState = {
        fragment: doc.getXmlFragment('blocks'),
        doc,
        provider: { doc, isSynced: true },
        isReady: true,
        readOnly: 'body-not-pulled',
        isRemoteUpdateRef: { current: false }
      }
    }

    afterEach(() => {
      vi.mocked(useAuthOptional).mockReturnValue(null)
    })

    it('says to sign in once the session ended', () => {
      waitForBody()
      vi.mocked(useAuthOptional).mockReturnValue({ state: { status: 'unauthenticated' } } as never)

      render(<ContentArea noteId="note-1" />)

      expect(screen.getByTestId('note-body-not-pulled')).toHaveTextContent(
        'Signed out — read-only until you sign in and this note syncs'
      )
      expect(screen.getByTestId('blocknote-view')).toHaveAttribute('data-editable', 'false')
    })

    it('goes back to waiting for sync once the window is signed in again', () => {
      waitForBody()
      vi.mocked(useAuthOptional).mockReturnValue({ state: { status: 'authenticated' } } as never)

      render(<ContentArea noteId="note-1" />)

      expect(screen.getByTestId('note-body-not-pulled')).toHaveTextContent(
        "Waiting for sync — read-only until this note's synced contents arrive"
      )
      expect(screen.getByTestId('blocknote-view')).toHaveAttribute('data-editable', 'false')
    })
  })

  it('shows no read-only notice for a lock, which the page shows', () => {
    const doc = new Y.Doc()
    contentAreaMocks.yjsState = {
      fragment: doc.getXmlFragment('blocks'),
      doc,
      provider: { doc, isSynced: true },
      isReady: true,
      readOnly: 'locked',
      isRemoteUpdateRef: { current: false }
    }

    render(<ContentArea noteId="note-1" />)

    expect(screen.queryByTestId('note-database-read-only')).toBeNull()
  })

  it('waits for the local Y.Doc binding with no sync session instead of opening a markdown editor', () => {
    // `useCreateBlockNote` builds its collaboration extension exactly once, so a
    // fragment that arrives after the editor exists can never attach. Rendering
    // a non-collaborative editor here would be a decision, not a placeholder.
    contentAreaMocks.useSyncState = { status: 'unknown' }
    contentAreaMocks.yjsState = {
      fragment: undefined,
      doc: null,
      provider: null,
      isReady: false,
      isRemoteUpdateRef: { current: false }
    }

    const { container } = render(<ContentArea noteId="note-1" />)

    expect(container.querySelector('.animate-pulse')).toBeTruthy()
    expect(screen.queryByTestId('blocknote-view')).not.toBeInTheDocument()
  })

  // BlockNote sets a built-in media block's `src` once. A video fetched on demand
  // at first open errors before its bytes land; a changed `src` is what makes the
  // element run its load algorithm again and drop that error (#3537).
  it('re-points vault media at the revisioned URL when an attachment for the note lands', () => {
    render(<ContentArea noteId="note-media-arrival" />)
    const view = screen.getByTestId('blocknote-view')
    const base = 'memry-file://localhost/vault/attachments/note-media-arrival'
    const media = (['img', 'video', 'audio'] as const).map((tag) => {
      const element = document.createElement(tag)
      element.src = `${base}/clip-${tag}`
      view.append(element)
      return element
    })
    const remote = document.createElement('video')
    remote.src = 'https://example.com/clip.mp4'
    view.append(remote)

    act(() => materialized({ noteId: 'note-media-arrival' }))

    expect(media.map((element) => element.src)).toEqual([
      `${base}/clip-img?v=1`,
      `${base}/clip-video?v=1`,
      `${base}/clip-audio?v=1`
    ])
    expect(remote.src).toBe('https://example.com/clip.mp4')
  })

  // An empty journal day mounts with no note id; the first save creates the
  // entry and hands the id in mid-typing. Swapping in a Y.Doc-bound editor then
  // unmounted the one being typed in, dropping keystrokes and focus.
  it('keeps the editor it mounted without a note id when the id arrives', () => {
    contentAreaMocks.yjsState = {
      fragment: undefined,
      doc: null,
      provider: null,
      isReady: false,
      isRemoteUpdateRef: { current: false }
    }
    const { rerender } = render(<ContentArea />)
    const view = screen.getByTestId('blocknote-view')

    rerender(<ContentArea noteId="j2026-10-15" />)

    expect(screen.getByTestId('blocknote-view')).toBe(view)
    expect(vi.mocked(useYjsCollaboration)).toHaveBeenLastCalledWith(
      expect.objectContaining({ noteId: 'j2026-10-15', enabled: false })
    )
  })

  it('renders editor chrome, suggestions, wiki preview, and context-menu conversion', async () => {
    contentAreaMocks.aiContext = { ready: false, error: 'AI offline', retry: null }
    contentAreaMocks.wikiHover = {
      isVisible: true,
      preview: { id: 'note-b', title: 'Beta' },
      position: { x: 10, y: 20 },
      handleCardMouseEnter: vi.fn(),
      handleCardMouseLeave: vi.fn()
    }

    const onInternalLinkClick = vi.fn()
    render(
      <ContentArea
        noteId="note-1"
        stickyToolbar
        onInternalLinkClick={onInternalLinkClick}
        className="content-test"
      />
    )

    expect(screen.getByTestId('formatting-toolbar')).toBeInTheDocument()
    expect(screen.getByTestId('ai-menu')).toBeInTheDocument()
    expect(screen.getByTestId('paste-link-menu')).toBeInTheDocument()

    // An AI start failure stays silent until the user reaches for AI.
    expect(screen.queryByText('AI offline')).not.toBeInTheDocument()
    expect(contentAreaMocks.toastError).not.toHaveBeenCalled()

    fireEvent.keyDown(document, { key: 'j', metaKey: true })
    expect(contentAreaMocks.toastError).toHaveBeenCalledWith(
      'AI offline',
      expect.objectContaining({
        action: expect.objectContaining({ onClick: contentAreaMocks.retryAI })
      })
    )

    fireEvent.click(screen.getByText('tag alpha'))
    expect(contentAreaMocks.openSidebarItem).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'tag', entityId: 'alpha' })
    )
    fireEvent.click(screen.getByText('note beta'))
    expect(onInternalLinkClick).toHaveBeenCalledWith('note-b')

    const slashController = contentAreaMocks.suggestionControllers.find(
      (controller) => controller.triggerCharacter === '/'
    )
    await expect(slashController.getItems('task')).resolves.toEqual([
      expect.objectContaining({ title: 'Task' })
    ])

    fireEvent.contextMenu(screen.getByText('checklist target'))
    await waitFor(() => expect(contentAreaMocks.tasksService.create).toHaveBeenCalled())
    expect(contentAreaMocks.editor.updateBlock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'standalone' }),
      expect.objectContaining({ type: 'taskBlock' })
    )
  })

  it('persists review marks into Yjs metadata while collaboration is active', async () => {
    const doc = new Y.Doc()
    const fragment = doc.getXmlFragment('blocks')
    contentAreaMocks.useSyncState = { status: 'idle' }
    contentAreaMocks.yjsState = {
      fragment,
      doc,
      provider: { doc, isSynced: true },
      isReady: true,
      isRemoteUpdateRef: { current: false }
    }

    const text = new Y.XmlText()
    fragment.push([text])
    text.insert(0, 'Keep added')
    const bind = vi.fn<(binding: ReviewDocBinding | null) => void>()
    const replace = vi.fn()
    const added = {
      id: 'add-1',
      kind: 'addition',
      visibleText: 'added',
      start: 5,
      end: 10
    } as const
    render(
      <ContentArea
        noteId="note-1"
        review={{
          plainMarkdown: 'Keep added',
          marks: [added],
          hoveredMarkId: null,
          onReplaceMarksFromYjs: replace,
          onMarksDocBound: bind
        }}
      />
    )
    await waitFor(() => expect(bind).toHaveBeenCalled())
    expect(doc.getArray('criticMarkupMarks').toArray()).toEqual([])
    expect(replace).toHaveBeenCalledWith([])
    const binding = bind.mock.calls.at(-1)?.[0]
    act(() => binding!.writeMarks({ upsert: [added], remove: [] }))
    expect(doc.getArray('criticMarkupMarks').toArray()).toEqual([
      expect.objectContaining({
        ...added,
        anchorStart: expect.objectContaining({ assoc: 0 }),
        anchorEnd: expect.objectContaining({ assoc: -1 })
      })
    ])
    const peer = new Y.Doc()
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc))
    const item = Y.createRelativePositionFromTypeIndex(peer.getArray('criticMarkupMarks'), 0).item!
    const key = `${item.client}:${item.clock}`
    const { anchorStart, anchorEnd } = doc
      .getArray<Record<string, unknown>>('criticMarkupMarks')
      .get(0)
    peer.getMap('criticMarkupUndoAnchors').set(key, { anchorStart, anchorEnd })
    act(() => Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc))))
    expect(replace).toHaveBeenLastCalledWith([{ ...added, anchorStart, anchorEnd }])
  })

  // #3967: the observer set a "skip the next write" flag on every array event,
  // the echo of this editor's own write included. The echo changed no marks, so
  // nothing cleared the flag, and the next local change (deleting a comment)
  // never reached the doc. The deleted comment stayed in the CRDT and came back
  // on the next apply from the doc, here and on every other device.
  it('writes a deleted comment out of the Y.Doc, so the doc cannot bring it back', async () => {
    const doc = new Y.Doc()
    contentAreaMocks.useSyncState = { status: 'idle' }
    contentAreaMocks.yjsState = {
      fragment: doc.getXmlFragment('blocks'),
      doc,
      provider: { doc, isSynced: true },
      isReady: true,
      isRemoteUpdateRef: { current: false }
    }
    const comment: CriticMarkupMark = {
      id: 'c-1',
      kind: 'comment',
      visibleText: 'x',
      start: 5,
      end: 6,
      body: 'b'
    }
    const remoteComment: CriticMarkupMark = { ...comment, id: 'c-2', start: 7, end: 8 }
    const marksArray = doc.getArray<CriticMarkupMark>('criticMarkupMarks')
    // The review owner re-renders only when the doc's marks differ from its
    // own (`useCriticMarkupReview.replaceMarksFromYjs`), so the echo of this
    // editor's write renders nothing.
    const replaceMarksFromYjs = vi.fn()
    let binding: ReviewDocBinding | null = null
    render(
      <ContentArea
        noteId="note-1"
        review={{
          plainMarkdown: '',
          marks: [],
          hoveredMarkId: null,
          onReplaceMarksFromYjs: replaceMarksFromYjs,
          onMarksDocBound: (bound) => {
            binding = bound
          }
        }}
      />
    )
    await waitFor(() => expect(binding).not.toBeNull())
    // The body a comment is placed on is the editor's, read now, not the debounced copy.
    expect(binding!.readBody).toBe(contentAreaMocks.readMarkdown)
    const { writeMarks } = binding!

    act(() => writeMarks({ upsert: [comment], remove: [] }))
    expect(marksArray.toArray().map((mark) => mark.id)).toEqual(['c-1'])
    act(() => writeMarks({ upsert: [], remove: ['c-1'] }))
    expect(marksArray.toArray()).toEqual([])
    expect(replaceMarksFromYjs).toHaveBeenCalledTimes(1)

    // Another device adds a comment: the doc hands the review its marks, and
    // the deleted one is not among them.
    act(() => doc.transact(() => marksArray.push([remoteComment]), 'remote'))
    expect(replaceMarksFromYjs).toHaveBeenLastCalledWith([remoteComment])
  })

  // The review's marks reach the doc only through its writer, one action at a
  // time. A render whose marks lag the doc (another device's comment arrived
  // after the render committed) must not write that copy back: a rewrite of
  // the array deleted the other device's comment, and the delete synced.
  it("keeps another device's new comment when this window renders marks that lack it", async () => {
    const doc = new Y.Doc()
    contentAreaMocks.useSyncState = { status: 'idle' }
    contentAreaMocks.yjsState = {
      fragment: doc.getXmlFragment('blocks'),
      doc,
      provider: { doc, isSynced: true },
      isReady: true,
      readOnly: null,
      isRemoteUpdateRef: { current: false }
    }
    const ours: CriticMarkupMark = {
      id: 'c-here',
      kind: 'comment',
      visibleText: 'x',
      start: 5,
      end: 6,
      body: 'b'
    }
    const theirs: CriticMarkupMark = { ...ours, id: 'c-there', start: 7, end: 8 }
    const marksArray = doc.getArray<CriticMarkupMark>('criticMarkupMarks')
    writeCriticMarkupMarksToYDoc(doc, [ours])
    // The owner has not taken the doc's marks yet when this window renders.
    const renderMarks = (marks: CriticMarkupMark[]) => (
      <ContentArea
        noteId="note-1"
        review={{
          plainMarkdown: '',
          marks,
          hoveredMarkId: null,
          onReplaceMarksFromYjs: vi.fn()
        }}
      />
    )
    const { rerender } = render(renderMarks([ours]))
    await waitFor(() => expect(marksArray.toArray().map((mark) => mark.id)).toEqual(['c-here']))

    act(() => doc.transact(() => marksArray.push([theirs]), 'remote'))
    // Typing here moves this window's mark: a new marks array without theirs.
    rerender(renderMarks([{ ...ours, start: 6, end: 7 }]))
    await act(async () => {})

    expect(marksArray.toArray().map((mark) => mark.id)).toEqual(['c-here', 'c-there'])
  })

  // #4425: the window owns an open note's marks, and the host no longer rewrites
  // them from each save. The window writes the doc's marks only when the user
  // adds, edits, resolves, deletes or undoes one: a rewrite of the whole array
  // on typing made it a concurrent writer of every mark, so a comment another
  // device resolved came back, and two typing devices doubled every comment.
  function bindReviewWindow(doc: Y.Doc, markdown: string) {
    contentAreaMocks.useSyncState = { status: 'idle' }
    // The editor's text now, which a comment is placed on (`readMarkdown`).
    const parsed = parseCriticMarkup(markdown)
    writeCriticMarkupMarksToYDoc(doc, parsed.marks)
    let editorText = parsed.plainText
    contentAreaMocks.readMarkdown.mockImplementation(async () => editorText)
    contentAreaMocks.yjsState = {
      fragment: doc.getXmlFragment('blocks'),
      doc,
      provider: { doc, isSynced: true },
      isReady: true,
      isRemoteUpdateRef: { current: false }
    }
    const shown: {
      review?: ReturnType<typeof useCriticMarkupReview>
      showText?: (markdown: string) => void
    } = {}
    const onMarkdownChange = vi.fn()
    // The note's file text the window saves as the editor's markdown changes.
    const windowSaves = vi.fn()
    function Window() {
      const [text, setText] = useState(markdown)
      const review = useCriticMarkupReview({ markdown: text, onMarkdownChange })
      useLayoutEffect(() => {
        shown.review = review
        shown.showText = setText
      }, [review])
      return (
        <ContentArea
          noteId="note-1"
          onMarkdownChange={windowSaves}
          review={{
            plainMarkdown: review.plainMarkdown,
            marks: review.marks,
            hoveredMarkId: null,
            onPlainMarkdownChange: review.handlePlainMarkdownChange,
            onLivePlainMarkdownChange: review.followLivePlainMarkdown,
            onReplaceMarksFromYjs: review.replaceMarksFromYjs,
            onMarksDocBound: review.setMarksDocBound
          }}
        />
      )
    }
    render(<Window />)
    // What the editor's sync hears on each change of the live editor's text.
    const liveText = (text: string, local: boolean) => {
      editorText = text
      act(() => vi.mocked(useEditorSync).mock.lastCall![0].onLiveMarkdownChange!(text, local))
    }
    const windowMarks = () => shown.review!.marks.map(({ id, start, end }) => [id, start, end])
    const editorSaves = (text: string) =>
      act(() => vi.mocked(useEditorSync).mock.lastCall![0].onMarkdownChange!(text))
    return {
      shown,
      liveText,
      setEditorText: (text: string) => {
        editorText = text
      },
      windowMarks,
      editorSaves,
      windowSaves
    }
  }

  const docMarks = (doc: Y.Doc) =>
    doc
      .getArray<CriticMarkupMark>('criticMarkupMarks')
      .toArray()
      .map(({ id, start, end }) => [id, start, end])

  it('moves the window marks with the text typed before them, and leaves the doc marks', async () => {
    const doc = new Y.Doc()
    const plain = 'beta and beta.'
    const comment: CriticMarkupMark = {
      id: 'c-1',
      kind: 'comment',
      visibleText: 'beta',
      start: 9,
      end: 13,
      body: 'the second beta'
    }
    const { liveText, windowMarks } = bindReviewWindow(doc, serializeCriticMarkup(plain, [comment]))
    await waitFor(() => expect(docMarks(doc)).toEqual([['c-1', 9, 13]]))
    const writes: unknown[] = []
    doc.on('update', (update: Uint8Array) => writes.push(update))

    liveText(`Intro. ${plain}`, true)
    expect(windowMarks()).toEqual([['c-1', 16, 20]])

    // A remote change brings its own marks through the doc: these do not move.
    liveText(`Hi. Intro. ${plain}`, false)
    liveText(`Hi. Intro. ${plain}!`, true)
    expect(windowMarks()).toEqual([['c-1', 16, 20]])
    expect(docMarks(doc)).toEqual([['c-1', 9, 13]])
    expect(writes).toEqual([])
  })

  it('saves the comment where the window moved it after typing', async () => {
    const doc = new Y.Doc()
    const plain = 'beta and beta.'
    const comment: CriticMarkupMark = {
      id: 'c-1',
      kind: 'comment',
      visibleText: 'beta',
      start: 9,
      end: 13,
      body: 'the second beta'
    }
    const { liveText, editorSaves, windowSaves } = bindReviewWindow(
      doc,
      serializeCriticMarkup(plain, [comment])
    )
    await waitFor(() => expect(docMarks(doc)).toEqual([['c-1', 9, 13]]))

    liveText(`Intro. ${plain}`, true)
    editorSaves(`Intro. ${plain}`)

    expect(windowSaves).toHaveBeenLastCalledWith(
      serializeCriticMarkup(`Intro. ${plain}`, [{ ...comment, start: 16, end: 20 }])
    )
  })

  it("keeps the window's offsets of a comment when another device edits its body", async () => {
    const doc = new Y.Doc()
    const plain = 'beta and beta.'
    const comment: CriticMarkupMark = {
      id: 'c-1',
      kind: 'comment',
      visibleText: 'beta',
      start: 9,
      end: 13,
      body: 'the second beta'
    }
    const { shown, liveText, windowMarks } = bindReviewWindow(
      doc,
      serializeCriticMarkup(plain, [comment])
    )
    await waitFor(() => expect(docMarks(doc)).toEqual([['c-1', 9, 13]]))
    liveText(`Intro. ${plain}`, true)
    expect(windowMarks()).toEqual([['c-1', 16, 20]])

    // The other device's write carries the doc's offsets, which the window never moved.
    act(() =>
      doc.transact(
        () => writeCriticMarkupMarksToYDoc(doc, [{ ...comment, body: 'edited there' }]),
        'remote'
      )
    )

    await waitFor(() => expect(shown.review!.marks[0]?.body).toBe('edited there'))
    expect(windowMarks()).toEqual([['c-1', 16, 20]])
  })

  it("takes the device's offsets when the window's no longer cover the quote", async () => {
    const doc = new Y.Doc()
    const plain = 'beta and beta.'
    const comment: CriticMarkupMark = {
      id: 'c-1',
      kind: 'comment',
      visibleText: 'beta',
      start: 9,
      end: 13,
      body: 'the second beta'
    }
    const { shown, liveText, windowMarks } = bindReviewWindow(
      doc,
      serializeCriticMarkup(plain, [comment])
    )
    await waitFor(() => expect(docMarks(doc)).toEqual([['c-1', 9, 13]]))

    // The other device typed before the comment, then edited it: its write carries its offsets.
    liveText(`Intro. ${plain}`, false)
    act(() =>
      doc.transact(
        () =>
          writeCriticMarkupMarksToYDoc(doc, [
            { ...comment, start: 16, end: 20, body: 'edited there' }
          ]),
        'remote'
      )
    )

    await waitFor(() => expect(shown.review!.marks[0]?.body).toBe('edited there'))
    expect(windowMarks()).toEqual([['c-1', 16, 20]])
  })

  it('hydrates plainMarkdown from the live editor when a remote comment arrives on a 0-mark note', async () => {
    const doc = new Y.Doc()
    const { shown, setEditorText } = bindReviewWindow(doc, 'Initial paragraph.')
    expect(shown.review!.marks).toEqual([])
    expect(shown.review!.plainMarkdown).toBe('Initial paragraph.')

    // Device A types new text while live markdown tracking is paused (0 marks).
    const updatedBody = 'Initial paragraph.\n\nAdded paragraph with target word.'
    setEditorText(updatedBody)
    const targetStart = updatedBody.indexOf('target')
    const remoteComment: CriticMarkupMark = {
      id: 'c-remote',
      kind: 'comment',
      visibleText: 'target',
      start: targetStart,
      end: targetStart + 'target'.length,
      body: 'remote comment'
    }

    // Device B adds the first comment via Yjs: marks transition 0 -> 1.
    act(() => doc.transact(() => writeCriticMarkupMarksToYDoc(doc, [remoteComment]), 'remote'))

    await waitFor(() => expect(shown.review!.marks).toHaveLength(1))
    await waitFor(() => expect(shown.review!.plainMarkdown).toBe(updatedBody))
  })

  it('leaves a comment another device resolved out after typing here, with one copy of each other', async () => {
    const here = new Y.Doc()
    const plain = 'alpha and gamma.'
    const marks: CriticMarkupMark[] = [
      { id: 'c-1', kind: 'comment', visibleText: 'alpha', start: 0, end: 5, body: 'one' },
      { id: 'c-2', kind: 'comment', visibleText: 'gamma', start: 10, end: 15, body: 'two' }
    ]
    const { shown, liveText } = bindReviewWindow(here, serializeCriticMarkup(plain, marks))
    await waitFor(() => expect(docMarks(here).map(([id]) => id)).toEqual(['c-1', 'c-2']))
    const there = new Y.Doc()
    Y.applyUpdate(there, Y.encodeStateAsUpdate(here))

    // Offline: this window types before both comments, the other device resolves c-1.
    liveText(`Intro. ${plain}`, true)
    there.transact(() =>
      writeCriticMarkupMarksToYDoc(
        there,
        readCriticMarkupMarksFromYDoc(there).filter((mark) => mark.id !== 'c-1')
      )
    )
    const toThere = Y.encodeStateAsUpdate(here, Y.encodeStateVector(there))
    const toHere = Y.encodeStateAsUpdate(there, Y.encodeStateVector(here))
    act(() => {
      Y.applyUpdate(here, toHere, 'remote')
      Y.applyUpdate(there, toThere, 'remote')
    })

    expect(docMarks(here).map(([id]) => id)).toEqual(['c-2'])
    expect(docMarks(there).map(([id]) => id)).toEqual(['c-2'])
    await waitFor(() => expect(shown.review!.marks.map((mark) => mark.id)).toEqual(['c-2']))
  })

  it("keeps another device's comment edit when this window edits a comment after typing", async () => {
    for (const [hereId, thereId] of [
      [1, 2],
      [2, 1]
    ]) {
      const here = new Y.Doc()
      here.clientID = hereId
      const plain = 'alpha and gamma.'
      const marks: CriticMarkupMark[] = [
        { id: 'c-1', kind: 'comment', visibleText: 'alpha', start: 0, end: 5, body: 'one' },
        { id: 'c-2', kind: 'comment', visibleText: 'gamma', start: 10, end: 15, body: 'two' }
      ]
      const { shown, liveText } = bindReviewWindow(here, serializeCriticMarkup(plain, marks))
      await waitFor(() => expect(docMarks(here).map(([id]) => id)).toEqual(['c-1', 'c-2']))
      const there = new Y.Doc()
      there.clientID = thereId
      Y.applyUpdate(there, Y.encodeStateAsUpdate(here))

      // Offline: this window types before both comments (its offsets move) and
      // edits c-2; the other device edits c-1.
      liveText(`Intro. ${plain}`, true)
      act(() => shown.review!.updateComment('c-2', { body: 'two, edited here' }))
      there.transact(() =>
        writeCriticMarkupMarksToYDoc(
          there,
          readCriticMarkupMarksFromYDoc(there).map((mark) =>
            mark.id === 'c-1' ? { ...mark, body: 'one, edited there' } : mark
          )
        )
      )
      act(() => Y.applyUpdate(here, Y.encodeStateAsUpdate(there, Y.encodeStateVector(here))))

      expect(readCriticMarkupMarksFromYDoc(here).map((mark) => mark.body)).toEqual([
        'one, edited there',
        'two, edited here'
      ])
      cleanup()
    }
  })

  // A comment's write to the doc waited for the render after it: another
  // device's marks arriving first replaced the window's marks with the doc's,
  // which lacked the new comment, so it was never written and was gone.
  it('writes a new comment that another device changed the marks before it rendered', async () => {
    const doc = new Y.Doc()
    const plain = 'alpha and gamma.'
    const theirs: CriticMarkupMark = {
      id: 'c-there',
      kind: 'comment',
      visibleText: 'alpha',
      start: 0,
      end: 5,
      body: 'from there'
    }
    const { shown, windowMarks } = bindReviewWindow(doc, plain)
    act(() => shown.review!.openCommentComposer({ text: 'gamma', isEmpty: false }))

    act(() => {
      shown.review!.submitComment({
        body: 'from here',
        mentions: [],
        attachments: [],
        formatRanges: []
      })
      doc.transact(() => doc.getArray('criticMarkupMarks').push([theirs]), 'remote')
    })

    const here = (marks: Array<Array<string | number>>) =>
      marks.filter(([id]) => id !== 'c-there').map(([, start, end]) => [start, end])
    await waitFor(() => expect(here(docMarks(doc))).toEqual([[10, 15]]))
    expect(docMarks(doc).map(([id]) => id)).toContain('c-there')
    expect(here(windowMarks())).toEqual([[10, 15]])
  })

  // A save from another editor of the note (a canvas card, a project overview:
  // no review, so its text carries no marks) comes back as a content event.
  it("takes the text of another editor's save and leaves the marks to the doc", async () => {
    const doc = new Y.Doc()
    const plain = 'beta and beta.'
    const comment: CriticMarkupMark = {
      id: 'c-1',
      kind: 'comment',
      visibleText: 'beta',
      start: 9,
      end: 13,
      body: 'b'
    }
    const { shown, windowMarks } = bindReviewWindow(doc, serializeCriticMarkup(plain, [comment]))
    await waitFor(() => expect(docMarks(doc)).toEqual([['c-1', 9, 13]]))

    act(() => shown.showText!(`${plain} More.`))

    expect(shown.review!.plainMarkdown).toBe(`${plain} More.`)
    expect(windowMarks()).toEqual([['c-1', 9, 13]])
    expect(docMarks(doc)).toEqual([['c-1', 9, 13]])
  })

  it.each([
    { owner: true, remote: false },
    { owner: false, remote: true }
  ])(
    'syncs without a task diff for local typing or non-owners (owner: $owner, remote: $remote)',
    async ({ owner, remote }) => {
      render(<ContentArea noteId="note-1" runSideEffects={owner} />)
      contentAreaMocks.yjsState.isRemoteUpdateRef.current = remote
      contentAreaMocks.editorChanges = [{ type: 'update', block: { id: 'para' } }]

      await act(async () => {
        fireEvent.click(screen.getByText('change'))
      })

      expect(contentAreaMocks.handleChange).toHaveBeenCalled()
      expect(contentAreaMocks.getChanges).not.toHaveBeenCalled()
    }
  )

  // The note is open on two devices. The checkbox typed on one reaches the
  // other as a Yjs update; converting it there too made two rows for one line,
  // and each side then deleted the id Yjs dropped, so both rows were lost.
  it('leaves a checkbox that arrived from another device to the device that typed it', async () => {
    const remoteRef = { current: false }
    contentAreaMocks.yjsState = { ...contentAreaMocks.yjsState, isRemoteUpdateRef: remoteRef }
    contentAreaMocks.analyzeTaskIntents.mockImplementation(() =>
      emptyIntents(new Set(['existing-task']))
    )
    render(<ContentArea noteId="note-1" />)
    contentAreaMocks.analyzeTaskIntents.mockClear()
    contentAreaMocks.analyzeTaskIntents.mockImplementation(() => emptyIntents(new Set()))

    remoteRef.current = true
    contentAreaMocks.editorChanges = [
      { type: 'insert', block: { id: 'remote-check' } },
      { type: 'update', block: { id: 'remote-draft' } }
    ]
    fireEvent.click(screen.getByText('change'))
    remoteRef.current = false

    // A local edit elsewhere must not pick the remote blocks up either.
    contentAreaMocks.editorChanges = [{ type: 'update', block: { id: 'local-para' } }]
    fireEvent.click(screen.getByText('change'))

    const exclusions = contentAreaMocks.analyzeTaskIntents.mock.calls.at(-1)?.[1] as Set<string>
    expect(exclusions.has('remote-check')).toBe(true)
    expect(exclusions.has('remote-draft')).toBe(true)
    // The remote pass moved the baseline, so the local pass deletes nothing.
    expect(contentAreaMocks.tasksService.delete).not.toHaveBeenCalled()

    // Editing the block here makes it this device's to convert.
    contentAreaMocks.editorChanges = [{ type: 'update', block: { id: 'remote-check' } }]
    fireEvent.click(screen.getByText('change'))
    const reclaimed = contentAreaMocks.analyzeTaskIntents.mock.calls.at(-1)?.[1] as Set<string>
    expect(reclaimed.has('remote-check')).toBe(false)
    expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()
  })

  it('converts task intents and asks about deleted task blocks on editor changes', async () => {
    contentAreaMocks.analyzeTaskIntents
      .mockReturnValueOnce({
        ...emptyIntents(new Set(['existing-task'])),
        subtaskCandidate: { blockId: 'sub-check', parentTaskId: 'parent-task' },
        draftTaskBlock: { blockId: 'draft', title: 'Draft title' },
        demotedTaskBlocks: [
          { blockId: 'demoted', taskId: 'task-demoted', newParentTaskId: 'parent-task' }
        ],
        unindentedTaskBlocks: [{ blockId: 'orphan', taskId: 'task-orphan' }]
      })
      .mockReturnValueOnce(emptyIntents(new Set()))
      .mockReturnValue(emptyIntents(new Set()))

    render(<ContentArea noteId="note-1" />)

    fireEvent.click(screen.getByText('change'))

    await waitFor(() => expect(contentAreaMocks.tasksService.create).toHaveBeenCalledTimes(2))
    expect(contentAreaMocks.tasksService.update).toHaveBeenCalledWith({
      id: 'task-demoted',
      parentId: 'parent-task'
    })
    expect(contentAreaMocks.tasksService.update).toHaveBeenCalledWith({
      id: 'task-orphan',
      parentId: null
    })

    fireEvent.click(screen.getByText('change'))
    // The block is gone; the task is asked about, never deleted on the spot.
    const dialog = await screen.findByTestId('task-removal-dialog')
    expect(contentAreaMocks.tasksService.delete).not.toHaveBeenCalled()
    expect(contentAreaMocks.tasksService.bulkDelete).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete task' }))
    await waitFor(() =>
      expect(contentAreaMocks.tasksService.bulkDelete).toHaveBeenCalledWith(['existing-task'])
    )
    await waitFor(() => expect(screen.queryByTestId('task-removal-dialog')).toBeNull())
    // Closing after delete must not also run keep.
    expect(contentAreaMocks.tasksService.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: 'existing-task' })
    )
  })

  it('leaves a deeper DB parent alone when the note lists the task under its top-level task', async () => {
    // #given the note lists task-demoted under parent-task, while the DB has it
    // one level further down, under sub-task (MAX_NOTE_TASK_DEPTH)
    contentAreaMocks.tasksService.getLinkedTasks.mockResolvedValue([
      { id: 'parent-task', parentId: null },
      { id: 'sub-task', parentId: 'parent-task' },
      { id: 'task-demoted', parentId: 'sub-task' }
    ])
    render(<ContentArea noteId="note-1" />)
    await waitFor(() => expect(contentAreaMocks.tasksService.getLinkedTasks).toHaveBeenCalled())
    await act(async () => {})

    // #when the scan sees its block under parent-task with a stale prop
    contentAreaMocks.analyzeTaskIntents.mockReturnValueOnce({
      ...emptyIntents(new Set()),
      demotedTaskBlocks: [
        { blockId: 'demoted', taskId: 'task-demoted', newParentTaskId: 'parent-task' }
      ]
    })
    fireEvent.click(screen.getByText('change'))

    // #then the block prop follows the tree and the DB parent stays deep
    expect(contentAreaMocks.blocks.get('demoted').props.parentTaskId).toBe('parent-task')
    expect(contentAreaMocks.tasksService.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: 'task-demoted' })
    )
  })

  describe('plain checkboxes', () => {
    beforeEach(() => {
      localStorage.clear()
    })

    // One conversion through the immediate (subtask) path, so the tests do not
    // wait out the standalone debounce. `created-task` lands on `sub-check`.
    async function convertSubCheck(): Promise<void> {
      contentAreaMocks.analyzeTaskIntents.mockReturnValueOnce({
        ...emptyIntents(new Set()),
        subtaskCandidate: { blockId: 'sub-check', parentTaskId: 'parent-task' }
      })
      fireEvent.click(screen.getByText('change'))
      await waitFor(() =>
        expect(contentAreaMocks.blocks.get('sub-check').props.taskId).toBe('created-task')
      )
      // The id is on the block now: the next change takes it as the baseline.
      contentAreaMocks.analyzeTaskIntents.mockReturnValueOnce(
        emptyIntents(new Set(['created-task']))
      )
      fireEvent.click(screen.getByText('change'))
    }

    it('makes a checkbox that continues a plain list plain, off the undo stack', () => {
      const meta = vi.fn()
      contentAreaMocks.editor.transact = vi.fn((fn: (tr: unknown) => void) => fn({ setMeta: meta }))
      render(<ContentArea noteId="note-1" />)

      contentAreaMocks.analyzeTaskIntents.mockReturnValueOnce({
        ...emptyIntents(),
        plainByContext: ['standalone']
      })
      fireEvent.click(screen.getByText('change'))

      expect(meta).toHaveBeenCalledWith('addToHistory', false)
      expect(contentAreaMocks.blocks.get('standalone').props.plain).toBe(true)
      // Blocks the note opened with are named, so the analyzer converts those
      // rather than continuing a plain list with them.
      const options = contentAreaMocks.analyzeTaskIntents.mock.calls.at(-1)?.[2]
      expect([...options.openedBlockIds]).toEqual(
        expect.arrayContaining(['standalone', 'sub-check', 'para'])
      )
      expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()
    })

    it('undoing a conversion leaves a plain checkbox and deletes the task, without asking', async () => {
      render(<ContentArea noteId="note-1" />)
      await convertSubCheck()

      // Undo: the checkbox is back where the task block was.
      const block = contentAreaMocks.blocks.get('sub-check')
      block.type = 'checkListItem'
      block.props = { checked: false }
      contentAreaMocks.analyzeTaskIntents.mockReturnValueOnce(emptyIntents(new Set()))
      fireEvent.click(screen.getByText('change'))

      expect(block.props.plain).toBe(true)
      await waitFor(() =>
        expect(contentAreaMocks.tasksService.delete).toHaveBeenCalledWith('created-task')
      )
      expect(screen.queryByTestId('task-removal-dialog')).toBeNull()
    })

    it('deletes the task when the conversion is undone before the row exists', async () => {
      let resolveCreate: (value: unknown) => void = () => {}
      contentAreaMocks.tasksService.create.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveCreate = resolve
        })
      )
      render(<ContentArea noteId="note-1" />)
      contentAreaMocks.analyzeTaskIntents.mockReturnValueOnce({
        ...emptyIntents(new Set()),
        subtaskCandidate: { blockId: 'sub-check', parentTaskId: 'parent-task' }
      })
      fireEvent.click(screen.getByText('change'))
      await waitFor(() => expect(contentAreaMocks.tasksService.create).toHaveBeenCalled())

      const block = contentAreaMocks.blocks.get('sub-check')
      block.type = 'checkListItem'
      block.props = { checked: false }
      resolveCreate({ success: true, task: { id: 'late-task', title: 'Sub task' } })

      await waitFor(() =>
        expect(contentAreaMocks.tasksService.delete).toHaveBeenCalledWith('late-task')
      )
      expect(block.type).toBe('checkListItem')
      expect(block.props.plain).toBe(true)
    })

    // With conversion off only a checkbox under a task becomes a task, so the
    // hint's "a new checkbox becomes a task" would be false.
    it('says nothing about conversion when checklist conversion is off', async () => {
      contentAreaMocks.editorSettings = {
        isLoading: false,
        settings: { convertChecklistsToTasks: false }
      }
      render(<ContentArea noteId="note-1" />)
      await convertSubCheck()

      expect(contentAreaMocks.toast).not.toHaveBeenCalled()
    })

    it('says once, on the first conversion, how to keep a checkbox', async () => {
      contentAreaMocks.editorSettings = {
        isLoading: false,
        settings: { convertChecklistsToTasks: true }
      }
      render(<ContentArea noteId="note-1" />)
      await convertSubCheck()

      expect(contentAreaMocks.toast).toHaveBeenCalledTimes(1)
      const [message, options] = contentAreaMocks.toast.mock.calls[0]
      expect(message).toBe('Checkbox turned into a task')

      // Its action is the undo, from a button.
      void act(() => options.action.onClick())
      const block = contentAreaMocks.blocks.get('sub-check')
      expect(block.type).toBe('checkListItem')
      expect(block.props.plain).toBe(true)
      await waitFor(() =>
        expect(contentAreaMocks.tasksService.delete).toHaveBeenCalledWith('created-task')
      )

      // And the removal that follows is not asked about.
      contentAreaMocks.analyzeTaskIntents.mockReturnValueOnce(emptyIntents(new Set()))
      fireEvent.click(screen.getByText('change'))
      expect(screen.queryByTestId('task-removal-dialog')).toBeNull()

      // A second conversion says nothing.
      contentAreaMocks.toast.mockClear()
      contentAreaMocks.blocks.get('sub-check').props.taskId = ''
      contentAreaMocks.blocks.get('sub-check').type = 'checkListItem'
      await convertSubCheck()
      expect(contentAreaMocks.toast).not.toHaveBeenCalled()
    })
  })

  describe('a task block leaving the note', () => {
    function removeExistingTaskOnNextChange(): void {
      contentAreaMocks.analyzeTaskIntents
        .mockReturnValueOnce(emptyIntents(new Set(['existing-task'])))
        .mockReturnValueOnce(emptyIntents(new Set()))
        .mockReturnValue(emptyIntents(new Set()))
      contentAreaMocks.tasksService.get.mockResolvedValue({
        id: 'existing-task',
        linkedNoteIds: ['note-1', 'other-note']
      })
    }

    it('keeps the task and drops this note from its links when the user keeps it', async () => {
      removeExistingTaskOnNextChange()
      render(<ContentArea noteId="note-1" />)

      fireEvent.click(screen.getByText('change'))
      fireEvent.click(screen.getByText('change'))
      const dialog = await screen.findByTestId('task-removal-dialog')
      expect(within(dialog).getByText('Task removed from this note')).toBeInTheDocument()

      fireEvent.click(within(dialog).getByRole('button', { name: 'Keep in Tasks' }))
      await waitFor(() =>
        expect(contentAreaMocks.tasksService.update).toHaveBeenCalledWith({
          id: 'existing-task',
          linkedNoteIds: ['other-note']
        })
      )
      expect(contentAreaMocks.tasksService.bulkDelete).not.toHaveBeenCalled()
      expect(contentAreaMocks.tasksService.delete).not.toHaveBeenCalled()
    })

    it('links the note again when undo brings a kept task back', async () => {
      contentAreaMocks.analyzeTaskIntents
        .mockReturnValueOnce(emptyIntents(new Set(['existing-task'])))
        .mockReturnValueOnce(emptyIntents(new Set()))
        .mockReturnValueOnce(emptyIntents(new Set(['existing-task'])))
        .mockReturnValue(emptyIntents(new Set(['existing-task'])))
      contentAreaMocks.tasksService.get
        .mockResolvedValueOnce({ id: 'existing-task', linkedNoteIds: ['note-1'] })
        .mockResolvedValue({ id: 'existing-task', linkedNoteIds: [] })
      render(<ContentArea noteId="note-1" />)

      fireEvent.click(screen.getByText('change'))
      fireEvent.click(screen.getByText('change'))
      const dialog = await screen.findByTestId('task-removal-dialog')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Keep in Tasks' }))
      await waitFor(() =>
        expect(contentAreaMocks.tasksService.update).toHaveBeenCalledWith({
          id: 'existing-task',
          linkedNoteIds: []
        })
      )

      fireEvent.click(screen.getByText('change'))
      await waitFor(() =>
        expect(contentAreaMocks.tasksService.update).toHaveBeenLastCalledWith({
          id: 'existing-task',
          linkedNoteIds: ['note-1']
        })
      )
    })

    it('treats a cut as a move: no prompt, no delete, the note unlinked', async () => {
      removeExistingTaskOnNextChange()
      render(<ContentArea noteId="note-1" />)

      fireEvent.click(screen.getByText('change'))
      fireEvent.cut(screen.getByTestId('blocknote-view'))
      fireEvent.click(screen.getByText('change'))

      await waitFor(() =>
        expect(contentAreaMocks.tasksService.update).toHaveBeenCalledWith({
          id: 'existing-task',
          linkedNoteIds: ['other-note']
        })
      )
      expect(screen.queryByTestId('task-removal-dialog')).toBeNull()
      expect(contentAreaMocks.tasksService.delete).not.toHaveBeenCalled()
    })

    it('stays out of a removal the task renderer already handled', async () => {
      removeExistingTaskOnNextChange()
      render(<ContentArea noteId="note-1" />)

      fireEvent.click(screen.getByText('change'))
      markTaskRemovalsHandled(contentAreaMocks.editor, ['existing-task'])
      fireEvent.click(screen.getByText('change'))

      await act(async () => {})
      expect(screen.queryByTestId('task-removal-dialog')).toBeNull()
      expect(contentAreaMocks.tasksService.update).not.toHaveBeenCalled()
      expect(contentAreaMocks.tasksService.bulkDelete).not.toHaveBeenCalled()
    })
  })

  it('handles paste-link mention and YouTube embed selections', async () => {
    render(<ContentArea noteId="note-1" />)

    contentAreaMocks.pasteSelect?.('mention', 'https://youtu.be/video-1')

    expect(contentAreaMocks.editor.updateBlock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'url-block' }),
      expect.objectContaining({
        content: [expect.objectContaining({ type: 'linkMention' })]
      })
    )
    expect(contentAreaMocks.createLinkMentionContent).toHaveBeenCalledWith(
      'https://youtu.be/video-1',
      'youtu.be'
    )

    contentAreaMocks.pasteSelect?.('embed', 'https://youtu.be/video-1')
    expect(contentAreaMocks.editor.insertBlocks).toHaveBeenCalledWith(
      [
        {
          type: 'youtubeEmbed',
          props: { videoId: 'video-1', videoUrl: 'https://youtu.be/video-1' }
        }
      ],
      expect.objectContaining({ id: 'url-block' }),
      'after'
    )

    const plainBlock = createBlock('plain-url-target', {
      content: [{ type: 'text', text: 'No URL here', styles: {} }]
    })
    contentAreaMocks.editor.getTextCursorPosition.mockReturnValueOnce({ block: plainBlock })
    contentAreaMocks.pasteSelect?.('mention', 'https://example.com')
    expect(contentAreaMocks.createLinkMentionContent).toHaveBeenCalledTimes(1)

    contentAreaMocks.editor.getTextCursorPosition.mockReturnValueOnce({ block: plainBlock })
    contentAreaMocks.pasteSelect?.('embed', 'https://example.com')
    expect(contentAreaMocks.editor.insertBlocks).toHaveBeenCalledTimes(1)

    contentAreaMocks.editor.getTextCursorPosition.mockReturnValueOnce({ block: plainBlock })
    contentAreaMocks.pasteSelect?.('url', 'https://example.com')
    expect(contentAreaMocks.editor.insertBlocks).toHaveBeenCalledTimes(1)
  })

  it('turns a URL pasted into a table cell into a mention without touching the rest of the table', async () => {
    const tableBlock = createTableBlock('table-mention', [
      [textCell('Docs')],
      [textCell('see https://youtu.be/video-1 for more')]
    ])
    setDocument([tableBlock])

    render(<ContentArea noteId="note-1" />)

    contentAreaMocks.editor.getTextCursorPosition.mockReturnValue({ block: tableBlock })
    contentAreaMocks.pasteSelect?.('mention', 'https://youtu.be/video-1')

    expect(contentAreaMocks.editor.updateBlock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'table-mention' }),
      {
        content: {
          type: 'tableContent',
          rows: [
            { cells: [textCell('Docs')] },
            { cells: [[expect.objectContaining({ type: 'linkMention' })]] }
          ]
        }
      }
    )
  })

  it('drops the URL from its table cell and puts the embed or bookmark after the table', async () => {
    const tableBlock = createTableBlock('table-embed', [
      [
        { type: 'tableCell', props: { colspan: 1 }, content: [] },
        {
          type: 'tableCell',
          props: { colspan: 1 },
          content: [{ type: 'text', text: 'https://youtu.be/video-1', styles: {} }]
        }
      ]
    ])
    setDocument([tableBlock])

    render(<ContentArea noteId="note-1" />)

    contentAreaMocks.editor.getTextCursorPosition.mockReturnValue({ block: tableBlock })
    contentAreaMocks.pasteSelect?.('embed', 'https://youtu.be/video-1')

    expect(tableBlock.content.rows[0].cells[1]).toEqual({
      type: 'tableCell',
      props: { colspan: 1 },
      content: []
    })
    expect(contentAreaMocks.editor.insertBlocks).toHaveBeenCalledWith(
      [
        {
          type: 'youtubeEmbed',
          props: { videoId: 'video-1', videoUrl: 'https://youtu.be/video-1' }
        }
      ],
      expect.objectContaining({ id: 'table-embed' }),
      'after'
    )

    const bookmarkTable = createTableBlock('table-bookmark', [
      [textCell('https://example.com/post')]
    ])
    setDocument([bookmarkTable])
    contentAreaMocks.editor.getTextCursorPosition.mockReturnValue({ block: bookmarkTable })
    contentAreaMocks.pasteSelect?.('bookmark', 'https://example.com/post')

    expect(bookmarkTable.content.rows[0].cells[0]).toEqual([])
    expect(contentAreaMocks.editor.insertBlocks).toHaveBeenLastCalledWith(
      [{ type: 'bookmark', props: { url: 'https://example.com/post', domain: 'example.com' } }],
      expect.objectContaining({ id: 'table-bookmark' }),
      'after'
    )
  })

  it('leaves a table alone when the pasted URL is in none of its cells', () => {
    const tableBlock = createTableBlock('table-miss', [[textCell('nothing here')]])
    setDocument([tableBlock])

    render(<ContentArea noteId="note-1" />)

    contentAreaMocks.editor.getTextCursorPosition.mockReturnValue({ block: tableBlock })
    contentAreaMocks.pasteSelect?.('mention', 'https://example.com/post')

    expect(contentAreaMocks.editor.updateBlock).not.toHaveBeenCalled()
    expect(tableBlock.content.rows[0].cells[0]).toEqual(textCell('nothing here'))
  })

  it('exposes upload handling success and failure through the BlockNote config', async () => {
    const { rerender } = render(<ContentArea />)

    await expect(
      contentAreaMocks.blockNoteOptions.uploadFile(new File(['a'], 'a.txt'))
    ).rejects.toThrow('Cannot upload')

    rerender(<ContentArea noteId="note-upload" />)
    await waitFor(() => expect(contentAreaMocks.blockNoteOptions).toBeTruthy())

    contentAreaMocks.notesService.uploadAttachment.mockResolvedValueOnce({
      success: false,
      error: 'blocked'
    })
    await expect(
      contentAreaMocks.blockNoteOptions.uploadFile(new File(['b'], 'b.txt'))
    ).rejects.toThrow('blocked')

    expect(contentAreaMocks.toastError).toHaveBeenCalledWith('blocked')

    await expect(
      contentAreaMocks.blockNoteOptions.uploadFile(new File(['c'], 'c.txt'))
    ).resolves.toBe('attachments/file.png')
    expect(contentAreaMocks.notesService.uploadAttachment).toHaveBeenCalledWith(
      'note-upload',
      expect.any(File)
    )
  })

  it('takes a refused paste out of the note instead of leaving its Loading image block', async () => {
    render(<ContentArea noteId="note-upload" />)
    await waitFor(() => expect(contentAreaMocks.blockNoteOptions).toBeTruthy())
    createBlock('pasted-image', { type: 'image', props: {} })

    contentAreaMocks.notesService.uploadAttachment.mockResolvedValueOnce({
      success: false,
      error: 'File too large'
    })
    await expect(
      contentAreaMocks.blockNoteOptions.uploadFile(
        new File(['i'], 'huge.png', { type: 'image/png' }),
        'pasted-image'
      )
    ).rejects.toThrow('File too large')

    expect(contentAreaMocks.toastError).toHaveBeenCalledWith('File too large')
    expect(contentAreaMocks.editor.removeBlocks).toHaveBeenCalledWith(['pasted-image'])
  })

  it('returns full file-block props for a file block and a bare url for an image block', async () => {
    render(<ContentArea noteId="note-upload" />)
    await waitFor(() => expect(contentAreaMocks.blockNoteOptions).toBeTruthy())

    createBlock('pdf-block', { type: 'file', props: {} })
    createBlock('image-block', { type: 'image', props: {} })

    contentAreaMocks.notesService.uploadAttachment.mockResolvedValueOnce({
      success: true,
      path: 'attachments/manual.pdf',
      name: 'manual.pdf',
      size: 4096,
      mimeType: 'application/pdf',
      type: 'file'
    })
    // Without size + mimeType the block renders the download card instead of
    // the inline PDF viewer — the whole point of this shape.
    await expect(
      contentAreaMocks.blockNoteOptions.uploadFile(
        new File(['p'], 'manual.pdf', { type: 'application/pdf' }),
        'pdf-block'
      )
    ).resolves.toEqual({
      props: {
        url: 'attachments/manual.pdf',
        name: 'manual.pdf',
        size: 4096,
        mimeType: 'application/pdf'
      }
    })

    // Image blocks have no size/mimeType props; unknown props break them.
    contentAreaMocks.notesService.uploadAttachment.mockResolvedValueOnce({
      success: true,
      path: 'attachments/shot.png',
      name: 'shot.png',
      size: 128,
      mimeType: 'image/png',
      type: 'image'
    })
    await expect(
      contentAreaMocks.blockNoteOptions.uploadFile(
        new File(['i'], 'shot.png', { type: 'image/png' }),
        'image-block'
      )
    ).resolves.toBe('attachments/shot.png')
  })

  it('starts a pasted PDF on the Settings default and offers Embedded / Link', async () => {
    contentAreaMocks.editorSettings = {
      isLoading: false,
      settings: { convertChecklistsToTasks: true, pdfDisplayMode: 'link' } as never
    }
    render(<ContentArea noteId="note-upload" />)
    await waitFor(() => expect(contentAreaMocks.blockNoteOptions).toBeTruthy())
    createBlock('pdf-block', { type: 'file', props: {} })
    contentAreaMocks.notesService.uploadAttachment.mockResolvedValueOnce({
      success: true,
      path: 'attachments/manual.pdf',
      name: 'manual.pdf',
      size: 4096,
      mimeType: 'application/pdf',
      type: 'file'
    })

    await expect(
      contentAreaMocks.blockNoteOptions.uploadFile(
        new File(['p'], 'manual.pdf', { type: 'application/pdf' }),
        'pdf-block'
      )
    ).resolves.toEqual({
      props: {
        url: 'attachments/manual.pdf',
        name: 'manual.pdf',
        size: 4096,
        mimeType: 'application/pdf',
        display: 'link'
      }
    })
    expect(contentAreaMocks.openPdfDisplayMenu).toHaveBeenCalledWith('pdf-block')
  })

  // #2161: there is no "existing attachment" command any more. Every command
  // that wants a file opens the one picker, which offers upload AND the vault's
  // own files, narrowed to the kind the command named. Running BlockNote's own
  // file item instead would reach the upload-only panel and hide the vault.
  it.each([
    ['pdf', 'pdf', 'pdf'],
    ['media', 'media', 'media'],
    ['image', 'image', 'image'],
    ['file', 'file', 'file']
  ])('routes /%s to the attachment picker, narrowed to %s', async (query, key, kind) => {
    render(<ContentArea noteId="note-1" />)

    const slashController = contentAreaMocks.suggestionControllers.find(
      (controller) => controller.triggerCharacter === '/'
    )
    const items = await slashController.getItems(query)
    const item = items.find((candidate: { key?: string }) => candidate.key === key)
    expect(item).toBeDefined()

    await act(async () => {
      item.onItemClick()
    })

    expect(contentAreaMocks.defaultFileItemClick).not.toHaveBeenCalled()
    expect(screen.getByTestId('attachment-picker-dialog')).toHaveAttribute('data-kind', kind)
  })

  it('keeps /photo on the image item rather than splitting it across two rows', async () => {
    render(<ContentArea noteId="note-1" />)

    const slashController = contentAreaMocks.suggestionControllers.find(
      (controller) => controller.triggerCharacter === '/'
    )

    await expect(slashController.getItems('photo')).resolves.toEqual([
      expect.objectContaining({ key: 'image' })
    ])
  })

  it('swaps the Image slash item for the in-cell picker while the caret is in a cell', async () => {
    // #given a caret inside a table cell. BlockNote's own Image item inserts a
    // BLOCK, which a cell cannot hold: it lands after the whole table and takes
    // the caret with it, leaving the cell empty (#1640).
    contentAreaMocks.editor.transact = (run: (tr: unknown) => unknown) =>
      run({
        selection: {
          $from: {
            depth: 3,
            node: (depth: number) => ({
              type: { name: ['table', 'tableRow', 'tableCell'][depth - 1] }
            })
          }
        }
      })
    render(<ContentArea noteId="note-1" />)
    const slashController = contentAreaMocks.suggestionControllers.find(
      (controller) => controller.triggerCharacter === '/'
    )

    // #when
    const [imageItem] = await slashController.getItems('image')

    // #then the same row, relabelled by nothing — it just picks a file and
    // inserts the inline node instead of a block
    expect(imageItem).toMatchObject({ key: 'image', title: 'Image' })
    imageItem.onItemClick()
    expect(contentAreaMocks.pickImageForCell).toHaveBeenCalledTimes(1)
  })

  it('leaves the Image slash item alone outside a table cell', async () => {
    // #given the ordinary case — the block image, with its caption and resize
    // handle, is the right answer everywhere else
    render(<ContentArea noteId="note-1" />)
    const slashController = contentAreaMocks.suggestionControllers.find(
      (controller) => controller.triggerCharacter === '/'
    )

    // #when
    const [imageItem] = await slashController.getItems('image')

    // #then
    imageItem.onItemClick?.()
    expect(contentAreaMocks.pickImageForCell).not.toHaveBeenCalled()
  })

  it('makes a plain checkbox from the Check List row, outside a table cell', async () => {
    vi.mocked(getDefaultReactSlashMenuItems).mockReturnValueOnce([
      { key: 'check_list', title: 'Check List', group: 'Basic blocks', onItemClick: vi.fn() }
    ] as never)
    const empty = createBlock('empty-line', { content: [] })
    contentAreaMocks.editor.getTextCursorPosition.mockReturnValue({ block: empty })
    contentAreaMocks.editor.setTextCursorPosition = vi.fn()
    contentAreaMocks.editor.schema = {
      blockSchema: { diagram: {}, paragraph: { content: 'inline' } }
    }
    // BlockNote's helper reads the updated block back to place the caret.
    contentAreaMocks.editor.updateBlock.mockImplementationOnce(
      (block: any, update: Record<string, unknown>) => ({ ...block, ...update })
    )

    render(<ContentArea noteId="note-1" />)
    const slashController = contentAreaMocks.suggestionControllers.find(
      (controller) => controller.triggerCharacter === '/'
    )
    const [checkList] = await slashController.getItems('check')
    checkList.onItemClick()

    expect(contentAreaMocks.editor.updateBlock).toHaveBeenCalledWith(empty, {
      type: 'checkListItem',
      props: { plain: true }
    })
  })

  it('asks for a size before /table inserts anything, then inserts that size', async () => {
    // #given an empty line, and BlockNote's own `/table` row, which would
    // insert a fixed 2x3 table straight away
    const defaultTableClick = vi.fn()
    vi.mocked(getDefaultReactSlashMenuItems).mockReturnValueOnce([
      { key: 'table', title: 'Table', group: 'Basic blocks', onItemClick: defaultTableClick }
    ] as never)
    const empty = createBlock('empty-line', { content: [] })
    contentAreaMocks.editor.getTextCursorPosition.mockReturnValue({ block: empty })
    contentAreaMocks.editor.setTextCursorPosition = vi.fn()
    contentAreaMocks.editor.focus = vi.fn()
    // BlockNote's helper reads the caret block's content kind to place the caret.
    contentAreaMocks.editor.schema = {
      blockSchema: { diagram: {}, paragraph: { content: 'inline' }, table: { content: 'table' } }
    }
    contentAreaMocks.editor.updateBlock.mockImplementationOnce(
      (block: any, update: Record<string, unknown>) => ({ ...block, ...update })
    )
    const tiptap = contentAreaMocks.editor._tiptapEditor as Record<string, unknown>
    const caretView = {
      state: { selection: { from: 1 } },
      coordsAtPos: vi.fn(() => ({ left: 10, right: 10, top: 20, bottom: 36 })),
      // `TableBorderHandles` reads the same view; no table here.
      domAtPos: vi.fn(() => ({ node: document.body, offset: 0 }))
    }
    tiptap.editorView = caretView
    tiptap.view = caretView

    render(<ContentArea noteId="note-1" />)
    const slashController = contentAreaMocks.suggestionControllers.find(
      (controller) => controller.triggerCharacter === '/'
    )
    const [tableItem] = await slashController.getItems('table')

    // #when the row is picked
    void act(() => tableItem.onItemClick())

    // #then the grid is up and nothing is inserted yet
    const grid = await screen.findByRole('application', { name: /table size/i })
    expect(defaultTableClick).not.toHaveBeenCalled()
    expect(contentAreaMocks.editor.updateBlock).not.toHaveBeenCalled()

    // #when a 4-row, 2-column size is chosen from the keyboard
    fireEvent.keyDown(grid, { key: 'ArrowDown' })
    fireEvent.keyDown(grid, { key: 'ArrowLeft' })
    fireEvent.keyDown(grid, { key: 'Enter' })

    // #then that table replaces the empty line, header row included, because
    // markdown is going to give it one anyway
    expect(contentAreaMocks.editor.updateBlock).toHaveBeenCalledWith(empty, {
      type: 'table',
      content: {
        type: 'tableContent',
        headerRows: 1,
        rows: Array.from({ length: 4 }, () => ({ cells: ['', ''] }))
      }
    })
    expect(screen.queryByRole('application', { name: /table size/i })).not.toBeInTheDocument()
  })

  it('closes the /table size grid on Escape with nothing inserted', async () => {
    vi.mocked(getDefaultReactSlashMenuItems).mockReturnValueOnce([
      { key: 'table', title: 'Table', group: 'Basic blocks', onItemClick: vi.fn() }
    ] as never)
    contentAreaMocks.editor.focus = vi.fn()
    const tiptap = contentAreaMocks.editor._tiptapEditor as Record<string, unknown>
    const caretView = {
      state: { selection: { from: 1 } },
      coordsAtPos: vi.fn(() => ({ left: 10, right: 10, top: 20, bottom: 36 })),
      domAtPos: vi.fn(() => ({ node: document.body, offset: 0 }))
    }
    tiptap.editorView = caretView
    tiptap.view = caretView

    render(<ContentArea noteId="note-1" />)
    const slashController = contentAreaMocks.suggestionControllers.find(
      (controller) => controller.triggerCharacter === '/'
    )
    const [tableItem] = await slashController.getItems('table')
    void act(() => tableItem.onItemClick())
    const grid = await screen.findByRole('application', { name: /table size/i })

    fireEvent.keyDown(grid, { key: 'Escape' })

    await waitFor(() =>
      expect(screen.queryByRole('application', { name: /table size/i })).not.toBeInTheDocument()
    )
    expect(contentAreaMocks.editor.focus).toHaveBeenCalled()
    expect(contentAreaMocks.editor.updateBlock).not.toHaveBeenCalled()
  })

  it('offers the diagram row under /mermaid, in Memry’s words', async () => {
    // #given the row comes from `@blocknote/diagram-block`, which carries the
    // aliases (mermaid, flowchart, chart, graph) and the insert; only the two
    // strings a reader sees are Memry's, because the package's dictionary is
    // English-only and the rest of this menu is translated.
    render(<ContentArea noteId="note-1" />)
    const slashController = contentAreaMocks.suggestionControllers.find(
      (controller) => controller.triggerCharacter === '/'
    )

    // #when the word the issue named, which is an ALIAS — the title is "Diagram"
    const items = await slashController.getItems('mermaid')

    // #then
    expect(items).toEqual([
      expect.objectContaining({
        title: 'Diagram',
        subtext: 'Flowchart, sequence or Gantt chart from Mermaid source'
      })
    ])
  })

  it('drops the diagram row while the caret is in a table cell', async () => {
    // #given a caret inside a cell. A diagram is a BLOCK, so BlockNote lands it
    // after the whole table and takes the caret with it (#1640) — and unlike
    // image and check there is no inline form to offer instead.
    contentAreaMocks.editor.transact = (run: (tr: unknown) => unknown) =>
      run({
        selection: {
          $from: {
            depth: 3,
            node: (depth: number) => ({
              type: { name: ['table', 'tableRow', 'tableCell'][depth - 1] }
            })
          }
        }
      })
    render(<ContentArea noteId="note-1" />)
    const slashController = contentAreaMocks.suggestionControllers.find(
      (controller) => controller.triggerCharacter === '/'
    )

    // #when / #then
    expect(await slashController.getItems('mermaid')).toEqual([])
  })

  it('offers the view rows under /view, and not in a table cell', async () => {
    // #given
    render(<ContentArea noteId="note-1" />)
    const slashController = contentAreaMocks.suggestionControllers.find(
      (controller) => controller.triggerCharacter === '/'
    )

    // #when / #then an alias finds both: a view over a source, and a new one with its own folder
    expect(await slashController.getItems('database')).toEqual([
      expect.objectContaining({
        title: 'View',
        subtext: 'A live list of notes from a folder, a tag or the whole vault'
      }),
      expect.objectContaining({
        title: 'New view',
        subtext: 'A new folder beside this note, listed here'
      })
    ])

    // #given a caret inside a cell: a view is a block (#1640)
    contentAreaMocks.editor.transact = (run: (tr: unknown) => unknown) =>
      run({
        selection: {
          $from: {
            depth: 3,
            node: (depth: number) => ({
              type: { name: ['table', 'tableRow', 'tableCell'][depth - 1] }
            })
          }
        }
      })

    // #then
    expect(await slashController.getItems('database')).toEqual([])
  })

  it('registers the wiki-link edit plugin, prepended at editor creation, without post-mount registerPlugin', () => {
    render(<ContentArea noteId="note-1" />)

    // Static plugins are built into the editor's initial extensions so mount
    // triggers zero post-mount reconfigures / y-prosemirror `_forceRerender`s.
    const postMountCall = contentAreaMocks.registerPlugin.mock.calls.find(
      ([plugin]) => plugin?.spec?.key === WIKI_LINK_EDIT_PLUGIN_KEY
    )
    expect(postMountCall).toBeUndefined()

    const notePluginsFactory = (contentAreaMocks.blockNoteOptions?.extensions ?? []).at(-1)
    const extensions =
      typeof notePluginsFactory === 'function'
        ? notePluginsFactory({ editor: contentAreaMocks.editor })
        : notePluginsFactory
    expect(extensions?.key).toBe('memryNotePlugins')

    const prependExt = extensions.tiptapExtensions?.find(
      (ext: { name?: string }) => ext?.name === 'memryNotePrependPlugins'
    )
    expect(prependExt).toBeDefined()
    expect(prependExt.config.priority).toBeGreaterThan(10_000)
    const plugins = prependExt.config.addProseMirrorPlugins()
    expect(
      plugins.some((p: { spec?: { key?: unknown } }) => p?.spec?.key === WIKI_LINK_EDIT_PLUGIN_KEY)
    ).toBe(true)
  })

  it('offers a "link to note" slash item that hands over to the [[ menu', async () => {
    render(<ContentArea noteId="note-1" />)

    const slashController = contentAreaMocks.suggestionControllers.find(
      (controller) => controller.triggerCharacter === '/'
    )
    const items = await slashController.getItems('wikilink')
    expect(items).toHaveLength(1)

    items[0].onItemClick()
    // Through the suggestion plugin's own opener, so `[[` reaches the doc with
    // the plugin state that makes the wiki-link menu open.
    expect(contentAreaMocks.openSuggestionMenu).toHaveBeenCalledWith('[[', {
      deleteTriggerCharacter: true
    })
  })

  const latestSlashController = (): any => {
    const controllers = contentAreaMocks.suggestionControllers.filter(
      (candidate) => candidate.triggerCharacter === '/'
    )
    return controllers[controllers.length - 1]
  }

  const slashItems = async (query: string): Promise<any[]> =>
    latestSlashController().getItems(query)

  const templateRowTitles = async (query: string): Promise<string[]> =>
    (await slashItems(query)).filter((item) => item.group === 'Templates').map((item) => item.title)

  it('keeps the per-template rows out of the cold menu and offers one row to open the picker', async () => {
    render(<ContentArea noteId="note-1" />)
    await waitFor(async () => expect(await templateRowTitles('meeting')).toEqual(['Meeting Notes']))

    const cold = await slashItems('')

    expect(cold).toContainEqual(expect.objectContaining({ title: 'Insert template content…' }))
    expect(cold.some((item) => item.group === 'Templates')).toBe(false)
  })

  it('describes each per-template row with the template it inserts', async () => {
    render(<ContentArea noteId="note-1" />)

    await waitFor(async () =>
      expect(await slashItems('meeting')).toEqual([
        expect.objectContaining({
          title: 'Meeting Notes',
          group: 'Templates',
          subtext: 'Agenda and actions'
        })
      ])
    )
  })

  it('#3981: a template inserted after the note moved takes its new path', async () => {
    render(<ContentArea noteId="note-1" />)
    await waitFor(async () => expect(await templateRowTitles('meeting')).toEqual(['Meeting Notes']))
    const insert = async (): Promise<void> => {
      const [row] = await slashItems('meeting')
      await act(async () => {
        row.onItemClick()
      })
    }
    await insert()
    await waitFor(() =>
      expect(contentAreaMocks.insertTemplateBlocks).toHaveBeenLastCalledWith(
        expect.objectContaining({ notePath: 'Notes/My note.md' })
      )
    )

    contentAreaMocks.notesService.get.mockResolvedValue({
      id: 'note-1',
      path: 'Archive/Deep/My note.md',
      title: 'My note'
    })
    act(() => {
      for (const handler of noteEvents) handler({ id: 'note-1' })
    })
    await insert()
    await waitFor(() =>
      expect(contentAreaMocks.insertTemplateBlocks).toHaveBeenLastCalledWith(
        expect.objectContaining({ notePath: 'Archive/Deep/My note.md' })
      )
    )
  })

  it('inserts the template named by its own row at the block the caret was on', async () => {
    render(<ContentArea noteId="note-1" />)
    await waitFor(async () => expect(await templateRowTitles('meeting')).toEqual(['Meeting Notes']))

    const [row] = await slashItems('meeting')
    await act(async () => {
      row.onItemClick()
    })

    await waitFor(() =>
      expect(contentAreaMocks.insertTemplateBlocks).toHaveBeenCalledWith(
        expect.objectContaining({
          content: '# {{title}}\n\nAgenda',
          noteTitle: 'My note',
          notePath: 'Notes/My note.md',
          referenceBlockId: 'url-block',
          placement: 'replace-if-empty'
        })
      )
    )
  })

  it('opens the picker from the slash row and inserts the template it returns', async () => {
    contentAreaMocks.templatesService.list.mockResolvedValue({
      templates: [{ id: 'review', name: 'Weekly Review', isBuiltIn: false }]
    })
    contentAreaMocks.templatesService.get.mockResolvedValue({
      id: 'review',
      name: 'Weekly Review',
      content: 'Wins'
    })
    render(<ContentArea noteId="note-1" />)
    await waitFor(() => expect(contentAreaMocks.templatesService.list).toHaveBeenCalled())

    const row = (await slashItems('')).find((item) => item.title === 'Insert template content…')
    await act(async () => {
      row.onItemClick()
    })
    fireEvent.click(await screen.findByText('Weekly Review'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Apply Template/i }))
    })

    await waitFor(() =>
      expect(contentAreaMocks.insertTemplateBlocks).toHaveBeenCalledWith(
        expect.objectContaining({ content: 'Wins', referenceBlockId: 'url-block' })
      )
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('closes the picker without inserting when it is dismissed', async () => {
    render(<ContentArea noteId="note-1" />)
    await waitFor(() => expect(contentAreaMocks.templatesService.list).toHaveBeenCalled())

    const row = (await slashItems('')).find((item) => item.title === 'Insert template content…')
    await act(async () => {
      row.onItemClick()
    })
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: /Cancel/i }))
    })

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(contentAreaMocks.insertTemplateBlocks).not.toHaveBeenCalled()
  })

  it('reports a template that cannot be read, inserts nothing, and keeps the note intact', async () => {
    contentAreaMocks.templatesService.get.mockResolvedValue(null)
    render(<ContentArea noteId="note-1" />)
    await waitFor(async () => expect(await templateRowTitles('meeting')).toEqual(['Meeting Notes']))

    const [row] = await slashItems('meeting')
    await act(async () => {
      row.onItemClick()
    })

    await waitFor(() => expect(contentAreaMocks.toastError).toHaveBeenCalled())
    expect(contentAreaMocks.insertTemplateBlocks).not.toHaveBeenCalled()
  })

  it('reports a template whose body has nothing to insert', async () => {
    contentAreaMocks.insertTemplateBlocks.mockResolvedValue({ ok: false, reason: 'empty' })
    render(<ContentArea noteId="note-1" />)
    await waitFor(async () => expect(await templateRowTitles('meeting')).toEqual(['Meeting Notes']))

    const [row] = await slashItems('meeting')
    await act(async () => {
      row.onItemClick()
    })

    await waitFor(() => expect(contentAreaMocks.toastError).toHaveBeenCalled())
  })

  it('reports an insert that throws instead of leaving the caret in a half-applied note', async () => {
    contentAreaMocks.insertTemplateBlocks.mockRejectedValue(new Error('parse blew up'))
    render(<ContentArea noteId="note-1" />)
    await waitFor(async () => expect(await templateRowTitles('meeting')).toEqual(['Meeting Notes']))

    const [row] = await slashItems('meeting')
    await act(async () => {
      row.onItemClick()
    })

    await waitFor(() => expect(contentAreaMocks.toastError).toHaveBeenCalled())
  })

  it('opens the template picker at the caret when the note menu asks for it', async () => {
    const openTemplateInsert = { current: null } as React.RefObject<(() => void) | null>
    render(<ContentArea noteId="note-1" openTemplateInsertRef={openTemplateInsert} />)
    await waitFor(() => expect(openTemplateInsert.current).toBeTypeOf('function'))

    await act(async () => {
      openTemplateInsert.current?.()
    })

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(contentAreaMocks.editor.getTextCursorPosition).toHaveBeenCalled()
  })

  it('still opens the picker when the editor has no text cursor to read', async () => {
    // The menu is reachable without ever putting a caret in the body. With no
    // cursor, the last block anchors the insert instead of the call throwing.
    contentAreaMocks.editor.getTextCursorPosition.mockImplementation(() => {
      throw new Error('no text cursor')
    })
    const openTemplateInsert = { current: null } as React.RefObject<(() => void) | null>
    render(<ContentArea noteId="note-1" openTemplateInsertRef={openTemplateInsert} />)
    await waitFor(() => expect(openTemplateInsert.current).toBeTypeOf('function'))

    await act(async () => {
      openTemplateInsert.current?.()
    })

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  it('hides both template surfaces while the caret is in a table cell', async () => {
    // A template is a block insert, and a cell cannot hold one: it lands after
    // the whole table and takes the caret with it (#1640).
    contentAreaMocks.editor.transact = (run: (tr: unknown) => unknown) =>
      run({
        selection: {
          $from: {
            depth: 3,
            node: (depth: number) => ({
              type: { name: ['table', 'tableRow', 'tableCell'][depth - 1] }
            })
          }
        }
      })
    render(<ContentArea noteId="note-1" />)
    await waitFor(() => expect(contentAreaMocks.templatesService.list).toHaveBeenCalled())
    await act(async () => {
      await Promise.resolve()
    })

    const cold = await slashItems('')
    expect(cold.some((item) => item.title === 'Insert template content…')).toBe(false)
    await expect(slashItems('meeting')).resolves.toEqual([])
  })

  it('converts a standalone checkbox in the same change, without a debounce', async () => {
    contentAreaMocks.analyzeTaskIntents.mockReturnValueOnce({
      ...emptyIntents(new Set()),
      standaloneCandidate: { blockId: 'standalone' }
    })

    render(<ContentArea noteId="note-1" />)

    fireEvent.click(screen.getByText('change'))
    // The block is rewritten to a taskBlock synchronously, so the plain
    // checkbox never paints.
    expect(contentAreaMocks.editor.updateBlock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: 'taskBlock' })
    )

    await waitFor(() =>
      expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          // `#urgent` is a tag now, so it leaves the title and lands on the task.
          title: 'Standalone',
          tags: ['urgent'],
          linkedNoteIds: ['note-1']
        })
      )
    )
  })

  // A task is created from the line's text, and quick-add lifts its tokens off
  // that text. A `[[…]]` is not one of them in a note: dropping it from the
  // created title raced the follow-up rename and lost the link (#5294).
  it('keeps note links in the title of a converted checkbox', async () => {
    contentAreaMocks.blocks.get('standalone').content = [
      { type: 'text', text: 'Check up on [[Note A]] at [[Note B]] #urgent', styles: {} }
    ]
    contentAreaMocks.analyzeTaskIntents.mockReturnValueOnce({
      ...emptyIntents(new Set()),
      standaloneCandidate: { blockId: 'standalone' }
    })

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await waitFor(() =>
      expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Check up on [[Note A]] at [[Note B]]',
          tags: ['urgent']
        })
      )
    )
  })

  it('keeps note links in the title of a draft task', async () => {
    contentAreaMocks.analyzeTaskIntents.mockImplementation((_blocks, dismissed: Set<string>) => ({
      ...emptyIntents(new Set()),
      draftTaskBlock: dismissed.has('draft')
        ? null
        : { blockId: 'draft', title: 'Call [[Anna]] !high' }
    }))

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await waitFor(() =>
      expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Call [[Anna]]', priority: 3 })
      )
    )
  })

  // y-prosemirror renders the Y.Doc into the view while it mounts, before
  // BlockNoteView subscribes `onChange`, so the content a note opens with never
  // produces a change. An Obsidian Tasks line in a file written outside Memry
  // is exactly that content.
  it('converts a checkbox the note opened with, without waiting for a change', async () => {
    vi.useFakeTimers()
    contentAreaMocks.analyzeTaskIntents.mockReset().mockReturnValue({
      ...emptyIntents(new Set()),
      standaloneCandidate: { blockId: 'standalone' }
    })

    render(<ContentArea noteId="note-1" />)

    await act(async () => {
      vi.advanceTimersByTime(600)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Standalone', linkedNoteIds: ['note-1'] })
    )
  })

  it('imports an Obsidian Tasks checkbox into the task it describes', async () => {
    vi.useFakeTimers()
    contentAreaMocks.analyzeTaskIntents
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'obsidian-check' }
      })
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'obsidian-check' }
      })
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'obsidian-check' }
      })

    render(<ContentArea noteId="note-1" />)

    fireEvent.click(screen.getByText('change'))
    fireEvent.click(screen.getByText('change'))

    await act(async () => {
      vi.advanceTimersByTime(600)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Buy milk',
        priority: 3,
        dueDate: '2026-01-01',
        // The cancelled date has no column, so the whole line is kept.
        description: OBSIDIAN_LINE,
        tags: ['Errand']
      })
    )
    expect(contentAreaMocks.tasksService.complete).toHaveBeenCalledWith({
      id: 'created-task',
      // The plugin wrote a calendar date, so the instant is local midnight on it.
      completedAt: new Date(2026, 0, 7).toISOString(),
      // The note already holds the done line; a repeat must not roll again.
      recordOnly: true
    })
    // The plugin fields left the block, so the markdown line the `{task:<id>}`
    // suffix lands on is the description alone.
    expect(contentAreaMocks.blocks.get('obsidian-check').props.title).toBe('Buy milk #Errand')
  })

  it('creates a converted checkbox in the project the note belongs to (#2271)', async () => {
    // #given a note linked to a project that is not the inbox
    contentAreaMocks.tasksService.listProjects.mockResolvedValue({
      projects: [
        { id: 'project-1', name: 'Inbox', isDefault: true, isArchived: false },
        { id: 'project-2', name: 'Work', isDefault: false, isArchived: false }
      ]
    })
    contentAreaMocks.tasksService.listForItem.mockResolvedValue([{ id: 'project-2', name: 'Work' }])
    contentAreaMocks.getTaskSettings.mockResolvedValue({ defaultProjectId: 'project-1' })

    render(<ContentArea noteId="note-1" />)

    // #when a checklist line in it is converted to a task
    fireEvent.contextMenu(screen.getByText('checklist target'))

    // #then the note's project wins over the settings default and the inbox
    await waitFor(() => expect(contentAreaMocks.tasksService.create).toHaveBeenCalled())
    expect(contentAreaMocks.tasksService.listForItem).toHaveBeenCalledWith('note', 'note-1')
    expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project-2' })
    )
  })

  it('refuses a line the plugin needs intact, however the conversion is asked for', async () => {
    // The analyzer refuses this line, but the context menu reaches the
    // converter directly. Converting it drops the id another note's ⛔ names.
    render(<ContentArea noteId="note-1" />)

    fireEvent.contextMenu(screen.getByText('blocked checklist target'))
    await act(async () => {
      await Promise.resolve()
    })

    expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()
    expect(contentAreaMocks.blocks.get('blocked-check').type).toBe('checkListItem')
    expect(contentAreaMocks.blocks.get('blocked-check').content).toEqual([
      { type: 'text', text: BLOCKED_LINE, styles: {} }
    ])
    expect(contentAreaMocks.toastError).toHaveBeenCalled()
  })

  describe('with checklist conversion switched off', () => {
    beforeEach(async () => {
      const actual = await vi.importActual<typeof ScanTaskIntents>('./scan-task-intents')
      contentAreaMocks.analyzeTaskIntents.mockReset().mockImplementation(actual.analyzeTaskIntents)
      setDocument([contentAreaMocks.blocks.get('standalone')])
      contentAreaMocks.editorSettings = {
        isLoading: false,
        settings: { convertChecklistsToTasks: false }
      }
    })

    it('keeps a checklist item a checkbox, and converts it once the setting is on', async () => {
      render(<ContentArea noteId="note-1" />)
      fireEvent.click(screen.getByText('change'))
      await act(async () => {
        await Promise.resolve()
      })

      expect(contentAreaMocks.blocks.get('standalone').type).toBe('checkListItem')
      expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()

      act(() => {
        contentAreaMocks.editorSettings = {
          isLoading: false,
          settings: { convertChecklistsToTasks: true }
        }
        for (const listener of contentAreaMocks.editorSettingsListeners) listener()
      })

      await waitFor(() =>
        expect(contentAreaMocks.blocks.get('standalone').props.taskId).toBe('created-task')
      )
      expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Standalone', tags: ['urgent'] })
      )
    })

    it('does not convert before the setting is read', async () => {
      contentAreaMocks.editorSettings = {
        isLoading: true,
        settings: { convertChecklistsToTasks: true }
      }
      render(<ContentArea noteId="note-1" />)
      await act(async () => {
        await Promise.resolve()
      })

      expect(contentAreaMocks.blocks.get('standalone').type).toBe('checkListItem')
      expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()
    })

    it('still converts a checkbox by right-click', async () => {
      render(<ContentArea noteId="note-1" />)

      fireEvent.contextMenu(screen.getByText('checklist target'))

      await waitFor(() =>
        expect(contentAreaMocks.blocks.get('standalone').props.taskId).toBe('created-task')
      )
    })
  })

  // The template editor mounts this way (#2331): a checkbox in a template is
  // not a task, and a right-click must not mint one either.
  it('leaves a right-clicked checkbox alone in an editor that runs no side effects', async () => {
    render(<ContentArea runSideEffects={false} />)

    fireEvent.contextMenu(screen.getByText('checklist target'))
    await act(async () => {
      await Promise.resolve()
    })

    expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()
    expect(contentAreaMocks.blocks.get('standalone').type).toBe('checkListItem')
  })

  it('ticks the box for a line the plugin had already marked done', async () => {
    render(<ContentArea noteId="note-1" />)

    fireEvent.contextMenu(screen.getByText('obsidian checklist target'))
    await waitFor(() => expect(contentAreaMocks.tasksService.complete).toHaveBeenCalled())

    // `- [ ] Buy milk {task:id}` against a non-null completedAt is exactly what
    // the markdown reconciler undoes on the next save of the note.
    await waitFor(() =>
      expect(contentAreaMocks.blocks.get('obsidian-check').props.checked).toBe(true)
    )
  })

  it('keeps the block wired to its task when the completion call is rejected', async () => {
    contentAreaMocks.tasksService.complete.mockRejectedValue(new Error('rejected'))

    render(<ContentArea noteId="note-1" />)

    fireEvent.contextMenu(screen.getByText('obsidian checklist target'))
    await waitFor(() => expect(contentAreaMocks.tasksService.create).toHaveBeenCalled())

    // The row exists. A block left on `taskId: ''` renders a task nothing on
    // disk or in the database can ever find again.
    await waitFor(() =>
      expect(contentAreaMocks.blocks.get('obsidian-check').props.taskId).toBe('created-task')
    )
  })

  it('drops a tag longer than the task contract takes', async () => {
    render(<ContentArea noteId="note-1" />)

    fireEvent.contextMenu(screen.getByText('long tag checklist target'))
    await waitFor(() => expect(contentAreaMocks.tasksService.create).toHaveBeenCalled())

    const { tags } = contentAreaMocks.tasksService.create.mock.calls[0][0]
    // `TaskCreateSchema` caps a tag at 50 characters and the list at 20. An
    // over-long tag rejects the whole create, so the task never arrives.
    expect(tags).toEqual([])
  })

  it('lifts the plugin fields off a nested line as well as a top-level one', async () => {
    contentAreaMocks.analyzeTaskIntents.mockReturnValue({
      ...emptyIntents(new Set()),
      subtaskCandidate: { blockId: 'obsidian-sub', parentTaskId: 'parent-task' }
    })

    render(<ContentArea noteId="note-1" />)

    fireEvent.click(screen.getByText('change'))
    await waitFor(() => expect(contentAreaMocks.tasksService.create).toHaveBeenCalled())

    expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        parentId: 'parent-task',
        title: 'Book flight',
        priority: 3,
        dueDate: '2026-01-01',
        description: OBSIDIAN_SUB_LINE
      })
    )
    // Left on the block, the due date would be serialized behind Memry's
    // suffix, where the plugin's end-anchored regex can no longer see it.
    expect(contentAreaMocks.blocks.get('obsidian-sub').props.title).toBe('Book flight')
  })

  // #1907 — `convertCheckboxToTask` rewrites the checkbox to a `taskBlock`
  // with `taskId: ''` before the row exists. If the create never lands, the
  // block used to keep that shape forever: a task-looking row whose every
  // control early-returns on the empty id. A checkbox Memry has no row for
  // must stay a checkbox.
  it('reverts a checkbox to a checklist item when the task create fails', async () => {
    vi.useFakeTimers()
    const obsidian = createBlock('obsidian-line', {
      type: 'checkListItem',
      content: [{ type: 'text', text: 'Buy milk 2026-09-01', styles: {} }]
    })
    contentAreaMocks.tasksService.create.mockResolvedValue({
      success: false,
      error: 'Task not found'
    })
    // Twice: once for the onChange that schedules, once for the re-scan the
    // debounce timer runs before it converts.
    contentAreaMocks.analyzeTaskIntents
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'obsidian-line' }
      })
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'obsidian-line' }
      })

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await act(async () => {
      vi.advanceTimersByTime(600)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(contentAreaMocks.tasksService.create).toHaveBeenCalled()
    expect(obsidian.type).toBe('checkListItem')
    expect(obsidian.content).toEqual([{ type: 'text', text: 'Buy milk 2026-09-01', styles: {} }])
  })

  it('reverts a checkbox to a checklist item when there is no project to create into', async () => {
    vi.useFakeTimers()
    const obsidian = createBlock('obsidian-line', {
      type: 'checkListItem',
      content: [{ type: 'text', text: 'Buy milk', styles: {} }]
    })
    contentAreaMocks.tasksService.listProjects.mockResolvedValue({ projects: [] })
    // Twice: once for the onChange that schedules, once for the re-scan the
    // debounce timer runs before it converts.
    contentAreaMocks.analyzeTaskIntents
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'obsidian-line' }
      })
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'obsidian-line' }
      })

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await act(async () => {
      vi.advanceTimersByTime(600)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(contentAreaMocks.tasksService.listProjects).toHaveBeenCalled()
    expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()
    expect(obsidian.type).toBe('checkListItem')
    expect(obsidian.content).toEqual([{ type: 'text', text: 'Buy milk', styles: {} }])
  })

  it('reverts a checkbox to a checklist item when the project lookup rejects', async () => {
    vi.useFakeTimers()
    const obsidian = createBlock('obsidian-line', {
      type: 'checkListItem',
      content: [{ type: 'text', text: 'Buy milk', styles: {} }]
    })
    contentAreaMocks.tasksService.listProjects.mockRejectedValue(new Error('no vault open'))
    // Twice: once for the onChange that schedules, once for the re-scan the
    // debounce timer runs before it converts.
    contentAreaMocks.analyzeTaskIntents
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'obsidian-line' }
      })
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'obsidian-line' }
      })

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await act(async () => {
      vi.advanceTimersByTime(600)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(contentAreaMocks.tasksService.listProjects).toHaveBeenCalled()
    expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()
    expect(obsidian.type).toBe('checkListItem')
    expect(obsidian.content).toEqual([{ type: 'text', text: 'Buy milk', styles: {} }])
  })

  // The nested path carries the same #1907 rule. `convertCheckboxToSubtask`
  // also writes `taskId: ''` up front, so each of its three failure exits has
  // to put the checkbox back. Unlike the standalone path it is not debounced,
  // so these run on real timers.
  it('reverts a nested checkbox to a checklist item when the parent task is gone', async () => {
    const nested = createBlock('nested-line', {
      type: 'checkListItem',
      content: [{ type: 'text', text: 'Buy milk', styles: {} }]
    })
    contentAreaMocks.tasksService.get.mockResolvedValue(null)
    contentAreaMocks.analyzeTaskIntents
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        subtaskCandidate: { blockId: 'nested-line', parentTaskId: 'parent-task' }
      })
      .mockReturnValue(emptyIntents(new Set()))

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await waitFor(() =>
      expect(contentAreaMocks.tasksService.get).toHaveBeenCalledWith('parent-task')
    )
    expect(contentAreaMocks.editor.updateBlock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'nested-line' }),
      expect.objectContaining({ type: 'taskBlock' })
    )
    await waitFor(() => expect(nested.type).toBe('checkListItem'))
    expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()
    expect(nested.content).toEqual([{ type: 'text', text: 'Buy milk', styles: {} }])
  })

  it('reverts a nested checkbox to a checklist item when the subtask create fails', async () => {
    const nested = createBlock('nested-line', {
      type: 'checkListItem',
      content: [{ type: 'text', text: 'Buy milk', styles: {} }]
    })
    contentAreaMocks.tasksService.create.mockResolvedValue({
      success: false,
      error: 'Task not found'
    })
    contentAreaMocks.analyzeTaskIntents
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        subtaskCandidate: { blockId: 'nested-line', parentTaskId: 'parent-task' }
      })
      .mockReturnValue(emptyIntents(new Set()))

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await waitFor(() => expect(contentAreaMocks.tasksService.create).toHaveBeenCalled())
    expect(contentAreaMocks.editor.updateBlock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'nested-line' }),
      expect.objectContaining({ type: 'taskBlock' })
    )
    await waitFor(() => expect(nested.type).toBe('checkListItem'))
    expect(nested.content).toEqual([{ type: 'text', text: 'Buy milk', styles: {} }])
  })

  it('reverts a nested checkbox to a checklist item when the parent lookup rejects', async () => {
    const nested = createBlock('nested-line', {
      type: 'checkListItem',
      content: [{ type: 'text', text: 'Buy milk', styles: {} }]
    })
    contentAreaMocks.tasksService.get.mockRejectedValue(new Error('no vault open'))
    contentAreaMocks.analyzeTaskIntents
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        subtaskCandidate: { blockId: 'nested-line', parentTaskId: 'parent-task' }
      })
      .mockReturnValue(emptyIntents(new Set()))

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await waitFor(() =>
      expect(contentAreaMocks.tasksService.get).toHaveBeenCalledWith('parent-task')
    )
    await waitFor(() => expect(nested.type).toBe('checkListItem'))
    expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()
    expect(nested.content).toEqual([{ type: 'text', text: 'Buy milk', styles: {} }])
  })

  it('does not resurrect a checkbox the user deleted while the conversion was in flight', async () => {
    createBlock('nested-line', {
      type: 'checkListItem',
      content: [{ type: 'text', text: 'Buy milk', styles: {} }]
    })
    contentAreaMocks.tasksService.get.mockImplementation(async () => {
      contentAreaMocks.blocks.delete('nested-line')
      throw new Error('no vault open')
    })
    contentAreaMocks.analyzeTaskIntents
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        subtaskCandidate: { blockId: 'nested-line', parentTaskId: 'parent-task' }
      })
      .mockReturnValue(emptyIntents(new Set()))

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await waitFor(() =>
      expect(contentAreaMocks.tasksService.get).toHaveBeenCalledWith('parent-task')
    )
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(contentAreaMocks.editor.updateBlock).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: 'checkListItem' })
    )
  })

  // Defense in depth for the Tab race: the block picked up a `parentTaskId`
  // between the onChange that scheduled the conversion and the debounce
  // firing, so the row has to land in the parent's project, not the default.
  it('creates a raced standalone checkbox into its live parent task project', async () => {
    vi.useFakeTimers()
    createBlock('raced-line', {
      type: 'checkListItem',
      props: { checked: false, parentTaskId: 'parent-task' },
      content: [{ type: 'text', text: 'Buy milk', styles: {} }]
    })
    contentAreaMocks.tasksService.listProjects.mockResolvedValue({
      projects: [{ id: 'project-default', name: 'Inbox', isDefault: true }]
    })
    contentAreaMocks.tasksService.get.mockResolvedValue({
      id: 'parent-task',
      projectId: 'project-parent'
    })
    // Twice: once for the onChange that schedules, once for the re-scan the
    // debounce timer runs before it converts.
    contentAreaMocks.analyzeTaskIntents
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'raced-line' }
      })
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'raced-line' }
      })

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await act(async () => {
      vi.advanceTimersByTime(600)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(contentAreaMocks.tasksService.get).toHaveBeenCalledWith('parent-task')
    expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project-parent', parentId: 'parent-task' })
    )
  })

  // A failed parent lookup on the raced path is swallowed, not fatal: the row
  // still gets created, it just falls back to the default project. Losing the
  // project is better than leaving a `taskId: ''` block behind.
  it('still creates a raced standalone checkbox when the parent lookup rejects', async () => {
    vi.useFakeTimers()
    createBlock('raced-line', {
      type: 'checkListItem',
      props: { checked: false, parentTaskId: 'parent-task' },
      content: [{ type: 'text', text: 'Buy milk', styles: {} }]
    })
    contentAreaMocks.tasksService.listProjects.mockResolvedValue({
      projects: [{ id: 'project-default', name: 'Inbox', isDefault: true }]
    })
    contentAreaMocks.tasksService.get.mockRejectedValue(new Error('no vault open'))
    // Twice: once for the onChange that schedules, once for the re-scan the
    // debounce timer runs before it converts.
    contentAreaMocks.analyzeTaskIntents
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'raced-line' }
      })
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'raced-line' }
      })

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await act(async () => {
      vi.advanceTimersByTime(600)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project-default', parentId: 'parent-task' })
    )
  })

  // #2271 — the stranded `{task:}` lines in real vaults. The block is
  // rewritten to a `taskBlock` before the row exists, and an empty line has no
  // title to create from, so the create is refused and the block keeps
  // `taskId: ''` — a task-looking row whose every control is dead.
  it('leaves a checkbox with no text alone instead of converting it into an id-less task block', async () => {
    vi.useFakeTimers()
    const empty = createBlock('empty-line', {
      type: 'checkListItem',
      content: []
    })
    // The analyzer declines empty lines, so only a direct caller (the context
    // menu) reaches the converter with one. Mocked here as if it had.
    contentAreaMocks.analyzeTaskIntents
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'empty-line' }
      })
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'empty-line' }
      })

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await act(async () => {
      vi.advanceTimersByTime(600)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()
    expect(empty.type).toBe('checkListItem')
    // Not even transiently: the rewrite is what strands the block.
    expect(contentAreaMocks.editor.updateBlock).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: 'empty-line' }),
      expect.objectContaining({ type: 'taskBlock' })
    )
  })

  // Same stranding, one step later: the line has text, but quick-add eats all
  // of it. The block was already rewritten optimistically, so #1991's "leave
  // it as a checkbox" only holds if the checkbox is put back.
  it('restores the checkbox when the line is nothing but quick-add tokens', async () => {
    vi.useFakeTimers()
    const tokensOnly = createBlock('tokens-line', {
      type: 'checkListItem',
      content: [{ type: 'text', text: '#errand', styles: {} }]
    })
    contentAreaMocks.analyzeTaskIntents
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'tokens-line' }
      })
      .mockReturnValueOnce({
        ...emptyIntents(new Set()),
        standaloneCandidate: { blockId: 'tokens-line' }
      })

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await act(async () => {
      vi.advanceTimersByTime(600)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()
    expect(tokensOnly.type).toBe('checkListItem')
    expect(tokensOnly.content).toEqual([{ type: 'text', text: '#errand', styles: {} }])
  })

  // The draft path used to mark the block dismissed on the way in and never
  // take it back, so a draft that could not be created *yet* was never
  // created at all: the block in the report with an empty title and no id.
  it('retries a draft task once the projects it needs have loaded', async () => {
    contentAreaMocks.tasksService.listProjects.mockResolvedValueOnce({ projects: [] })
    contentAreaMocks.analyzeTaskIntents.mockImplementation(draftUnlessDismissed)

    render(<ContentArea noteId="note-1" />)

    fireEvent.click(screen.getByText('change'))
    await waitFor(() => expect(contentAreaMocks.tasksService.listProjects).toHaveBeenCalledTimes(1))
    expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('change'))
    await waitFor(() =>
      expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Draft title' })
      )
    )
    expect(contentAreaMocks.tasksService.create).toHaveBeenCalledTimes(1)
  })

  it('retries a draft task after the project lookup rejects', async () => {
    contentAreaMocks.tasksService.listProjects.mockRejectedValueOnce(new Error('no vault open'))
    contentAreaMocks.analyzeTaskIntents.mockImplementation(draftUnlessDismissed)

    render(<ContentArea noteId="note-1" />)

    fireEvent.click(screen.getByText('change'))
    await waitFor(() => expect(contentAreaMocks.tasksService.listProjects).toHaveBeenCalledTimes(1))
    expect(contentAreaMocks.tasksService.create).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('change'))
    await waitFor(() => expect(contentAreaMocks.tasksService.create).toHaveBeenCalledTimes(1))
  })

  it('creates a draft task once even when onChange fires repeatedly', async () => {
    contentAreaMocks.analyzeTaskIntents.mockImplementation(draftUnlessDismissed)

    render(<ContentArea noteId="note-1" />)

    fireEvent.click(screen.getByText('change'))
    fireEvent.click(screen.getByText('change'))
    fireEvent.click(screen.getByText('change'))
    await waitFor(() => expect(contentAreaMocks.tasksService.create).toHaveBeenCalledTimes(1))

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(contentAreaMocks.tasksService.create).toHaveBeenCalledTimes(1)
  })

  // The renderer rewrites the block's title prop on a debounce while the user
  // types, and each write is another onChange. Keying de-duplication on the
  // title alone would let "Buy mil" and "Buy milk" mint two rows for one block.
  it('creates one row for a draft whose title changes while the create is in flight', async () => {
    let releaseProjects: (value: { projects: unknown[] }) => void = () => {}
    contentAreaMocks.tasksService.listProjects.mockReturnValueOnce(
      new Promise((resolve) => {
        releaseProjects = resolve
      })
    )
    const titles = ['Buy mil', 'Buy milk']
    let seen = 0
    contentAreaMocks.analyzeTaskIntents.mockImplementation(() => ({
      ...emptyIntents(new Set()),
      draftTaskBlock: {
        blockId: 'draft',
        title: titles[Math.min(seen++, titles.length - 1)]
      }
    }))

    render(<ContentArea noteId="note-1" />)

    fireEvent.click(screen.getByText('change'))
    fireEvent.click(screen.getByText('change'))

    await act(async () => {
      releaseProjects({ projects: [{ id: 'project-1', name: 'Inbox', isDefault: true }] })
      await Promise.resolve()
    })
    await waitFor(() => expect(contentAreaMocks.tasksService.create).toHaveBeenCalledTimes(1))

    // The second onChange saw a different title, so the attempt key alone would
    // have let it through; only the in-flight guard holds it back.
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(contentAreaMocks.tasksService.create).toHaveBeenCalledTimes(1)
    expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Buy mil' })
    )
  })

  // The row is tickable while the create is in flight (the draft controls are
  // live so a project picked early is not lost). Writing a hardcoded `checked`
  // back with the new id would clear that tick, and the markdown reconciler
  // would then un-complete the row it belongs to.
  it('keeps a tick made while the draft create was in flight', async () => {
    contentAreaMocks.analyzeTaskIntents.mockImplementation(draftUnlessDismissed)
    contentAreaMocks.tasksService.create.mockImplementation(async () => {
      const live = contentAreaMocks.blocks.get('draft')
      live.props = { ...live.props, checked: true }
      return { success: true, task: { id: 'created-task', title: 'Draft title' } }
    })

    render(<ContentArea noteId="note-1" />)
    fireEvent.click(screen.getByText('change'))

    await waitFor(() =>
      expect(contentAreaMocks.blocks.get('draft').props.taskId).toBe('created-task')
    )
    expect(contentAreaMocks.blocks.get('draft').props.checked).toBe(true)
  })

  it('focuses the previous task title instead of letting Backspace delete task blocks', () => {
    render(<ContentArea noteId="note-1" />)

    const taskTitle = screen.getByText('task title')
    const clickSpy = vi.spyOn(taskTitle, 'click')
    contentAreaMocks.editor.getTextCursorPosition.mockReturnValueOnce({
      block: contentAreaMocks.blocks.get('para')
    })
    fireEvent.keyDown(screen.getByRole('application'), { key: 'Backspace' })

    expect(clickSpy).toHaveBeenCalledTimes(1)
  })

  // "Move to" removes the block here only once the target took it: a refused move keeps it.
  async function moveParaToNote2(): Promise<void> {
    render(<ContentArea noteId="note-1" />)
    await waitFor(() => expect(contentAreaMocks.requestBlockMove).not.toBeNull())
    act(() => contentAreaMocks.requestBlockMove?.('para'))
    fireEvent.click(await screen.findByRole('button', { name: 'move to note-2' }))
    await waitFor(() => expect(contentAreaMocks.notesService.appendBlocks).toHaveBeenCalled())
    expect(contentAreaMocks.notesService.appendBlocks.mock.calls[0][0]).toMatchObject({
      sourceNoteId: 'note-1',
      targetNoteId: 'note-2'
    })
  }

  it('keeps the block when the target refuses the move', async () => {
    contentAreaMocks.notesService.appendBlocks.mockResolvedValue({
      success: false,
      error: 'the note changed while it was being edited; try again'
    })
    await moveParaToNote2()

    await waitFor(() =>
      expect(contentAreaMocks.toastError).toHaveBeenCalledWith(
        'the note changed while it was being edited; try again'
      )
    )
    expect(contentAreaMocks.editor.removeBlocks).not.toHaveBeenCalled()
  })

  it('tells the user in their language when the target never took its file', async () => {
    contentAreaMocks.notesService.appendBlocks.mockResolvedValue({
      success: false,
      error: "the target note's file is too large or holds text the app cannot take in",
      errorCode: 'target_not_taken'
    })
    await moveParaToNote2()

    await waitFor(() =>
      expect(contentAreaMocks.toastError).toHaveBeenCalledWith(
        "This note is too large or has text the app can't take in, so the blocks stayed where they were."
      )
    )
    expect(contentAreaMocks.editor.removeBlocks).not.toHaveBeenCalled()
  })

  it('removes the block once the target took it', async () => {
    contentAreaMocks.notesService.appendBlocks.mockResolvedValue({
      success: true,
      targetPath: 'Target.md'
    })
    await moveParaToNote2()

    await waitFor(() =>
      expect(contentAreaMocks.editor.removeBlocks).toHaveBeenCalledWith([
        contentAreaMocks.blocks.get('para')
      ])
    )
    expect(contentAreaMocks.toastError).not.toHaveBeenCalled()
  })

  it('resolves projects from query cache during checkbox conversion without subscribing to TasksContext', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(taskKeys.projects(), [
      {
        id: 'cached-project',
        name: 'Cached Project',
        description: '',
        icon: 'folder',
        color: '#3b82f6',
        statuses: [],
        isDefault: true,
        isArchived: false,
        createdAt: new Date(1),
        taskCount: 0
      }
    ])
    vi.mocked(useTasksOptional).mockClear()
    contentAreaMocks.tasksService.listProjects.mockClear()

    render(
      <QueryClientProvider client={queryClient}>
        <ContentArea noteId="note-1" initialContent="- [ ] cached checklist" />
      </QueryClientProvider>
    )

    // ContentArea must not subscribe to TasksContext on render.
    expect(useTasksOptional).not.toHaveBeenCalled()

    fireEvent.contextMenu(screen.getByText('checklist target'))
    await waitFor(() =>
      expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'cached-project'
        })
      )
    )
    expect(contentAreaMocks.tasksService.listProjects).not.toHaveBeenCalled()
  })

  it('falls back to tasksService.listProjects when project cache is empty', async () => {
    const queryClient = new QueryClient()
    contentAreaMocks.tasksService.listProjects.mockClear()

    render(
      <QueryClientProvider client={queryClient}>
        <ContentArea noteId="note-1" initialContent="- [ ] uncached checklist" />
      </QueryClientProvider>
    )

    fireEvent.contextMenu(screen.getByText('checklist target'))
    await waitFor(() =>
      expect(contentAreaMocks.tasksService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'project-1'
        })
      )
    )
    expect(contentAreaMocks.tasksService.listProjects).toHaveBeenCalledTimes(1)
  })
})
