/**
 * One result row in the canvas "Add card" picker.
 *
 * The picker is a placement surface, so a row has to answer "which entity is
 * this?" at a glance. It borrows the vocabulary the user already learned
 * elsewhere: the note's own icon as the sidebar shows it, the task's
 * check/circle plus priority and due date as the task list shows them, and the
 * event's clock as the calendar card shows it (canvas-card-summary.tsx).
 */

import React from 'react'
import { CalendarClock, CheckCircle, Circle, Crop, FileText, MessageCircle } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { priorityConfig } from '@/data/task-model'
import { DB_PRIORITY_MAP } from '@/components/note/content-area/task-block/task-block-utils'
import { PDF_HIGHLIGHT_PALETTE } from '@/components/pdf-annotations/palette'
import { shortCitationTitle } from '@/components/pdf-annotations/pdf-highlight-block-codec'
import { formatEventTime } from './canvas-cards'
import { formatDueDate, formatShortDate, type AddCardCandidate } from './canvas-add-card'
import { FileKindIcon, fileFolder } from './canvas-reference-card'

/** A metadata chip: never wider than its content, never wrapping mid-word. */
function Meta({
  children,
  style
}: {
  children: React.ReactNode
  style?: React.CSSProperties
}): React.JSX.Element {
  return (
    <span className="flex shrink-0 items-center gap-1 whitespace-nowrap" style={style}>
      {children}
    </span>
  )
}

function RowIcon({ candidate }: { candidate: AddCardCandidate }): React.JSX.Element {
  const { detail } = candidate

  if (detail.type === 'note') {
    return detail.emoji ? (
      <NoteIconDisplay
        value={detail.emoji}
        badge
        iconColor={detail.iconColor}
        badgeClassName="size-5 rounded-[6px] text-[12px]"
      />
    ) : (
      <FileText className="size-4 shrink-0 text-text-tertiary" aria-hidden="true" />
    )
  }

  if (detail.type === 'task') {
    return detail.completed ? (
      <CheckCircle className="size-4 shrink-0 text-primary" aria-hidden="true" />
    ) : (
      <Circle className="size-4 shrink-0 text-text-tertiary" aria-hidden="true" />
    )
  }

  if (detail.type === 'file') {
    return <FileKindIcon fileType={detail.fileType} className="size-4" />
  }

  if (detail.type === 'project') {
    return (
      <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
        <span className="size-2.5 rounded-full" style={{ backgroundColor: detail.color }} />
      </span>
    )
  }

  if (detail.type === 'pdf_highlight') {
    const swatch =
      PDF_HIGHLIGHT_PALETTE[detail.color]?.swatch ?? PDF_HIGHLIGHT_PALETTE.yellow.swatch
    return (
      <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
        {detail.kind === 'area' ? (
          <Crop className="size-3.5 text-text-tertiary" />
        ) : (
          <span
            className="size-2.5 rounded-full border border-black/15"
            style={{ backgroundColor: swatch }}
          />
        )}
      </span>
    )
  }

  return <CalendarClock className="size-4 shrink-0 text-text-tertiary" aria-hidden="true" />
}

function TaskRowMeta({
  detail,
  createdLabel
}: {
  detail: Extract<AddCardCandidate['detail'], { type: 'task' }>
  createdLabel: (date: string) => string
}): React.JSX.Element {
  const priority = DB_PRIORITY_MAP[detail.priority] ?? 'none'
  const due = formatDueDate(detail.dueDate)
  const created = formatShortDate(detail.createdAt)
  return (
    <div className="flex items-center gap-2 text-xs text-text-tertiary">
      <Meta>
        <span
          className="inline-block size-2 rounded-full"
          style={{ backgroundColor: detail.projectColor }}
          aria-hidden="true"
        />
        <span className="max-w-32 truncate">{detail.projectName}</span>
      </Meta>
      {detail.statusName ? <Meta>{detail.statusName}</Meta> : null}
      {priority !== 'none' ? (
        <Meta style={{ color: priorityConfig[priority].color ?? undefined }}>
          {priorityConfig[priority].label}
        </Meta>
      ) : null}
      {due ? <Meta>{due}</Meta> : null}
      {created ? <Meta>{createdLabel(created)}</Meta> : null}
    </div>
  )
}

function RowMeta({
  candidate,
  createdLabel,
  allDayLabel,
  pageLabel
}: {
  candidate: AddCardCandidate
  createdLabel: (date: string) => string
  allDayLabel: string
  pageLabel: (page: number) => string
}): React.JSX.Element | null {
  const { detail } = candidate

  if (detail.type === 'note') {
    const created = formatShortDate(detail.createdAt)
    return (
      <div className="flex items-center gap-2 text-xs text-text-tertiary">
        <span className="truncate">{detail.path}</span>
        {created ? <Meta>{createdLabel(created)}</Meta> : null}
      </div>
    )
  }

  if (detail.type === 'task') {
    return <TaskRowMeta detail={detail} createdLabel={createdLabel} />
  }

  if (detail.type === 'file') {
    return (
      <div className="flex items-center gap-2 text-xs text-text-tertiary">
        <span className="truncate">{fileFolder(detail.path) || detail.path}</span>
      </div>
    )
  }

  if (detail.type === 'project') {
    return detail.taskCount > 0 ? (
      <div className="flex items-center gap-2 text-xs text-text-tertiary">
        <Meta>
          <span className="tabular-nums">
            {detail.completedCount}/{detail.taskCount}
          </span>
        </Meta>
      </div>
    ) : null
  }

  if (detail.type === 'pdf_highlight') {
    const hasComment = Boolean(detail.comment && detail.comment.trim().length > 0)
    return (
      <div className="flex items-center gap-2 text-xs text-text-tertiary">
        <span className="truncate">{shortCitationTitle(detail.sourceFilename)}</span>
        <Meta>
          <span className="tabular-nums">{pageLabel(detail.page)}</span>
        </Meta>
        {hasComment ? (
          <Meta>
            <MessageCircle className="size-3" aria-hidden="true" />
          </Meta>
        ) : null}
      </div>
    )
  }

  return (
    <div className="flex items-center gap-2 text-xs text-text-tertiary">
      <Meta>{formatEventTime(detail.startAt, detail.isAllDay, allDayLabel)}</Meta>
    </div>
  )
}

export interface CanvasAddCardRowProps {
  candidate: AddCardCandidate
  /** Renders "Created {date}" — passed in so this file stays i18n-hook-free. */
  createdLabel: (date: string) => string
  allDayLabel: string
  pageLabel: (page: number) => string
  onCanvasLabel: string
}

export function CanvasAddCardRow({
  candidate,
  createdLabel,
  allDayLabel,
  pageLabel,
  onCanvasLabel
}: CanvasAddCardRowProps): React.JSX.Element {
  const isCompletedTask = candidate.detail.type === 'task' && candidate.detail.completed

  return (
    <>
      <span className="mt-0.5 flex shrink-0 items-start">
        <RowIcon candidate={candidate} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            'truncate text-sm font-medium',
            isCompletedTask ? 'text-text-tertiary line-through' : 'text-foreground'
          )}
        >
          {candidate.title}
        </span>
        <RowMeta
          candidate={candidate}
          createdLabel={createdLabel}
          allDayLabel={allDayLabel}
          pageLabel={pageLabel}
        />
      </span>
      {candidate.onCanvas ? (
        <span className="mt-0.5 shrink-0 rounded-full border border-border px-1.5 py-0.5 text-[10px] text-text-tertiary">
          {onCanvasLabel}
        </span>
      ) : null}
    </>
  )
}
