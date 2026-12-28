/**
 * Tab Content Component
 * Routes to the correct view based on tab type
 *
 * PERFORMANCE: Page components are memoized to prevent unnecessary remounting
 * when tab state changes. This is critical because:
 * 1. Pages have 15-30+ hooks that run on mount
 * 2. Without memoization, switching tabs causes full page remounts
 * 3. useMemo with tab.id key ensures content is cached per tab instance
 */

import React, { useCallback, useMemo } from 'react'
import type { Tab } from '@/contexts/tabs/types'
import { TabIdentityProvider } from '@/contexts/tabs/tab-identity'
import { useTabActions } from '@/contexts/tabs'
import { useTasksOptional } from '@/contexts/tasks'
import { useTaskUiStore } from '@/features/tasks/use-task-ui-store'
import { TabErrorBoundary } from '@/components/tabs/tab-error-boundary'
import { TaskDetailHost } from '@/components/tasks/task-detail-host'
import { cn } from '@/lib/utils'
import { DelayedSpinner } from '@/components/ui/spinner'
import { useT } from '@memry/i18n/renderer'
import { stringifyUnknown } from '@/lib/stringify-unknown'
import type { ViewScope } from '@memry/contracts/folder-view-api'
import { FOLDER_VIEW_STATE_KEYS, parseTagAndTags } from '@/pages/folder-view-state'

// =============================================================================
// LAZY PAGE COMPONENTS
// Module-level so each type keeps one stable component identity, and so no
// page's dependency tree lands in the entry chunk.
// =============================================================================

const pageLoaders = {
  home: async () => (await import('@/pages/home')).default,
  inbox: async () => (await import('@/pages/inbox')).InboxPage,
  calendar: async () => (await import('@/pages/calendar')).CalendarPage,
  journal: async () => (await import('@/pages/journal')).JournalPage,
  tasks: async () => (await import('@/pages/tasks')).TasksPage,
  note: async () => (await import('@/pages/note')).NotePage,
  file: async () => (await import('@/pages/file')).FilePage,
  folderView: async () => (await import('@/pages/folder-view')).FolderViewPage,
  templateEditor: async () => (await import('@/pages/template-editor')).TemplateEditorPage,
  graph: async () => (await import('@/components/graph/graph-page')).GraphPage,
  tagsHub: async () => (await import('@/pages/tags-hub')).TagsHubPage,
  agentConversation: async () =>
    (await import('@/agent-chat/agent-conversation-tab')).AgentConversationTab,
  canvas: async () => (await import('@/pages/canvas')).CanvasPage,
  virtualNote: async () => (await import('@/pages/virtual-note')).VirtualNotePage,
  project: async () => (await import('@/pages/project')).ProjectPage
} satisfies Record<string, () => Promise<unknown>>

/**
 * Start a page's chunk fetch before React reaches its lazy boundary, so a
 * restored tab's download overlaps vault open and tab restore instead of
 * queueing behind them. It resolves through the same module registry
 * `React.lazy` reads, so the render-time import is a cache hit, not a
 * second request.
 */
export const prefetchPageModule = (key: string): void => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an unknown key yields undefined and is skipped by the `if (loader)` check
  const loader = pageLoaders[key as keyof typeof pageLoaders]
  if (loader) void loader().catch(() => {})
}

const LazyInboxPage = React.lazy(async () => ({ default: await pageLoaders.inbox() }))
const LazyCalendarPage = React.lazy(async () => ({ default: await pageLoaders.calendar() }))
const LazyJournalPage = React.lazy(async () => ({ default: await pageLoaders.journal() }))
const LazyTasksPage = React.lazy(async () => ({ default: await pageLoaders.tasks() }))
const LazyNotePage = React.lazy(async () => ({ default: await pageLoaders.note() }))
const LazyFilePage = React.lazy(async () => ({ default: await pageLoaders.file() }))
const LazyFolderViewPage = React.lazy(async () => ({ default: await pageLoaders.folderView() }))
const LazyTemplateEditorPage = React.lazy(async () => ({
  default: await pageLoaders.templateEditor()
}))
const LazyGraphPage = React.lazy(async () => ({ default: await pageLoaders.graph() }))
const LazyTagsHubPage = React.lazy(async () => ({ default: await pageLoaders.tagsHub() }))
const LazyAgentConversationTab = React.lazy(async () => ({
  default: await pageLoaders.agentConversation()
}))
const LazyCanvasPage = React.lazy(async () => ({ default: await pageLoaders.canvas() }))
const LazyVirtualNotePage = React.lazy(async () => ({ default: await pageLoaders.virtualNote() }))
const LazyHomePage = React.lazy(async () => ({ default: await pageLoaders.home() }))
const LazyProjectPage = React.lazy(async () => ({ default: await pageLoaders.project() }))

