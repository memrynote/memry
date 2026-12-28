/**
 * Snooze Picker Component
 *
 * A dropdown picker for selecting snooze time with presets and custom date/time.
 *
 * @module components/snooze/snooze-picker
 */

import * as React from 'react'
import { Clock, CalendarDays, ChevronRight, Moon, Sun, CalendarClock } from '@/lib/icons'
import { useGeneralSettings } from '@/hooks/use-general-settings'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { DatePickerCalendar } from '@/components/tasks/date-picker-calendar'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription
} from '@/components/ui/dialog'
import { snoozePresets, formatSnoozeTime, type SnoozePreset } from './snooze-presets'
import { useT } from '@memry/i18n/renderer'

// ============================================================================
// Types
// ============================================================================

export interface SnoozePickerProps {
  /** Called when a snooze time is selected */
  onSnooze: (snoozeUntil: string, reason?: string) => void
  /** Optional trigger element (defaults to icon button) */
  trigger?: React.ReactNode
  /** Whether the picker is disabled */
  disabled?: boolean
  /** Size of the trigger button */
  size?: 'sm' | 'default' | 'lg' | 'icon'
  /** Variant of the trigger button */
  variant?: 'default' | 'secondary' | 'ghost' | 'outline'
  /** Additional class names for the trigger */
  className?: string
  /** Open state, for a caller that opens the menu without the trigger (a shortcut) */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

// ============================================================================
// Helpers
// ============================================================================

// Get icon for preset
const getPresetIcon = (presetId: string) => {
  switch (presetId) {
    case 'later-today':
      return <Moon className="h-4 w-4" />
    case 'tomorrow':
      return <Sun className="h-4 w-4" />
    case 'this-weekend':
      return <CalendarDays className="h-4 w-4" />
    case 'next-week':
      return <CalendarClock className="h-4 w-4" />
    default:
      return <Clock className="h-4 w-4" />
  }
}

interface SnoozePresetMenuBodyProps {
  onSelectPreset: (preset: SnoozePreset) => void
  onOpenCustom: () => void
}

// Mounted only while Radix DropdownMenuContent is open or playing its exit
// animation, so closed rows skip useGeneralSettings() and preset date math
// without emptying the menu mid-fade.
function SnoozePresetMenuBody({
  onSelectPreset,
  onOpenCustom
}: SnoozePresetMenuBodyProps): React.JSX.Element {
  const { t: tPhaseF } = useT('inbox')
  const {
    settings: { clockFormat }
  } = useGeneralSettings()

  return (
    <>
      {/* Preset Options */}
      {snoozePresets.map((preset) => {
        const time = preset.getTime()
        return (
          <DropdownMenuItem
            key={preset.id}
            onClick={() => onSelectPreset(preset)}
            className="flex items-center gap-2"
          >
            {getPresetIcon(preset.id)}
            <div className="flex flex-col flex-1">
              <span>{preset.label}</span>
              <span className="text-xs text-muted-foreground">
                {formatSnoozeTime(time, clockFormat)}
              </span>
            </div>
          </DropdownMenuItem>
        )
      })}

      <DropdownMenuSeparator />

      {/* Custom Date/Time Option - Opens Dialog */}
      <DropdownMenuItem
        onSelect={(event) => {
          // Radix closes the menu after a select and reports onOpenChange(false);
          // the dialog takes over as the open overlay instead.
          event.preventDefault()
          onOpenCustom()
        }}
        className="flex items-center gap-2"
      >
        <CalendarDays className="h-4 w-4" />
        <span>{tPhaseF('phaseF.componentsSnoozeSnoozePicker.pickDateTime')}</span>
        <ChevronRight className="h-4 w-4 ms-auto" />
      </DropdownMenuItem>
    </>
  )
}

// ============================================================================
// Component
// ============================================================================

export function SnoozePicker({
  onSnooze,
  trigger,
  disabled = false,
  size = 'icon',
  variant = 'ghost',
  className,
  open,
  onOpenChange
}: SnoozePickerProps) {
  const { t: tPhaseF } = useT('inbox')
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false)
  const [showCustomDialog, setShowCustomDialog] = React.useState(false)
  // The picker stays open, as reported through onOpenChange, until the custom
  // dialog closes: the inbox's bulk keys check it to stay off behind the dialog.
  const isOpen = (open ?? uncontrolledOpen) && !showCustomDialog
  const setIsOpen = (next: boolean): void => {
    setUncontrolledOpen(next)
    onOpenChange?.(next)
  }
  const openCustomDialog = (): void => {
    setUncontrolledOpen(false)
    setShowCustomDialog(true)
    onOpenChange?.(true)
  }
  const closeCustomDialog = (): void => {
    setShowCustomDialog(false)
    onOpenChange?.(false)
  }

