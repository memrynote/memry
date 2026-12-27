import * as React from 'react'

import { cn } from '@/lib/utils'
import { Picker } from '@/components/ui/picker'
import type { Status } from '@/data/tasks-data'
import { resolveTaskStatus } from '@/lib/task-utils'
import { StatusIcon } from './status-icon'

const stopTriggerPropagation = (event: React.SyntheticEvent): void => {
  event.stopPropagation()
}

interface InlineStatusPopoverProps {
  statusId: string
  statuses: Status[]
  isCompleted: boolean
  /** The one write: completing or reopening on a status that crosses done is the host's. */
  onStatusChange: (statusId: string) => void
  disabled?: boolean
  size?: 'sm' | 'md' | 'lg'
  /** Controlled open state, for a host that opens the picker from the keyboard. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

export const InlineStatusPopover = ({
  statusId,
  statuses,
  isCompleted,
  onStatusChange,
  disabled = false,
  size = 'lg',
  open,
  onOpenChange
}: InlineStatusPopoverProps): React.JSX.Element => {
  const [internalOpen, setInternalOpen] = React.useState(false)
  const isControlled = open !== undefined
  const isOpen = isControlled ? open : internalOpen
  const triggerRef = React.useRef<HTMLButtonElement>(null)
  const wasOpenRef = React.useRef(false)
  const interactedOutsideRef = React.useRef(false)

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (!isControlled) setInternalOpen(next)
      onOpenChange?.(next)
    },
    [isControlled, onOpenChange]
  )

  React.useLayoutEffect(() => {
    if (!wasOpenRef.current && isOpen) {
      interactedOutsideRef.current = false
    } else if (wasOpenRef.current && !isOpen) {
      const active = document.activeElement
      if (!interactedOutsideRef.current && (!active || active === document.body)) {
        triggerRef.current?.focus()
      }
      interactedOutsideRef.current = false
    }
    wasOpenRef.current = isOpen
  }, [isOpen])

  const currentStatus = resolveTaskStatus(statusId, statuses)
  const statusColor = currentStatus?.color || '#6B7280'
  const effectiveType = isCompleted ? 'done' : (currentStatus?.type ?? 'todo')

  const handleSelect = React.useCallback(
    (newStatusId: string) => {
      if (newStatusId === statusId) return
      onStatusChange(newStatusId)
    },
    [statusId, onStatusChange]
  )

  const triggerClassName = cn(
    'shrink-0 rounded-sm p-0.5 transition-colors cursor-pointer',
    'hover:bg-accent/80',
    'focus-visible:outline-none',
    disabled && 'pointer-events-none'
  )
  const ariaLabel = `Status: ${currentStatus?.name || 'Unknown'}. Click to change.`

  if (!isOpen) {
    return (
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        className={triggerClassName}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={false}
        onClick={(e) => {
          stopTriggerPropagation(e)
          if (!disabled) handleOpenChange(true)
        }}
        onPointerDown={stopTriggerPropagation}
        onKeyDown={stopTriggerPropagation}
      >
        <StatusIcon type={effectiveType} color={statusColor} size={size} />
      </button>
    )
  }

  return (
    <Picker
      value={currentStatus?.id ?? statusId}
      onValueChange={handleSelect}
      open={isOpen}
      onOpenChange={handleOpenChange}
    >
      <Picker.Trigger asChild disabled={disabled}>
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          className={triggerClassName}
          aria-label={ariaLabel}
          onClick={stopTriggerPropagation}
          onPointerDown={stopTriggerPropagation}
          onKeyDown={stopTriggerPropagation}
        >
          <StatusIcon type={effectiveType} color={statusColor} size={size} />
        </button>
      </Picker.Trigger>
      <Picker.Content
        width="auto"
        align="start"
        sideOffset={4}
        onInteractOutside={(e) => {
          if (!(e.target instanceof Node && triggerRef.current?.contains(e.target))) {
            interactedOutsideRef.current = true
          }
        }}
      >
        <Picker.List>
          {statuses.map((status) => (
            <Picker.Item
              key={status.id}
              value={status.id}
              label={status.name}
              icon={<StatusIcon type={status.type} color={status.color} />}
              indicator="check"
              indicatorColor={status.color}
            />
          ))}
        </Picker.List>
      </Picker.Content>
    </Picker>
  )
}
