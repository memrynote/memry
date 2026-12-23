interface ReminderToastActionsProps {
  viewLabel: string
  snoozeLabel: string
  dismissLabel: string
  onView: () => void
  onSnooze: () => void
  onDismiss: () => void
}

/**
 * Calm, compact action strip rendered inside Sonner reminder and calendar alert
 * toasts so users can View, Snooze, or Dismiss directly from the toast.
 */
export function ReminderToastActions({
  viewLabel,
  snoozeLabel,
  dismissLabel,
  onView,
  onSnooze,
  onDismiss
}: ReminderToastActionsProps): React.JSX.Element {
  return (
    <div className="ms-auto flex shrink-0 items-center gap-1">
      <button
        type="button"
        onClick={onView}
        className="inline-flex h-6 items-center rounded-[5px] bg-primary px-2 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {viewLabel}
      </button>
      <button
        type="button"
        onClick={onSnooze}
        className="inline-flex h-6 items-center rounded-[5px] border border-border bg-background px-2 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {snoozeLabel}
      </button>
      <button
        type="button"
        onClick={onDismiss}
        className="inline-flex h-6 items-center rounded-[5px] px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {dismissLabel}
      </button>
    </div>
  )
}
