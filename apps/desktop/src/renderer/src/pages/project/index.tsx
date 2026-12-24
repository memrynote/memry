import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { getI18n } from 'react-i18next'
import { useT } from '@memry/i18n/renderer'
import { FolderKanban } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { TaskList } from '@/components/tasks/task-list'
import { ProjectModal } from '@/components/tasks/project-modal'
import { useTasksContext } from '@/contexts/tasks'
import { useTabActions } from '@/contexts/tabs'
import { useTabViewState } from '@/hooks/use-tab-view-state'
import { TabScrollPane } from '@/components/tab-scroll-pane'
import { useUndoableTaskActions } from '@/hooks/use-undoable-task-actions'
import { useUndoTracker } from '@/hooks'
import { getDefaultTodoStatus } from '@/lib/task-utils'
import { createDefaultTask, type Priority, type RepeatConfig } from '@/data/task-model'
import { openRelatedVaultItem } from '@/lib/open-related-vault-item'
import { notesService } from '@/services/notes-service'
import { tasksService } from '@/services/tasks-service'
import { extractErrorMessage, unwrapIpcResult } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { trackTelemetry } from '@/lib/telemetry'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import type { Project } from '@/data/tasks-data'
import type { ProjectLinkedEvent } from '@memry/contracts/tasks-api'
import { useProjectHub, type ProjectTabKey } from './use-project-hub'
import {
  DEFAULT_PROJECT_TAB,
  DEFAULT_RAIL_OPEN,
  PROJECT_RAIL_VISIBLE,
  PROJECT_SCROLL_KEYS,
  PROJECT_VIEW_STATE_KEYS,
  parseProjectTab,
  parseShowDone,
  parseRailOpen
} from './project-view-state'
import { ProjectTabBar } from './project-tab-bar'
import { ProjectRail } from './project-rail'
import { ProjectCaptureInput } from './project-capture-input'
import { OverviewTab } from './tabs/overview-tab'
import { AllTab, type AllTabSource } from './tabs/all-tab'
import { buildAllRows } from './all-rows'
import { ListTab } from './tabs/list-tab'
import type { HubHandlers } from './tabs/hub-handlers'
import { openLinkedEvent } from './open-linked-item'
import { useProjectCommands } from './use-project-commands'

const log = createLogger('ProjectHub')

interface ProjectPageProps {
  projectId?: string
  className?: string
}

