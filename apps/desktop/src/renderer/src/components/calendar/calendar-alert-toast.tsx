interface CalendarAlertToastBodyProps {
  subtitle: string
  snoozeLabel: string
  dismissLabel: string
  onSnooze: () => void
  onDismiss: () => void
}

export function CalendarAlertToastBody({
  subtitle,
  snoozeLabel,
  dismissLabel,
  onSnooze,
  onDismiss
}: CalendarAlertToastBodyProps): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1.5">
      <span>{subtitle}</span>
      <div className="flex items-center gap-2 pt-0.5">
        <button
          type="button"
          className="text-xs font-medium text-foreground underline-offset-2 hover:underline"
          onClick={onSnooze}
        >
          {snoozeLabel}
        </button>
        <span aria-hidden className="text-muted-foreground">
          ·
        </span>
        <button
          type="button"
          className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          onClick={onDismiss}
        >
          {dismissLabel}
        </button>
      </div>
    </div>
  )
}
