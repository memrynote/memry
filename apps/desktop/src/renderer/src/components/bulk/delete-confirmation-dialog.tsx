import { useEffect, useCallback } from 'react'
import { AlertTriangle } from '@/lib/icons'
import { buttonVariants } from '@/components/ui/button-variants'
import { useT } from '@memry/i18n/renderer'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'

interface DeleteConfirmationDialogProps {
  isOpen: boolean
  itemCount: number
  onConfirm: () => void
  onCancel: () => void
}

const DeleteConfirmationDialog = ({
  isOpen,
  itemCount,
  onConfirm,
  onCancel
}: DeleteConfirmationDialogProps): React.JSX.Element => {
  const { t: tPhaseF } = useT('inbox')
  const { t } = useT('common')

  // Handle keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (!isOpen) return

      if (e.key === 'Escape') {
        e.preventDefault()
        onCancel()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onCancel])

  const handleOpenChange = useCallback(
    (open: boolean): void => {
      if (!open) {
        onCancel()
      }
    },
    [onCancel]
  )

  return (
    <AlertDialog open={isOpen} onOpenChange={handleOpenChange}>
      <AlertDialogContent className="max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <AlertTriangle className="size-5 text-red-500" aria-hidden="true" />
            {tPhaseF('phaseF.componentsBulkDeleteConfirmationDialog.delete')}
            {itemCount} {tPhaseF('phaseF.componentsBulkDeleteConfirmationDialog.item')}
            {itemCount !== 1 ? 's' : ''}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {tPhaseF(
              'phaseF.componentsBulkDeleteConfirmationDialog.theseItemsWillBeRemovedFromYourInboxYouCanUndoThisAction'
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel}>{t('button.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            onClick={onConfirm}
            className={buttonVariants({ variant: 'destructive' })}
          >
            {t('count.itemDelete', { count: itemCount })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export { DeleteConfirmationDialog }
