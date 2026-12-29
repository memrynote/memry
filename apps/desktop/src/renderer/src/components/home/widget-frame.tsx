import type { FC, ReactNode } from 'react'
import type { WidgetComponentProps, WidgetConfigEditorProps } from '@/lib/home/widget-registry'
import type { WidgetInstance, WidgetSize } from '@/lib/home/types'
import { useT } from '@memry/i18n/renderer'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem
} from '@/components/ui/dropdown-menu'
import { MoreVertical } from '@/lib/icons/icon-map'
import { WIDGET_ICONS } from '@/lib/home/widget-icons'

interface WidgetFrameProps {
  widget: WidgetInstance
  // Content-density tier derived from the widget's current grid span (see sizeTier).
  size: WidgetSize
  title: string
  // Omitted for a widget type this build does not know: boards sync, so an older
  // app pulling a newer widget must not be able to delete it out from under the
  // device that added it (home_page is whole-row LWW).
  onRemove?: () => void
  icon?: string
  HeaderFilter?: FC<WidgetConfigEditorProps>
  HeaderCount?: FC<WidgetComponentProps>
  Footer?: FC<WidgetComponentProps>
  onConfigChange?: (config: Record<string, unknown>) => void
  // The widget body.
  content: ReactNode
}

// Rendered INSIDE the plain wrapper div that react-grid-layout clones (see board-grid). The card
// fills that wrapper; the drag handle is the header, and RGL's resize handle is a sibling appended
// to the wrapper (styled in home-grid.css). Keeping this a normal component — not RGL's cloned
// child — is what keeps drag/resize reliably wired. Pickup elevation (drag/resize lift) is driven
// from home-grid.css off RGL's state classes on the wrapper.
export function WidgetFrame({
  widget,
  size,
  title,
  onRemove,
  icon,
  HeaderFilter,
  HeaderCount,
  Footer,
  onConfigChange,
  content
}: WidgetFrameProps): React.JSX.Element {
  const { t } = useT('common')
  const Icon = icon ? WIDGET_ICONS[icon] : undefined
  return (
    <div
      data-testid="widget"
      data-widget-type={widget.type}
      data-widget-size={size}
      data-widget-id={widget.id}
      className="group/widget relative flex h-full w-full flex-col overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.03)]"
    >
      {/* Header is the drag handle (react-grid-layout draggableHandle=".widget-drag-handle").
          Interactive controls carry .widget-no-drag so a click on them doesn't start a drag. */}
      <div
        className="widget-drag-handle flex cursor-grab items-center gap-2 px-4 py-2"
        aria-label={t('home.widget.dragAria')}
      >
        {Icon && <Icon className="size-4 shrink-0 text-[var(--tint)]" aria-hidden="true" />}
        <span className="truncate text-[11px] font-semibold uppercase tracking-[0.07em] text-text-secondary">
          {title}
        </span>
        {HeaderFilter && (
          <span className="widget-no-drag">
            <HeaderFilter config={widget.config} onChange={(c) => onConfigChange?.(c)} />
          </span>
        )}
        <span className="grow" />
        {HeaderCount && (
          <span className="widget-no-drag">
            <HeaderCount config={widget.config} size={size} />
          </span>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="widget-menu"
              aria-label={t('home.widget.menuAria')}
              className="widget-no-drag inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground transition-[background-color,transform] duration-100 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground motion-safe:active:scale-90"
            >
              <MoreVertical className="size-4" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {onRemove && (
              <DropdownMenuItem variant="destructive" onSelect={onRemove}>
                {t('home.widget.remove')}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-4 pt-1 pb-3">{content}</div>
      {Footer && <Footer config={widget.config} size={size} />}
    </div>
  )
}
