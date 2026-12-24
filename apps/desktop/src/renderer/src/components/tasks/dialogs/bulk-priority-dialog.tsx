import { useId, useState } from 'react'
import { Flag } from '@/lib/icons'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { cn } from '@/lib/utils'
import { priorityConfig, type Priority } from '@/data/task-model'
import { useT } from '@memry/i18n/renderer'

// ============================================================================
// TYPES
// ============================================================================

interface BulkPriorityDialogProps {
  isOpen: boolean
  parentTitle: string
  subtaskCount: number
  completedCount: number
  onClose: () => void
  onApply: (priority: Priority, includeCompleted: boolean) => void
}

// ============================================================================
// PRIORITY OPTIONS
// ============================================================================

/**
 * Values + colours only. Labels are resolved during render from the lazy
 * `priorityConfig[...].label`, so they follow the active locale.
 */
const priorityOptions: { value: Priority; color: string | null }[] = [
  { value: 'none', color: null },
  { value: 'low', color: priorityConfig.low.color },
  { value: 'medium', color: priorityConfig.medium.color },
  { value: 'high', color: priorityConfig.high.color },
  { value: 'urgent', color: priorityConfig.urgent.color }
]

// ============================================================================
// BULK PRIORITY DIALOG COMPONENT
// ============================================================================

export const BulkPriorityDialog = ({
  isOpen,
  parentTitle,
  subtaskCount,
  completedCount,
  onClose,
  onApply
}: BulkPriorityDialogProps): React.JSX.Element => {
  const { t: tPhaseF } = useT('tasks')
  const idPrefix = useId()
  const includeCompletedId = `${idPrefix}-include-completed`
  const [selectedPriority, setSelectedPriority] = useState<Priority>('none')
  const [includeCompleted, setIncludeCompleted] = useState(false)

  const handleApply = (): void => {
    onApply(selectedPriority, includeCompleted)
    setSelectedPriority('none')
    setIncludeCompleted(false)
    onClose()
  }

  const handleClose = (): void => {
    setSelectedPriority('none')
    setIncludeCompleted(false)
    onClose()
  }

  const incompleteCount = subtaskCount - completedCount
  const affectedCount = includeCompleted ? subtaskCount : incompleteCount

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && handleClose()}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <Flag className="size-5 text-muted-foreground" />
            <DialogTitle>
              {tPhaseF('phaseF.componentsTasksDialogsBulkPriorityDialog.setPriorityForAllSubtasks')}
            </DialogTitle>
          </div>
          <DialogDescription>
            {tPhaseF('phaseF.componentsTasksDialogsBulkPriorityDialog.setPriorityForSubtasksIn', {
              count: affectedCount,
              title: parentTitle
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="py-4">
          {/* Priority options */}
          <RadioGroup
            value={selectedPriority}
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the radio group's option list is the closed Priority set; its onValueChange types the value as string
            onValueChange={(value) => setSelectedPriority(value as Priority)}
            className="space-y-2"
          >
            {priorityOptions.map((option) => (
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- pointer-only wrapper; keyboard access is provided by the focusable children
              <div
                key={option.value}
                className={cn(
                  'flex items-center gap-3 p-3 rounded-sm border cursor-pointer transition-colors',
                  selectedPriority === option.value
                    ? 'border-primary bg-primary/5'
                    : 'border-border hover:bg-accent/50'
                )}
                onClick={() => setSelectedPriority(option.value)}
              >
                <RadioGroupItem value={option.value} id={`${idPrefix}-${option.value}`} />
                {option.color ? (
                  <span className="size-3 rounded-full" style={{ backgroundColor: option.color }} />
                ) : (
                  <span className="size-3 rounded-full border-2 border-muted-foreground/40" />
                )}
                <Label htmlFor={`${idPrefix}-${option.value}`} className="cursor-pointer flex-1">
                  {priorityConfig[option.value].label ?? option.value}
                </Label>
              </div>
            ))}
          </RadioGroup>

          {/* Include completed checkbox */}
          {completedCount > 0 && (
            <div className="flex items-center gap-2 mt-4 pt-4 border-t">
              <Checkbox
                id={includeCompletedId}
                checked={includeCompleted}
                onCheckedChange={(checked) => setIncludeCompleted(checked === true)}
              />
              <Label
                htmlFor={includeCompletedId}
                className="text-sm text-muted-foreground cursor-pointer"
              >
                {tPhaseF(
                  'phaseF.componentsTasksDialogsBulkPriorityDialog.alsoApplyToCompletedSubtasksCount',
                  { count: completedCount }
                )}
              </Label>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={handleClose}>
            {tPhaseF('phaseF.componentsTasksDialogsBulkPriorityDialog.cancel')}
          </Button>
          <Button onClick={handleApply}>
            {tPhaseF('phaseF.componentsTasksDialogsBulkPriorityDialog.apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default BulkPriorityDialog