export const ProjectPage = ({ projectId, className }: ProjectPageProps): React.JSX.Element => {
  const { t } = useT('tasks')
  const { tasks, projects, addTask, updateTask, deleteTask, updateProject } = useTasksContext()
  const { registerUndo, removeUndoEntry } = useUndoTracker()
  const { openTab } = useTabActions()

  const hub = useProjectHub(projectId)

  // page_viewed dedupes by tab TYPE, so switching between two project tabs is
  // invisible there; this counts each distinct project-hub open instead.
  useEffect(() => {
    if (!projectId) return
    void trackTelemetry('project_opened', { surface: 'projects', action: 'opened' })
  }, [projectId])
  const project = hub.project

  const [isEditing, setIsEditing] = useState(false)
  // Scroll-edge state for the page chrome, mirroring Inbox and Tasks. The tabs
  // own their scrollers, so this listens in the capture phase from the root.
  const [isScrolled, setIsScrolled] = useState(false)
  // Bumped to move focus into the capture input (the Tasks section's "+").
  const [captureFocusSignal, setCaptureFocusSignal] = useState(0)
  const [importSignal, setImportSignal] = useState(0)

  const undoable = useUndoableTaskActions({
    tasks,
    projects,
    addTask: (...args) => void addTask(...args),
    updateTask: (...args) => void updateTask(...args),
    deleteTask: (...args) => deleteTask(...args),
    registerUndo,
    removeUndoEntry
  })

  const handleScrollCapture = useCallback((event: React.UIEvent<HTMLElement>) => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    setIsScrolled(target.scrollTop > 0)
  }, [])

  // Same keys and same total readers as the ad-hoc `saveTabState` this replaces,
  // so project tabs persisted by older builds still restore. Keyed off the tab
  // this page is rendered IN, not the globally active tab, which is the wrong
  // one for the inactive pane of a split view.
  const [activeTabKey, goToTab] = useTabViewState<ProjectTabKey>({
    key: PROJECT_VIEW_STATE_KEYS.projectTab,
    defaultValue: DEFAULT_PROJECT_TAB,
    parse: parseProjectTab
  })
  const [railOpen, setRailOpen] = useTabViewState<boolean>({
    key: PROJECT_VIEW_STATE_KEYS.railOpen,
    defaultValue: DEFAULT_RAIL_OPEN,
    parse: parseRailOpen
  })

  // Whether the All tab also lists finished items. Lives here, not in the tab,
  // because the "..." menu in the tab bar owns the toggle.
  const [showDone, setShowDone] = useTabViewState<boolean>({
    key: PROJECT_VIEW_STATE_KEYS.allShowDone,
    defaultValue: false,
    parse: parseShowDone
  })

  const toggleRail = useCallback(() => setRailOpen((open) => !open), [setRailOpen])
  const openEditor = useCallback(() => setIsEditing(true), [])
  const focusCapture = useCallback(() => setCaptureFocusSignal((signal) => signal + 1), [])
  const openFilePicker = useCallback(() => setImportSignal((signal) => signal + 1), [])

  const handleOpenNote = useCallback(
    (noteId: string) => void openRelatedVaultItem(noteId, openTab),
    [openTab]
  )

  const handleOpenEvent = useCallback(
    (event: ProjectLinkedEvent) => openLinkedEvent(event, openTab, Date.now()),
    [openTab]
  )

  const handleNoteIconChange = useCallback(
    (noteId: string, icon: string | null) => {
      const failed = getI18n().getFixedT(null, 'notes')('phaseI.toasts.failedToUpdateIcon')
      void notesService
        .update({ id: noteId, emoji: icon, ...(icon === null ? { iconColor: null } : {}) })
        .then((result) => {
          unwrapIpcResult(result, failed)
          hub.refresh()
        })
        .catch((error: unknown) => {
          const message = extractErrorMessage(error, failed)
          log.error('Failed to set note icon', message)
          toast.error(message)
        })
    },
    [hub]
  )

  const handleNoteIconColorChange = useCallback(
    (noteId: string, iconColor: string | null) => {
      const failed = getI18n().getFixedT(null, 'notes')('phaseI.toasts.failedToUpdateIcon')
      void notesService
        .update({ id: noteId, iconColor })
        .then((result) => {
          unwrapIpcResult(result, failed)
          hub.refresh()
        })
        .catch((error: unknown) => {
          const message = extractErrorMessage(error, failed)
          log.error('Failed to set note icon color', message)
          toast.error(message)
        })
    },
    [hub]
  )

  const handleToggleComplete = useCallback(
    (taskId: string) => {
      const task = tasks.find((candidate) => candidate.id === taskId)
      if (!task || !project) return
      const status = project.statuses.find((candidate) => candidate.id === task.statusId)
      if (!status) return
      if (status.type === 'done') undoable.uncompleteTask(taskId)
      else undoable.completeTask(taskId)
    },
    [tasks, project, undoable]
  )

  const handleQuickAdd = useCallback(
    (
      title: string,
      // Widened rather than `CaptureBarParsed`: the task list's empty state
      // calls this with a title only.
      parsedData?: {
        dueDate: Date | null
        dueTime?: string | null
        priority: Priority
        projectId: string | null
        repeat?: RepeatConfig | null
        tags?: string[]
        linkedNoteIds?: string[]
      }
    ) => {
      if (!project) return
      const statusId = getDefaultTodoStatus(project)?.id || project.statuses[0]?.id
      if (!statusId) return
      const newTask = createDefaultTask(project.id, statusId, title, parsedData?.dueDate ?? null)
      if (parsedData?.priority) newTask.priority = parsedData.priority
      newTask.dueTime = parsedData?.dueTime ?? null
      if (parsedData?.repeat) {
        newTask.isRepeating = true
        newTask.repeatConfig = parsedData.repeat
      }
      newTask.tags = parsedData?.tags ?? []
      newTask.linkedNoteIds = parsedData?.linkedNoteIds ?? []
      void undoable.createTask(newTask)
    },
    [project, undoable]
  )

  const handleAddNote = useCallback(async (): Promise<void> => {
    if (!project) return
    try {
      const created = await notesService.create({
        title: t('projectHub.sections.newNoteTitle', { name: project.name })
      })
      if (!created.success || !created.note) throw new Error(created.error ?? 'no note returned')

      const linked = await tasksService.linkProjectItem({
        projectId: project.id,
        itemType: 'note',
        itemId: created.note.id
      })
      if (!linked.success) throw new Error(linked.error)

      hub.refresh()
      handleOpenNote(created.note.id)
    } catch (error) {
      log.error('Failed to add note to project', extractErrorMessage(error))
      toast.error(extractErrorMessage(error, t('projectHub.sections.newNoteError')))
    }
  }, [project, hub, handleOpenNote, t])

  // Archiving goes through the dedicated PROJECT_ARCHIVE IPC — the generic
  // updateProject path has no archived field in ProjectUpdateSchema, so routing
  // { isArchived: true } through it silently no-ops.
  const handleArchiveProject = useCallback(async (): Promise<void> => {
    if (!project) return
    try {
      const result = await tasksService.archiveProject(project.id)
      if (!result.success) throw new Error(result.error ?? 'Failed to archive project')
      void trackTelemetry('project_archived', {
        surface: 'tasks',
        action: 'archived',
        objectType: 'project',
        result: 'success'
      })
      toast.success(t('toasts.projectArchived'))
    } catch (error) {
      log.error('Failed to archive project', extractErrorMessage(error))
      trackRendererError('project_archive', error)
      toast.error(t('toasts.projectArchiveError'))
    }
  }, [project, t])

  // Tasks open where every other surface opens them: the Tasks tab with the
  // detail drawer already focused on that task (see calendar-task-popover and
  // tag-detail-view). The hub itself has no task editor to route to.
  const handleOpenTask = useCallback(
    (taskId: string) => {
      openTab({
        type: 'tasks',
        title: 'Tasks',
        icon: 'CheckSquare',
        path: '/tasks',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false,
        viewState: {
          openTaskId: taskId,
          selectedProjectId: projectId ?? null,
          activeInternalTab: 'all',
          activeTab: 'all'
        }
      })
    },
    [openTab, projectId]
  )

  // Creating an event lives in the Calendar, which owns the whole event editor.
  // The hub opens it on today with the create intent the Calendar already reads.
  const handleAddEvent = useCallback(() => {
    openTab({
      type: 'calendar',
      title: 'Calendar',
      icon: 'calendar',
      path: '/calendar',
      isPinned: false,
      isModified: false,
      isPreview: false,
      isDeleted: false,
      viewState: { createEventAt: Date.now() }
    })
  }, [openTab])

  const allSource = useMemo<AllTabSource | null>(
    () =>
      project
        ? {
            project,
            projectTasks: hub.rowTasks,
            allTasks: tasks,
            notes: hub.notes,
            events: hub.events
          }
        : null,
    [project, hub.rowTasks, tasks, hub.notes, hub.events]
  )

  // What the All tab lists by default, so its badge matches the rows under it.
  const tabCounts = useMemo(
    () => ({
      ...hub.counts,
      // oxlint-disable-next-line react/purity -- wall-clock read is intentional; recomputed only when memo inputs change
      all: allSource ? buildAllRows({ ...allSource, now: new Date(), showDone }).length : 0
    }),
    [hub.counts, allSource, showDone]
  )

  const handlers: HubHandlers = useMemo(
    () => ({
      onGoToTab: goToTab,
      onOpenTask: handleOpenTask,
      onStatusChange: (taskId, statusId) => undoable.updateTaskWithUndo(taskId, { statusId }),
      onPriorityChange: (taskId, priority) => void updateTask(taskId, { priority }),
      onOpenNote: handleOpenNote,
      onNoteIconChange: handleNoteIconChange,
      onNoteIconColorChange: handleNoteIconColorChange,
      onOpenFile: handleOpenNote,
      onOpenEvent: handleOpenEvent,
      onAddTask: focusCapture,
      onAddNote: () => void handleAddNote(),
      onAddFile: openFilePicker,
      onAddEvent: handleAddEvent
    }),
    [
      focusCapture,
      openFilePicker,
      goToTab,
      updateTask,
      handleOpenTask,
      undoable,
      handleOpenNote,
      handleNoteIconChange,
      handleNoteIconColorChange,
      handleOpenEvent,
      handleAddNote,
      handleAddEvent
    ]
  )

  useProjectCommands({
    hasProject: Boolean(projectId && project),
    canArchive: !project?.isDefault,
    openEditor,
    archive: handleArchiveProject,
    focusCapture,
    addNote: handleAddNote,
    openFilePicker,
    addEvent: handleAddEvent
  })

  if (!projectId || !project) {
    return (
      <div
        className={cn(
          'flex h-full flex-col items-center justify-center p-8 text-center',
          className
        )}
      >
        <FolderKanban className="mb-4 size-12 text-muted-foreground/50" aria-hidden="true" />
        <p className="mb-2 text-lg font-medium text-foreground">{t('projectHome.emptyTitle')}</p>
        <p className="text-sm text-muted-foreground">{t('projectHome.emptyBody')}</p>
      </div>
    )
  }

  return (
    <div
      className={cn('flex h-full min-h-0 flex-col', className)}
      onScrollCapture={handleScrollCapture}
    >
      {/*
        The page chrome, the same band Inbox and Tasks put above their content:
        translucent blur plus the scroll-edge shadow. The hub's header is two
        rows (capture, then tabs), so the band wraps both and the shadow lands
        under the block rather than between its rows.
      */}
      <div data-scrolled={isScrolled || undefined} className="page-chrome z-30 shrink-0">
        <ProjectCaptureInput
          project={project}
          projects={projects}
          onAddTask={handleQuickAdd}
          onChanged={hub.refresh}
          focusSignal={captureFocusSignal}
          importSignal={importSignal}
        />

        <ProjectTabBar
          active={activeTabKey}
          onChange={goToTab}
          counts={tabCounts}
          showDone={showDone}
          onShowDoneChange={setShowDone}
          railOpen={railOpen}
          onToggleRail={toggleRail}
          onEdit={openEditor}
          onArchive={() => void handleArchiveProject()}
          canArchive={!project?.isDefault}
        />
      </div>

      <div className="flex min-h-0 flex-1">
        {/*
          A flex column, NOT a scroll container: VirtualizedProjectTaskList sizes
          itself with `flex-1` and sets `contain: strict` on its scroller, so it
          takes no height from its content. Inside a plain block wrapper it
          collapses to zero and renders no rows at all. Tasks therefore scrolls
          itself; the other tabs get their own scroll wrapper below.
        */}
        <div className="flex min-w-0 flex-1 flex-col">
          {activeTabKey === 'overview' ? (
            <TabScrollPane scrollKey={PROJECT_SCROLL_KEYS.overview}>
              <OverviewTab project={project} hub={hub} handlers={handlers} />
            </TabScrollPane>
          ) : activeTabKey === 'all' ? (
            <TabScrollPane scrollKey={PROJECT_SCROLL_KEYS.all}>
              {allSource ? (
                <AllTab source={allSource} showDone={showDone} handlers={handlers} />
              ) : null}
            </TabScrollPane>
          ) : activeTabKey === 'tasks' ? (
            <TaskList
              tasks={hub.tasks}
              projects={projects}
              selectedId={project.id}
              selectedType="project"
              // The hub's own gutter, so tasks sit in the same column as the
              // overview's rows instead of running edge to edge.
              contentClassName="px-4 pb-6"
              onToggleComplete={handleToggleComplete}
              onUpdateTask={undoable.updateTaskWithUndo}
              onQuickAdd={handleQuickAdd}
              onTaskClick={handleOpenTask}
              onNoteClick={handleOpenNote}
            />
          ) : (
            // Re-keyed per kind so each list gets its OWN element: one shared
            // scroller would carry Notes' offset straight into Files, which is
            // the very thing the per-pane scroll keys exist to prevent.
            <TabScrollPane key={activeTabKey} scrollKey={PROJECT_SCROLL_KEYS[activeTabKey]}>
              <ListTab kind={activeTabKey} hub={hub} handlers={handlers} />
            </TabScrollPane>
          )}
        </div>

        {PROJECT_RAIL_VISIBLE && railOpen ? (
          <ProjectRail
            projectId={project.id}
            homeNoteId={hub.homeNoteId}
            onHomeNoteChange={(noteId) => {
              hub.setHomeNoteId(noteId)
              hub.refresh()
            }}
            pinnedNotes={hub.pinnedNotes}
            progress={hub.progress}
            createdAt={hub.createdAt}
            modifiedAt={hub.modifiedAt}
            counts={hub.counts}
            onOpenNote={handleOpenNote}
            onNoteIconChange={handleNoteIconChange}
            onNoteIconColorChange={handleNoteIconColorChange}
            onChanged={hub.refresh}
          />
        ) : null}
      </div>

      <ProjectModal
        isOpen={isEditing}
        onClose={() => setIsEditing(false)}
        onSave={(updated: Project) => {
          // updateProject rejects on failure (already logged + tracked there).
          // The modal has closed, so the toast is the only sign the edit was lost.
          updateProject(updated.id, updated).catch(() => {
            toast.error(t('toasts.projectSaveError'))
            hub.refresh()
          })
          setIsEditing(false)
        }}
        project={project}
      />
    </div>
  )
}

export default ProjectPage