type TasksTabType = 'tasks' | 'all-tasks' | 'today' | 'completed'

interface TasksTabContentProps {
  tabType: TasksTabType
  title: string
}

/**
 * Isolated subscriber for task tabs so non-task tabs (notes, calendar, inbox,
 * folder view, canvas, journal, graph, home) do not subscribe to `TasksContext`
 * or task selection state.
 */
const TasksTabContent = ({ tabType, title }: TasksTabContentProps): React.JSX.Element => {
  const { t: tPhaseF } = useT('common')
  const tasksContext = useTasksOptional()
  const { selectedTaskIds, setSelection, setSelectedTaskIds } = useTaskUiStore()

  if (!tasksContext) {
    return (
      <div className="h-full p-4 text-gray-500">
        <div className="text-lg font-medium mb-2">{title}</div>
        <p className="text-sm text-gray-400">
          {tPhaseF('phaseF.componentsSplitViewTabContent.taskscontextNotAvailable')}
        </p>
      </div>
    )
  }

  const selectionId = tabType === 'all-tasks' || tabType === 'tasks' ? 'all' : tabType

  return (
    <LazyTasksPage
      selectedId={selectionId}
      selectedType="view"
      tasks={tasksContext.tasks}
      projects={tasksContext.projects}
      onTasksChange={tasksContext.setTasks}
      onSelectionChange={setSelection}
      selectedTaskIds={selectedTaskIds}
      onSelectedTaskIdsChange={setSelectedTaskIds}
    />
  )
}

interface TabContentProps {
  /** Tab data */
  tab: Tab
  /** Group ID this tab belongs to */
  groupId: string
  /** Additional CSS classes */
  className?: string
}

/**
 * Renders the appropriate view for a tab type, and publishes the tab's identity
 * so the page inside can scope its own state (scroll offset, view state) to it.
 */
