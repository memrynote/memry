import { useEffect, useRef, useState } from 'react'
import { useT } from '@memry/i18n/renderer'

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  CornerDownRight,
  Move,
  PanelRight,
  Plus,
  RotateCcw,
  Trash2,
  ZoomIn
} from '@/lib/icons'
import type { Task } from '@/data/task-model'
import { useSubtaskTree } from './subtask-tree-context'
import { useTaskExpansion } from './task-expansion-context'

interface TaskContextMenuProps {
  task: Task
  /** False for drag overlays, which are pictures of a row and take no input. */
  enabled?: boolean
  /** False where the row has no inline draft to open (kanban cards). */
  canDraft?: boolean
  /** The sibling drawn directly above, when the host knows it: "Indent" nests under it. */
  rowAbove?: Task
  children: React.ReactNode
}

/**
 * The right-click menu of a task row: every action on the task and its place
 * in the tree, each with the shortcut it also has, so neither has to be known
 * to find the other. Without a subtask tree provider the row has no menu.
 */
export const TaskRowMenu = ({
  task,
  enabled = true,
  canDraft = true,
  rowAbove,
  children
}: TaskContextMenuProps): React.JSX.Element => {
  const { t } = useT('tasks')
  const tree = useSubtaskTree()
  const expansion = useTaskExpansion()
  // An item that opens a modal dialog runs once the menu has unmounted. A dialog closed while
  // the menu still fades out leaves `body { pointer-events: none }` behind: Radix restores it
  // when the last modal layer unmounts, and a closing menu still counts as one but no longer
  // restores it. The whole window then ignores the mouse, the delete toast's Undo included.
  const afterClose = useRef<(() => void) | null>(null)
  if (!tree || !enabled) return <>{children}</>

  const isDone = task.completedAt !== null
  const hasChildren = task.subtaskIds.length > 0
  const grandparentId = task.parentId ? tree.parentOf(task.parentId) : null
  const canAdd = canDraft && tree.canAddUnder(task.id)
  const canIndent = rowAbove !== undefined && tree.canMoveUnder(task.id, rowAbove.id)

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="contents">{children}</div>
      </ContextMenuTrigger>
      <ContextMenuContent
        className="w-60"
        data-testid="task-context-menu"
        onCloseAutoFocus={(event) => {
          const run = afterClose.current
          afterClose.current = null
          if (!run) return
          event.preventDefault()
          run()
        }}
      >
        <ContextMenuItem onSelect={() => tree.openTask(task.id)}>
          <PanelRight />
          {t('subtaskTree.menu.open')}
          <ContextMenuShortcut>↵</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => tree.toggleComplete(task.id)}>
          {isDone ? <RotateCcw /> : <CheckCircle2 />}
          {isDone ? t('subtaskTree.menu.reopen') : t('subtaskTree.menu.complete')}
        </ContextMenuItem>

        <ContextMenuSeparator />

        {canAdd && (
          <ContextMenuItem
            onSelect={() => {
              expansion?.expand(task.id)
              tree.openDraft(task.id)
            }}
          >
            <Plus />
            {t('subtaskTree.addSubtask')}
          </ContextMenuItem>
        )}
        {hasChildren && (
          <ContextMenuItem onSelect={() => tree.zoomInto(task.id)}>
            <ZoomIn />
            {t('subtaskTree.menu.zoom')}
            <ContextMenuShortcut>⌘↵</ContextMenuShortcut>
          </ContextMenuItem>
        )}
        <ContextMenuItem onSelect={() => (afterClose.current = () => tree.openMoveUnder(task.id))}>
          <Move />
          {t('subtaskTree.menu.moveUnder')}
          <ContextMenuShortcut>⇧M</ContextMenuShortcut>
        </ContextMenuItem>
        {canIndent && rowAbove && (
          <ContextMenuItem
            onSelect={() => {
              expansion?.expand(rowAbove.id)
              tree.moveUnder(task.id, rowAbove.id)
            }}
          >
            <CornerDownRight />
            {t('subtaskTree.menu.indent', { title: rowAbove.title })}
          </ContextMenuItem>
        )}
        {task.parentId && grandparentId && (
          <ContextMenuItem onSelect={() => tree.moveUnder(task.id, grandparentId)}>
            <ArrowLeft />
            {t('subtaskTree.menu.outdent')}
          </ContextMenuItem>
        )}
        {task.parentId && (
          <ContextMenuItem onSelect={() => tree.moveUnder(task.id, null)}>
            <ArrowUp />
            {t('subtaskTree.menu.topLevel')}
          </ContextMenuItem>
        )}

        <ContextMenuSeparator />

        <ContextMenuItem
          variant="destructive"
          onSelect={() => (afterClose.current = () => tree.deleteTask(task.id))}
        >
          <Trash2 />
          {t('subtaskTree.menu.delete')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

interface TaskContextMenuPopoverProps {
  task: Task
  x: number
  y: number
  /** False where the card has no inline draft to open (kanban cards). */
  canDraft?: boolean
  rowAbove?: Task
  /** Opener element to restore focus to when closing without opening a modal dialog. */
  returnFocusTo?: HTMLElement | null
  onClose: () => void
}

/**
 * Shared pointer-anchored task menu mounted on demand (e.g., one per virtualized
 * Kanban column) instead of one eager Radix ContextMenu subtree per card.
 */
export const TaskContextMenuPopover = ({
  task,
  x,
  y,
  canDraft = true,
  rowAbove,
  returnFocusTo,
  onClose
}: TaskContextMenuPopoverProps): React.JSX.Element | null => {
  const { t } = useT('tasks')
  const tree = useSubtaskTree()
  const expansion = useTaskExpansion()
  const [open, setOpen] = useState(true)
  const afterClose = useRef<(() => void) | null>(null)
  const closedRef = useRef(false)

  useEffect(() => {
    if (open) return undefined
    const timer = window.setTimeout(() => {
      if (closedRef.current) return
      closedRef.current = true
      const run = afterClose.current
      afterClose.current = null
      if (run) {
        run()
      } else if (returnFocusTo?.isConnected) {
        returnFocusTo.focus()
      }
      onClose()
    }, 250)
    return () => window.clearTimeout(timer)
  }, [open, onClose, returnFocusTo])

  if (!tree) return null

  const isDone = task.completedAt !== null
  const hasChildren = task.subtaskIds.length > 0
  const grandparentId = task.parentId ? tree.parentOf(task.parentId) : null
  const canAdd = canDraft && tree.canAddUnder(task.id)
  const canIndent = rowAbove !== undefined && tree.canMoveUnder(task.id, rowAbove.id)

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setOpen(false)
      }}
    >
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden="true"
          className="fixed size-0 pointer-events-none"
          style={{ left: x, top: y }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={0}
        className="w-60"
        data-testid="task-context-menu"
        onContextMenu={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (closedRef.current) return
          closedRef.current = true
          const run = afterClose.current
          afterClose.current = null
          if (run) {
            run()
          } else if (returnFocusTo?.isConnected) {
            returnFocusTo.focus()
          }
          onClose()
        }}
      >
        <DropdownMenuItem onSelect={() => tree.openTask(task.id)}>
          <PanelRight />
          {t('subtaskTree.menu.open')}
          <DropdownMenuShortcut>↵</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => tree.toggleComplete(task.id)}>
          {isDone ? <RotateCcw /> : <CheckCircle2 />}
          {isDone ? t('subtaskTree.menu.reopen') : t('subtaskTree.menu.complete')}
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        {canAdd && (
          <DropdownMenuItem
            onSelect={() => {
              expansion?.expand(task.id)
              tree.openDraft(task.id)
            }}
          >
            <Plus />
            {t('subtaskTree.addSubtask')}
          </DropdownMenuItem>
        )}
        {hasChildren && (
          <DropdownMenuItem onSelect={() => tree.zoomInto(task.id)}>
            <ZoomIn />
            {t('subtaskTree.menu.zoom')}
            <DropdownMenuShortcut>⌘↵</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => (afterClose.current = () => tree.openMoveUnder(task.id))}>
          <Move />
          {t('subtaskTree.menu.moveUnder')}
          <DropdownMenuShortcut>⇧M</DropdownMenuShortcut>
        </DropdownMenuItem>
        {canIndent && rowAbove && (
          <DropdownMenuItem
            onSelect={() => {
              expansion?.expand(rowAbove.id)
              tree.moveUnder(task.id, rowAbove.id)
            }}
          >
            <CornerDownRight />
            {t('subtaskTree.menu.indent', { title: rowAbove.title })}
          </DropdownMenuItem>
        )}
        {task.parentId && grandparentId && (
          <DropdownMenuItem onSelect={() => tree.moveUnder(task.id, grandparentId)}>
            <ArrowLeft />
            {t('subtaskTree.menu.outdent')}
          </DropdownMenuItem>
        )}
        {task.parentId && (
          <DropdownMenuItem onSelect={() => tree.moveUnder(task.id, null)}>
            <ArrowUp />
            {t('subtaskTree.menu.topLevel')}
          </DropdownMenuItem>
        )}

        <DropdownMenuSeparator />

        <DropdownMenuItem
          variant="destructive"
          onSelect={() => (afterClose.current = () => tree.deleteTask(task.id))}
        >
          <Trash2 />
          {t('subtaskTree.menu.delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
