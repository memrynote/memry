import { foldTag } from '@memry/shared/tag-fold'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { useCallback, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import { useAnchoredPopoverPosition } from './popover-position'
import { CALENDAR_CARD_CLASS, isModEnter } from './calendar-card'
import { CalendarTaskPopoverHeader } from './calendar-task-popover-header'
import { CalendarTaskPopoverMeta } from './calendar-task-popover-meta'
import { CalendarTaskPopoverSubtasks } from './calendar-task-popover-subtasks'
import {
  CalendarTaskPopoverActionBar,
  CalendarTaskPopoverMenu,
  CalendarTaskPopoverMoveRow
} from './calendar-task-popover-actions'
import { useTask } from '@/hooks/use-task'
import { openTaskInTasksTab } from '@/components/tasks/task-detail-host'
import { useSubtasks } from '@/hooks/use-subtasks'
import { useProject } from '@/hooks/use-project'
import { useNoteTagsQuery } from '@/hooks/use-notes-query'
import { useTabActions } from '@/contexts/tabs'
import { useTasksOptional } from '@/contexts/tasks'
import { useSidebarNavigation } from '@/hooks/use-sidebar-navigation'
import { tasksService } from '@/services/tasks-service'
import { createLogger } from '@/lib/logger'
import { formatDateKey } from '@/lib/task-utils'
import { extractErrorMessage } from '@/lib/ipc-error'
import type { SnoozeTarget } from '@/lib/snooze-options'
import type { AnchorRect } from './types'
import type { RepeatConfig } from '@/services/tasks-service'
import { notesService } from '@/services/notes-service'

const log = createLogger('CalendarTaskPopover')

const TASK_POPOVER_WIDTH = 320

export interface CalendarTaskPopoverProps {
  taskId: string
  anchorRect: AnchorRect
  /**
   * Local day ('YYYY-MM-DD') of a future occurrence of this repeating task.
   * The popover then shows that day, and only the time can be edited: it is
   * written to the series task.
   */
  occurrenceDate?: string | null
  onDismiss: () => void
}

export function CalendarTaskPopover({
  taskId,
  anchorRect,
  occurrenceDate = null,
  onDismiss
}: CalendarTaskPopoverProps): React.JSX.Element | null {
  const { data: task } = useTask(taskId)
  const { data: subtasks = [] } = useSubtasks(taskId)
  const { data: project } = useProject(task?.projectId ?? null)
  const { data: parentTask } = useTask(task?.parentId ?? null)
  const { tags: allTags } = useNoteTagsQuery({ enabled: (task?.tags?.length ?? 0) > 0 })
  const tasksContext = useTasksOptional()
  const { openTab } = useTabActions()
  const { openSidebarItem } = useSidebarNavigation()
  const { t } = useT('calendar')
  const { t: tCommon } = useT('common')
  const position = useAnchoredPopoverPosition(anchorRect, {
    width: TASK_POPOVER_WIDTH,
    estimatedHeight: 340
  })
  const contentRef = useRef<HTMLDivElement | null>(null)
  const positionRef = position.ref
  const setContentRef = useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node
      positionRef(node)
    },
    [positionRef]
  )

  const isCompleted = !!task?.completedAt
  const taskProject = useMemo(
    () => tasksContext?.projects.find((p) => p.id === task?.projectId) ?? null,
    [tasksContext?.projects, task?.projectId]
  )
  const tagColorMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const tag of allTags) {
      map.set(normalizeTagName(tag.tag), tag.color || '')
    }
    return map
  }, [allTags])
  const taskTags = useMemo(
    () =>
      (task?.tags ?? []).map((tagName) => {
        const normalizedName = normalizeTagName(tagName)
        const name = tagName.replace(/^#/, '')
        return {
          id: tagName,
          name,
          color: tagColorMap.get(normalizedName) ?? ''
        }
      }),
    [task?.tags, tagColorMap]
  )

  const handleToggleSubtask = useCallback(
    (subtaskId: string): void => {
      const sub = subtasks.find((s) => s.id === subtaskId)
      if (!sub) return
      const promise = sub.completedAt
        ? tasksService.uncomplete(subtaskId)
        : tasksService.complete({ id: subtaskId })
      promise
        .then((result) => landed(result, t('task-popover.errors.could-not-save')))
        .catch((err: unknown) => {
          const message = extractErrorMessage(err, t('task-popover.errors.could-not-save'))
          log.error('subtask toggle failed:', message)
          toast.error(message)
        })
    },
    [subtasks, t]
  )

  const handleSnooze = useCallback(
    (target: SnoozeTarget): void => {
      if (!task) return
      tasksService
        .update({ id: task.id, dueDate: target.dueDate, dueTime: target.dueTime })
        .then((result) => {
          if (landed(result, t('task-popover.errors.could-not-reschedule'))) onDismiss()
        })
        .catch((err: unknown) => {
          const message = extractErrorMessage(err, t('task-popover.errors.could-not-reschedule'))
          log.error('snooze failed:', message)
          toast.error(message)
        })
    },
    [task, onDismiss, t]
  )

  const handleToggleComplete = useCallback((): void => {
    if (!task) return
    const currentTaskId = task.id
    if (task.completedAt) {
      tasksService
        .uncomplete(currentTaskId)
        .then((result) => landed(result, t('task-popover.errors.could-not-save')))
        .catch((err: unknown) => {
          toast.error(extractErrorMessage(err, t('task-popover.errors.could-not-save')))
        })
      return
    }
    tasksService
      .complete({ id: currentTaskId })
      .then((result) => {
        if (!landed(result, t('task-popover.errors.could-not-save'))) return
        onDismiss()
        toast(t('chip.task-completed'), {
          action: {
            label: tCommon('action.undo'),
            onClick: () => {
              tasksService
                .uncomplete(currentTaskId)
                .then((undo) => landed(undo, t('task-popover.errors.could-not-save')))
                .catch((err: unknown) => {
                  const message = extractErrorMessage(err, t('task-popover.errors.could-not-save'))
                  log.error('undo complete failed:', message)
                  toast.error(message)
                })
            }
          }
        })
      })
      .catch((err: unknown) => {
        toast.error(extractErrorMessage(err, t('task-popover.errors.could-not-save')))
      })
  }, [task, onDismiss, t, tCommon])

  const handleRemoveDueDate = useCallback((): void => {
    if (!task) return
    tasksService
      .update({ id: task.id, dueDate: null, dueTime: null })
      .then((result) => {
        if (landed(result, t('task-popover.errors.could-not-remove-due-date'))) onDismiss()
      })
      .catch((err: unknown) => {
        const message = extractErrorMessage(err, t('task-popover.errors.could-not-remove-due-date'))
        log.error('remove due date failed:', message)
        toast.error(message)
      })
  }, [task, onDismiss, t])

  const handleDueChange = useCallback(
    (patch: { dueDate: string } | { dueTime: string | null }): void => {
      if (!task) return
      const fallback = t('task-popover.errors.could-not-reschedule')
      tasksService
        .update({ id: task.id, ...patch })
        .then((result) => landed(result, fallback))
        .catch((err: unknown) => {
          const message = extractErrorMessage(err, fallback)
          log.error('due change failed:', message)
          toast.error(message)
        })
    },
    [task, t]
  )

  const handleOpenTask = useCallback(() => {
    if (!task) return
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
        selectedProjectId: task.projectId,
        activeInternalTab: 'all',
        activeTab: 'all'
      }
    })
    onDismiss()
  }, [openTab, taskId, task, onDismiss])

  const handleOpenSourceNote = useCallback((): void => {
    if (!task?.sourceNoteId) return
    notesService
      .get(task.sourceNoteId)
      .then((note) => {
        if (!note) return
        openTab({
          type: 'note',
          title: note.title ?? note.path,
          icon: 'FileText',
          path: note.path,
          entityId: note.id,
          isPinned: false,
          isModified: false,
          isPreview: false,
          isDeleted: false
        })
        onDismiss()
      })
      .catch((err: unknown) => {
        const message = extractErrorMessage(err, t('task-popover.errors.could-not-open-note'))
        log.error('open source note failed:', message)
        toast.error(message)
      })
  }, [task, openTab, onDismiss, t])

  const handleTagClick = useCallback(
    (tag: { name: string; color: string }): void => {
      openSidebarItem({
        type: 'tag',
        title: tag.name,
        path: '/tags/' + tag.name,
        entityId: tag.name,
        color: tag.color
      })
    },
    [openSidebarItem]
  )

  const handlePickDateTime = useCallback(() => {
    // Custom date-time picker dialog is a follow-up PR. For now, route to the
    // existing TaskDetailDrawer where the user can change due date/time fully.
    if (task) {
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
          openTaskId: task.id,
          selectedProjectId: task.projectId,
          activeInternalTab: 'all',
          activeTab: 'all'
        }
      })
    }
    onDismiss()
  }, [task, openTab, onDismiss])

  if (!task) return null

  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) onDismiss()
      }}
      modal={false}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          data-testid="calendar-task-popover"
          aria-label={task.title}
          aria-describedby={undefined}
          tabIndex={-1}
          onOpenAutoFocus={(e) => {
            // Focus the card itself, not its first button, so ↵ and ⌘↵ reach the
            // card's own shortcuts instead of pressing whichever button got focus.
            e.preventDefault()
            contentRef.current?.focus()
          }}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return
            if (isModEnter(e)) {
              e.preventDefault()
              handleToggleComplete()
            } else if (e.key === 'Enter') {
              e.preventDefault()
              handleOpenTask()
            }
          }}
          onPointerDownOutside={(e) => {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- DOM event.target is typed EventTarget; handler only runs for element targets
            const target = e.target as HTMLElement | null
            if (target?.closest('[data-radix-popper-content-wrapper]')) {
              e.preventDefault()
            }
          }}
          onInteractOutside={(e) => {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- DOM event.target is typed EventTarget; handler only runs for element targets
            const target = e.target as HTMLElement | null
            if (target?.closest('[data-radix-popper-content-wrapper]')) {
              e.preventDefault()
            }
          }}
          ref={setContentRef}
          className={CALENDAR_CARD_CLASS}
          style={position.style}
        >
          {position.arrow}
          <DialogPrimitive.Title className="sr-only">
            {t('task-popover.title-fallback')}
          </DialogPrimitive.Title>
          <CalendarTaskPopoverHeader
            task={task}
            parentTitle={parentTask?.title ?? null}
            projectName={taskProject?.name ?? project?.name ?? ''}
            onOpenTask={handleOpenTask}
            onOpenParent={() => {
              openTaskInTasksTab(openTab, taskId, task.projectId, task.parentId)
              onDismiss()
            }}
            menu={
              <CalendarTaskPopoverMenu
                isCompleted={isCompleted}
                sourceNoteId={task.sourceNoteId}
                onOpenSourceNote={handleOpenSourceNote}
                onPickDateTime={handlePickDateTime}
                onRemoveDueDate={handleRemoveDueDate}
              />
            }
          />
          <CalendarTaskPopoverMeta
            task={occurrenceDate ? { ...task, dueDate: occurrenceDate } : task}
            statuses={taskProject?.statuses ?? []}
            tags={taskTags}
            repeatSummary={summarizeRepeat(task.repeatConfig, t)}
            description={task.description}
            isCompleted={isCompleted}
            onTagClick={handleTagClick}
            dueEditor={
              isCompleted
                ? undefined
                : {
                    timeOnly: occurrenceDate !== null,
                    onDateChange: (date) => handleDueChange({ dueDate: formatDateKey(date) }),
                    onTimeChange: (dueTime) => handleDueChange({ dueTime })
                  }
            }
          />
          <CalendarTaskPopoverSubtasks subtasks={subtasks} onToggleSubtask={handleToggleSubtask} />
          {!isCompleted && (
            <CalendarTaskPopoverMoveRow isAllDay={!task.dueTime} onSnooze={handleSnooze} />
          )}
          <CalendarTaskPopoverActionBar
            isCompleted={isCompleted}
            onToggleComplete={handleToggleComplete}
            onOpenTask={handleOpenTask}
          />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

/** A task write answers a refusal as `{ success: false, error }` and never rejects for it. */
function landed(result: { success: boolean; error?: string }, fallback: string): boolean {
  if (!result.success) toast.error(result.error ?? fallback)
  return result.success
}

function summarizeRepeat(cfg: RepeatConfig | null, t: (key: string) => string): string | null {
  if (!cfg) return null
  switch (cfg.frequency) {
    case 'daily':
      return t('task-popover.repeats-daily')
    case 'weekly':
      return t('task-popover.repeats-weekly')
    case 'monthly':
      return t('task-popover.repeats-monthly')
    case 'yearly':
      return t('task-popover.repeats-yearly')
    default:
      return t('task-popover.repeats')
  }
}

function normalizeTagName(tag: string): string {
  return foldTag(tag.replace(/^#/, ''))
}