  // Handle preset selection
  const handlePresetSelect = (preset: SnoozePreset) => {
    const snoozeTime = preset.getTime()
    onSnooze(snoozeTime.toISOString())
    setIsOpen(false)
  }

  // Default trigger
  const defaultTrigger = (
    <Button
      variant={variant}
      size={size}
      className={className}
      disabled={disabled}
      title={tPhaseF('phaseF.componentsSnoozeSnoozePicker.snooze')}
    >
      <Clock className="h-4 w-4" />
      {size !== 'icon' && (
        <span className="ms-2">{tPhaseF('phaseF.componentsSnoozeSnoozePicker.snooze2')}</span>
      )}
    </Button>
  )

  return (
    <>
      <DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
        <DropdownMenuTrigger asChild>{trigger || defaultTrigger}</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56" onClick={(e) => e.stopPropagation()}>
          <SnoozePresetMenuBody
            onSelectPreset={handlePresetSelect}
            onOpenCustom={openCustomDialog}
          />
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Explicit backdrop to block all background interactions */}
      {showCustomDialog && (
        <div
          className="fixed inset-0 z-[9999] bg-black/50 pointer-events-auto"
          aria-hidden="true"
          onClick={closeCustomDialog}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        />
      )}

      {/* Custom Date/Time Dialog */}
      {showCustomDialog ? (
        <SnoozeCustomDialog
          key="custom-snooze-dialog"
          onClose={closeCustomDialog}
          onSnooze={onSnooze}
        />
      ) : null}
    </>
  )
}

function getPreviewDate(selectedDate: Date | undefined, selectedTime: string): Date | null {
  if (!selectedDate) return null

  const [hours, minutes] = selectedTime.split(':').map(Number)
  const date = new Date(selectedDate)
  date.setHours(hours, minutes, 0, 0)
  return date
}

function getTimeError(selectedDate: Date | undefined, selectedTime: string): string | null {
  const previewDate = getPreviewDate(selectedDate, selectedTime)
  if (!previewDate) return null
  if (previewDate <= new Date()) return 'Please select a future time'
  return null
}

interface SnoozeCustomDialogProps {
  onClose: () => void
  onSnooze: (snoozeUntil: string, reason?: string) => void
}