export const TabContent = React.memo(function TabContent({
  tab,
  groupId,
  className
}: TabContentProps): React.JSX.Element {
  const { t: tPhaseF } = useT('common')
  const { closeTab } = useTabActions()

  const handleCloseTab = useCallback((): void => {
    closeTab(tab.id, groupId)
  }, [closeTab, groupId, tab.id])

  // FolderViewPage's `useFolderView` keys its live-refresh subscriptions off
  // scope identity — memoized here (independent of the broader `content`
  // memo below, whose deps include `tasksContext` and can recompute more
  // often) so scope stays referentially stable across renders that don't
  // actually change the folder/tag.
  const folderScope = useMemo<ViewScope>(
    () => ({ kind: 'folder', path: tab.entityId ?? '' }),
    [tab.entityId]
  )
  // The ANDed tags a tag tab is narrowed by live in that tab's own view state
  // (see `FOLDER_VIEW_STATE_KEYS.tagAndTags`), so they survive a tab switch and
  // a session restore, and so two tabs on the same tag can narrow differently.
  // Read here — rather than inside the page — because the scope IS the query
  // key `useFolderView` subscribes on.
  const tagAndTags = parseTagAndTags(tab.viewState?.[FOLDER_VIEW_STATE_KEYS.tagAndTags])
  const tagAndTagsToken = tagAndTags?.join('\u0000') ?? ''
  const tagScope = useMemo<ViewScope>(
    () => ({
      kind: 'tag',
      tag: tab.entityId ?? '',
      // Omitted entirely when empty, so a plain single-tag tab produces the
      // exact scope object older builds produced.
      ...(tagAndTagsToken === '' ? {} : { andTags: tagAndTagsToken.split('\u0000') })
    }),
    [tab.entityId, tagAndTagsToken]
  )

  // PERFORMANCE: Memoize content based on tab identity to prevent remounting
  // Key insight: useMemo ensures React reuses the component instance when
  // only unrelated state changes (like other tabs being modified)
  const content = useMemo((): React.ReactNode => {
    switch (tab.type) {
      case 'home':
        return <LazyHomePage />

      case 'inbox':
        return <LazyInboxPage />

      case 'calendar':
        return <LazyCalendarPage />

      case 'project':
        return <LazyProjectPage projectId={tab.entityId} />

      case 'tasks':
      case 'all-tasks':
      case 'today':
      case 'completed':
        return <TasksTabContent tabType={tab.type} title={tab.title} />

      case 'note':
        return <LazyNotePage noteId={tab.entityId} />

      case 'file':
        return <LazyFilePage fileId={tab.entityId} />

      case 'folder':
        return <LazyFolderViewPage scope={folderScope} />

      case 'journal':
        return <LazyJournalPage />

      case 'search':
        return (
          <PlaceholderView
            title={tPhaseF('phaseF.componentsSplitViewTabContent.searchResults')}
            icon="search"
            subtitle={`Query: ${stringifyUnknown(tab.viewState?.query)}`}
          />
        )

      case 'template-editor':
        return <LazyTemplateEditorPage templateId={tab.entityId} tabId={tab.id} />

      case 'graph':
        return <LazyGraphPage onClose={handleCloseTab} />

      case 'tags':
        return <LazyTagsHubPage />

      case 'tag':
        // Renders the same folder-view page as `case 'folder'`, scoped to a
        // tag instead of a directory (Task 9 of the tag→folder-view
        // migration). `Tab` carries no `color` field (only `SidebarItem`
        // does, and it isn't threaded through `createTabFromSidebarItem`) —
        // the page falls back to a deterministic tag-name color via
        // `getTagColors` when none is given.
        return <LazyFolderViewPage scope={tagScope} />

      case 'agent-chat':
        return <LazyAgentConversationTab conversationId={tab.entityId} />

      case 'canvas':
        // Keyed by entity id: Excalidraw consumes initialData only at mount, so
        // switching between canvas tabs must remount the page. Without the key,
        // the reused editor keeps the previous canvas's scene and its persister
        // saves that scene under the NEW canvas id, overwriting it.
        return <LazyCanvasPage key={tab.entityId} canvasId={tab.entityId} />

      case 'virtual-note':
        return (
          <LazyVirtualNotePage
            title={tab.title}
            content={stringifyUnknown(tab.viewState?.content)}
            contentType={tab.viewState?.contentType === 'markdown' ? 'markdown' : 'html'}
          />
        )

      case 'collection':
        return (
          <PlaceholderView
            title={tab.title}
            icon="bookmark"
            subtitle={`Collection: ${tab.entityId}`}
          />
        )

      default:
        return (
          <div className="p-4 text-gray-500">
            {tPhaseF('phaseF.componentsSplitViewTabContent.unknownTabType')}
            {tab.type}
          </div>
        )
    }
    // Dependencies: tab identity fields only (task tabs subscribe inside TasksTabContent)
    // oxlint-disable-next-line react/exhaustive-deps
  }, [
    tab.id,
    tab.type,
    tab.entityId,
    tab.title,
    tab.viewState?.query,
    folderScope,
    tagScope,
    handleCloseTab
  ])

  return (
    // Layout only: pages own their scrolling (see `useTabScrollRestore`). The
    // overflow rules stay because a page that is not `h-full`/`overflow-hidden`
    // would otherwise spill out of the pane.
    <div
      className={cn('h-full overflow-y-auto overflow-x-hidden', className)}
      data-tab-content={tab.id}
    >
      <TabIdentityProvider tabId={tab.id} groupId={groupId} entityId={tab.entityId}>
        <TabErrorBoundary
          key={`${tab.id}:${tab.type}:${tab.entityId ?? ''}`}
          onCloseTab={handleCloseTab}
        >
          <TaskDetailHost>
            {/* Every page shares this wait. A cold chunk (the note editor is ~2.5 MB)
                can take long enough on a click to read as a dead pane; a prefetched
                one usually lands before the spinner's delay, so launch does not flash. */}
            <React.Suspense
              fallback={
                <div className="flex h-full items-center justify-center">
                  <DelayedSpinner className="size-4 text-muted-foreground" />
                </div>
              }
            >
              {content}
            </React.Suspense>
          </TaskDetailHost>
        </TabErrorBoundary>
      </TabIdentityProvider>
    </div>
  )
})

// =============================================================================
// PLACEHOLDER VIEW (for tab types not yet implemented)
// =============================================================================

interface PlaceholderViewProps {
  title: string
  icon: string
  subtitle?: string
}

const PlaceholderView = ({
  title,
  icon: _icon,
  subtitle
}: PlaceholderViewProps): React.JSX.Element => {
  return (
    <div className="h-full flex flex-col items-center justify-center text-text-tertiary p-8">
      <div className="text-6xl mb-4 opacity-30">📄</div>
      <h2 className="text-xl font-medium text-foreground mb-2">{title}</h2>
      {subtitle && <p className="text-sm text-text-tertiary">{subtitle}</p>}
    </div>
  )
}

export default TabContent
