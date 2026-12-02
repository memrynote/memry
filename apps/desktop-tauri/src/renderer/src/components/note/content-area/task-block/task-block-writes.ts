import { toast } from 'sonner'
import { getI18n } from 'react-i18next'
import { tasksService } from '@/services/tasks-service'

// The task block's fire-and-forget writes. Both commands answer a refusal as
// `{ success: false }` rather than rejecting, and by then the block already
// shows the new title or is already gone, so the refusal must reach the user.

export async function writeTaskTitle(id: string, title: string): Promise<void> {
  const result = await tasksService.update({ id, title })
  if (!result.success) toast.error(getI18n().getFixedT(null, 'errors')('task.updateFailed'))
}

export async function deleteTaskRow(id: string): Promise<void> {
  const result = await tasksService.delete(id)
  if (!result.success) toast.error(getI18n().getFixedT(null, 'errors')('task.deleteFailed'))
}