function SnoozeCustomDialog({ onClose, onSnooze }: SnoozeCustomDialogProps): React.JSX.Element {
  const { t: tPhaseF } = useT('inbox')
  const {
    settings: { clockFormat }
  } = useGeneralSettings()
  const [selectedDate, setSelectedDate] = React.useState<Date | undefined>(() => new Date())
  const [selectedTime, setSelectedTime] = React.useState('09:00')

  const previewDate = React.useMemo(
    () => getPreviewDate(selectedDate, selectedTime),
    [selectedDate, selectedTime]
  )
  const timeError = React.useMemo(
    () => getTimeError(selectedDate, selectedTime),
    [selectedDate, selectedTime]
  )

  const handleCustomSnooze = () => {
    if (!previewDate || timeError) return
    onSnooze(previewDate.toISOString())
    onClose()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      modal
    >
      <DialogContent
        // `DialogContent` is a fixed, viewport-centred box with no height cap of
        // its own, so a dialog taller than the window simply hangs off both
        // edges with nothing to scroll. The calendar alone makes this one about
        // 570px tall, which a 150%-scaled 768px display cannot fit — and the
        // snooze button, being last, is the first thing to go. Cap the dialog,
        // give the tall part a scrollbar and keep the action out of it.
        className="sm:max-w-[400px] z-[10000] grid-rows-[auto_1fr] max-h-[85vh] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // Stop propagation for all keys except Escape to prevent background shortcuts
          if (e.key !== 'Escape') {
            e.stopPropagation()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{tPhaseF('phaseF.componentsSnoozeSnoozePicker.pickDateTime2')}</DialogTitle>
          <DialogDescription>
            {tPhaseF('phaseF.componentsSnoozeSnoozePicker.selectWhenToBeRemindedAboutThisItem')}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-col gap-4">
          <div className="min-h-0 space-y-4 overflow-y-auto">
            {/* Calendar - properly sized with larger cells */}
            <DatePickerCalendar
              selected={selectedDate}
              onSelect={(d) => setSelectedDate(d)}
              disabled={(date) => {
                const today = new Date()
                today.setHours(0, 0, 0, 0)
                const compareDate = new Date(date)
                compareDate.setHours(0, 0, 0, 0)
                return compareDate < today
              }}
              className="rounded-md border mx-auto"
            />

            {/* Time Picker */}
            <div className="flex items-center gap-2 px-2">
              <Clock className="h-4 w-4 text-muted-foreground" />
              <Input
                type="time"
                aria-label={tPhaseF('convert.time')}
                value={selectedTime}
                onChange={(e) => setSelectedTime(e.target.value)}
                className="flex-1"
              />
            </div>
          </div>

          {/* The preview travels with the button it explains: it is the only
              place the "past time" error appears, so scrolling it away would
              leave a disabled button with no stated reason. */}
          <div className="shrink-0 space-y-4">
            {/* Preview & Error */}
            {selectedDate ? (
              <div
                className={`text-xs text-center ${timeError ? 'text-destructive' : 'text-muted-foreground'}`}
              >
                {timeError || (previewDate ? formatSnoozeTime(previewDate, clockFormat) : '')}
              </div>
            ) : null}

            {/* Snooze Button */}
            <Button
              onClick={handleCustomSnooze}
              disabled={!selectedDate || !!timeError}
              className="w-full"
            >
              {tPhaseF('phaseF.componentsSnoozeSnoozePicker.snooze3')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ============================================================================
// Quick Snooze Button (for inline use)
// ============================================================================

export interface QuickSnoozeButtonProps {
  /** Called when snooze is triggered */
  onSnooze: (snoozeUntil: string) => void
  /** Button label */
  label?: string
  /** Whether to show the label text (default: true) */
  showLabel?: boolean
  /** Whether the button is disabled */
  disabled?: boolean
  /** Called when the snooze dropdown or custom dialog opens or closes */
  onOpenChange?: (open: boolean) => void
}

/**
 * A snooze button that opens a dropdown with preset options
 * Click to open the dropdown and select a snooze time
 */
export function QuickSnoozeButton({
  onSnooze,
  label = 'Snooze',
  showLabel = true,
  disabled = false,
  onOpenChange
}: QuickSnoozeButtonProps) {
  const { t: tPhaseF } = useT('inbox')
  const button = (
    <Button
      variant="ghost"
      size="sm"
      disabled={disabled}
      onClick={(e) => {
        // Stop propagation to prevent row selection
        e.stopPropagation()
      }}
      className={showLabel ? undefined : 'p-1.5 h-auto'}
      aria-label={tPhaseF('phaseF.componentsSnoozeSnoozePicker.snooze4')}
    >
      <Clock className={showLabel ? 'h-4 w-4 me-1' : 'h-4 w-4'} />
      {showLabel && label}
    </Button>
  )

  // When showing label, just use the button directly
  // When icon-only, wrap the entire SnoozePicker in a Tooltip
  if (showLabel) {
    return (
      <SnoozePicker
        onSnooze={onSnooze}
        disabled={disabled}
        trigger={button}
        onOpenChange={onOpenChange}
      />
    )
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <SnoozePicker
            onSnooze={onSnooze}
            disabled={disabled}
            trigger={button}
            onOpenChange={onOpenChange}
          />
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {tPhaseF('phaseF.componentsSnoozeSnoozePicker.snooze5')}
      </TooltipContent>
    </Tooltip>
  )
}

export default SnoozePicker
