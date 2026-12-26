import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'

// ============================================================================
// TYPES
// ============================================================================

interface QuickOption {
  label: string
  descriptionKey: 'dueToday' | 'dueTomorrow' | 'highPriority' | 'lowPriority' | 'setProject'
}

interface QuickOptionsBarProps {
  onInsert: (text: string) => void
  className?: string
}

// ============================================================================
// CONSTANTS
// ============================================================================

const quickOptions: QuickOption[] = [
  { label: '!today', descriptionKey: 'dueToday' },
  { label: '!tomorrow', descriptionKey: 'dueTomorrow' },
  { label: '!!high', descriptionKey: 'highPriority' },
  { label: '!!low', descriptionKey: 'lowPriority' },
  { label: '#', descriptionKey: 'setProject' }
]

// ============================================================================
// QUICK OPTIONS BAR COMPONENT
// ============================================================================

export const QuickOptionsBar = ({
  onInsert,
  className
}: QuickOptionsBarProps): React.JSX.Element => {
  const { t: tPhaseF } = useT('tasks')
  const handleClick = (label: string): void => {
    onInsert(label)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, label: string): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onInsert(label)
    }
  }

  return (
    <div className={cn('flex items-center gap-2 mt-2 text-xs', className)}>
      <span className="text-muted-foreground shrink-0">
        {tPhaseF('phaseF.componentsTasksQuickAddQuickOptionsBar.quickOptions')}
      </span>
      <div className="flex items-center gap-1.5 flex-wrap">
        {quickOptions.map((option) => {
          const description = tPhaseF(
            `phaseF.componentsTasksQuickAddQuickOptionsBar.${option.descriptionKey}`
          )
          return (
            <button
              key={option.label}
              type="button"
              onClick={() => handleClick(option.label)}
              onKeyDown={(e) => handleKeyDown(e, option.label)}
              onMouseDown={(e) => e.preventDefault()} // Prevent input blur
              className={cn(
                'px-2 py-0.5 rounded-full',
                'bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground',
                'transition-colors duration-150',
                'font-mono text-[11px]'
              )}
              title={description}
              aria-label={tPhaseF('phaseF.componentsTasksQuickAddQuickOptionsBar.insertOption', {
                option: option.label,
                description
              })}
              tabIndex={-1}
            >
              {option.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export default QuickOptionsBar
