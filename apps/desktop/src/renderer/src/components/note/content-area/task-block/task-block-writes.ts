import { toast } from 'sonner'
import { getI18n } from 'react-i18next'
import { tasksService } from '@/services/tasks-service'
import { createLogger } from '@/lib/logger'

const log = createLogger('TaskBlock:writes')

// The task block's fire-and-forget writes. A command answers a refusal as
// `{ success: false }` and rejects on a storage failure; either way the block
// already shows the new title or is already gone, so the failure must reach the
// user, and nothing is left as an unhandled rejection.

export async function writeTaskTitle(id: string, title: string): Promise<void> {
  try {
    const result = await tasksService.update({ id, title })
    if (result.success) return
    log.error('Task title update refused', { id, error: result.error })
  } catch (err) {
    log.error('Task title update failed', { id }, err)
  }
  toast.error(getI18n().getFixedT(null, 'errors')('task.updateFailed'))
}

export async function deleteTaskRow(id: string): Promise<void> {
  try {
    const result = await tasksService.delete(id)
    if (result.success) return
    log.error('Task delete refused', { id, error: result.error })
  } catch (err) {
    log.error('Task delete failed', { id }, err)
  }
  toast.error(getI18n().getFixedT(null, 'errors')('task.deleteFailed'))
}
