/**
 * The question a folder delete asks when the OS trash refuses the folder (#3813): instead of
 * permanently deleting the folder, the user decides whether to move the whole folder into the
 * local recovery location (`.memry/folder-recovery`), which Memry never purges automatically.
 * `notesService.deleteFolder` asks through `askFolderRecovery`, and the app root renders
 * {@link FolderRecoveryConfirm} once.
 *
 * @module note/folder-recovery-confirm
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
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
import { answer, current, subscribe } from '@/lib/folder-recovery-question'

/**
 * How long a question shows before it can be confirmed: a double click or a held key meant for
 * the previous question must not confirm the next folder unread.
 */
const ARM_MS = 500

export function FolderRecoveryConfirm(): React.JSX.Element {
  const { t } = useT('notes')
  const question = useSyncExternalStore(subscribe, current)
  const [armed, setArmed] = useState<number | null>(null)
  useEffect(() => {
    if (!question) return undefined
    const timer = setTimeout(() => setArmed(question.id), ARM_MS)
    return () => clearTimeout(timer)
  }, [question])
  return (
    <AlertDialog
      open={question !== null}
      onOpenChange={(open) => {
        if (!open) answer(question, false)
      }}
    >
      {/* A new content per question: focus starts again on Keep, never on the button the
          last question was answered with. */}
      <AlertDialogContent key={question?.id} className="text-start">
        <AlertDialogHeader className="text-start">
          <AlertDialogTitle>{t('folderRecovery.title')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('folderRecovery.description', {
              folder: question?.folder ?? '',
              recoveryRoot: question?.recoveryRoot ?? ''
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => answer(question, false)}>
            {t('folderRecovery.keep')}
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={question === null || armed !== question.id}
            onClick={() => answer(question, true)}
          >
            {t('folderRecovery.confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
