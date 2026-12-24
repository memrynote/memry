import { useHintModeContext } from '@/contexts/hint-mode'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'

export const HintIndicator = (): React.JSX.Element | null => {
  const { t: tPhaseF } = useT('common')
  const { state } = useHintModeContext()

  if (!state.isActive) return null

  return (
    <div
      className={cn(
        'fixed bottom-4 start-1/2 -translate-x-1/2 rtl:translate-x-1/2 z-50',
        'flex items-center gap-2',
        'bg-amber-500 text-black',
        'px-4 py-2 rounded-md shadow-lg',
        'text-sm font-mono font-bold',
        'animate-in fade-in slide-in-from-bottom-2 duration-200'
      )}
    >
      <span>{tPhaseF('phaseF.componentsHintOverlayHintIndicator.hint')}</span>
      {state.typedChars && (
        <kbd className="px-1.5 py-0.5 bg-black/20 rounded text-xs">{state.typedChars}</kbd>
      )}
    </div>
  )
}
