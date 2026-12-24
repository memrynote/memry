import { useState, useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { TemplateSelector } from './template-selector'
import { ApplyTemplateConfirmDialog } from './apply-template-confirm-dialog'
import { useTemplates } from '@/hooks/use-templates'
import { extractErrorMessage } from '@/lib/ipc-error'
import { useT } from '@memry/i18n/renderer'
import { notesService } from '@/services/notes-service'
import { flushAllPendingSaves } from '@/lib/save-registry'
import { createLogger } from '@/lib/logger'

const log = createLogger('ApplyTemplateToNoteDialog')

interface ApplyTemplateToNoteDialogProps {
  noteId: string | null
  isOpen: boolean
  onClose: () => void
}

export function ApplyTemplateToNoteDialog(props: ApplyTemplateToNoteDialogProps) {
  if (!props.isOpen) return null
  return <ApplyTemplateToNoteDialogActive {...props} />
}

function ApplyTemplateToNoteDialogActive({
  noteId,
  isOpen,
  onClose
}: ApplyTemplateToNoteDialogProps) {
  const { t } = useT('notes')
  const { templates } = useTemplates()
  const [pendingTemplateId, setPendingTemplateId] = useState<string | null>(null)
  const submittingRef = useRef(false)

  const apply = useCallback(
    async (templateId: string, mode: 'full' | 'body') => {
      if (!noteId) return
      if (submittingRef.current) return
      submittingRef.current = true
      try {
        const res = await notesService.applyTemplate({ noteId, templateId, mode })
        if (!res.success) throw new Error(res.error ?? 'apply failed')
        toast.success(t('applyTemplateConfirm.success'))
      } catch (err) {
        toast.error(extractErrorMessage(err, t('applyTemplateConfirm.failed')))
      } finally {
        submittingRef.current = false
        setPendingTemplateId(null)
        onClose()
      }
    },
    // oxlint-disable-next-line react/memo-dependencies -- listed deps are intentional invalidation triggers that the body does not read
    [noteId, onClose, t]
  )

  const handleSelect = useCallback(
    async (templateId: string | null) => {
      if (!noteId || !templateId) {
        onClose()
        return
      }
      let hasContent: boolean
      try {
        // Typing not saved yet is the body the template meets, and is not saved over it after.
        await flushAllPendingSaves()
        const note = await notesService.get(noteId)
        hasContent = !!note?.content?.trim()
      } catch (err) {
        log.warn('note read before apply failed', { noteId, templateId, err })
        toast.error(extractErrorMessage(err, t('applyTemplateConfirm.failed')))
        onClose()
        return
      }
      if (hasContent) {
        setPendingTemplateId(templateId)
      } else {
        await apply(templateId, 'full')
      }
    },
    [noteId, apply, onClose, t]
  )

  const pendingTemplateName = templates.find((tpl) => tpl.id === pendingTemplateId)?.name ?? ''

  return (
    <>
      <TemplateSelector
        isOpen={isOpen && pendingTemplateId === null}
        applyMode
        onClose={onClose}
        onSelect={(id) => void handleSelect(id)}
      />
      <ApplyTemplateConfirmDialog
        isOpen={pendingTemplateId !== null}
        templateName={pendingTemplateName}
        onCancel={() => {
          setPendingTemplateId(null)
          onClose()
        }}
        onConfirm={(mode) => {
          if (pendingTemplateId) void apply(pendingTemplateId, mode)
        }}
      />
    </>
  )
}

export default ApplyTemplateToNoteDialog
