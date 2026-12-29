import { useId, useRef } from 'react'
import { LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { SEGMENT_BUTTON, SEGMENT_INDICATOR, SEGMENT_TRACK } from '@/components/ui/segmented-control'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'

export type InboxView = 'inbox' | 'archived' | 'insights'

export interface InboxSegmentControlProps {
  value: InboxView
  onChange: (view: InboxView) => void
  className?: string
}

const VIEWS: InboxView[] = ['inbox', 'archived', 'insights']

export function InboxSegmentControl({
  value,
  onChange,
  className
}: InboxSegmentControlProps): React.JSX.Element {
  const { t } = useT('inbox')
  const prefersReducedMotion = useReducedMotion()
  const layoutGroupId = useId()
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const tabs = [
    { id: 'inbox', label: t('view.tabs.inbox') },
    { id: 'archived', label: t('view.tabs.archived') },
    { id: 'insights', label: t('view.tabs.insights') }
  ] as const

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const forward =
      getComputedStyle(e.currentTarget).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight'
    const delta = e.key === forward ? 1 : -1
    const nextIndex = (VIEWS.indexOf(value) + delta + VIEWS.length) % VIEWS.length
    onChange(VIEWS[nextIndex])
    tabRefs.current[nextIndex]?.focus()
  }

  return (
    <LayoutGroup id={layoutGroupId}>
      {/* oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- tablist container is not focusable by design; roving tabindex lives on the tabs */}
      <div
        role="tablist"
        aria-label={t('view.tabs.ariaLabel')}
        onKeyDown={handleKeyDown}
        className={cn(SEGMENT_TRACK, className)}
      >
        {tabs.map((tab, index) => {
          const isActive = value === tab.id
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[index] = el
              }}
              type="button"
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              onClick={() => onChange(tab.id)}
              className={cn(
                SEGMENT_BUTTON,
                'flex items-center py-1 px-2.5 duration-150 active:scale-[0.97]',
                isActive && 'text-foreground font-medium'
              )}
            >
              {isActive && (
                <motion.span
                  layoutId="segment-pill"
                  aria-hidden="true"
                  transition={
                    prefersReducedMotion
                      ? { duration: 0 }
                      : { type: 'spring', bounce: 0, duration: 0.35 }
                  }
                  className={SEGMENT_INDICATOR}
                />
              )}
              <span className="relative z-10 text-[12px] leading-4">{tab.label}</span>
            </button>
          )
        })}
      </div>
    </LayoutGroup>
  )
}
