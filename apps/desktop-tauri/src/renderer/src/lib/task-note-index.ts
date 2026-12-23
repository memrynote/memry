import type { NoteListItem } from '@/services/notes-service'
import type { TaskFilterNode } from '@memry/domain-tasks/filtering'

import { extractFolderFromPath, getDisplayName } from '@/components/notes-tree-utils'
import type { Task } from '@/data/task-model'
import type { TaskFilters } from '@/data/tasks-data'

/**
 * What grouping by folder or note needs to know about one note.
 *
 * A task only stores note ids, so the folder a task belongs to is a property of
 * the note it came from. This index is the renderer-side join between the two.
 */
export interface TaskNoteInfo {
  id: string
  /** Note title, already falling back to the file name. */
  title: string
  /** Vault-relative folder of the note. `''` is the vault root. */
  folderPath: string
  /** The note's icon (emoji, library icon or custom image), if set. */
  icon: string | null
  /** Background color id for the note's icon badge, if set. */
  iconColor?: string | null
  /** Ids of the note's task lines in document order. Empty until indexed. */
  taskIds: readonly string[]
}

export type TaskNoteIndex = Map<string, TaskNoteInfo>

export const buildTaskNoteIndex = (
  notes: (Pick<NoteListItem, 'id' | 'path' | 'title' | 'emoji' | 'taskIds'> & {
    iconColor?: string | null
  })[]
): TaskNoteIndex =>
  new Map(
    notes.map((note) => [
      note.id,
      {
        id: note.id,
        title: note.title?.trim() || getDisplayName(note.path),
        folderPath: extractFolderFromPath(note.path),
        icon: note.emoji ?? null,
        iconColor: note.iconColor ?? null,
        taskIds: note.taskIds ?? []
      }
    ])
  )

/**
 * The note a task is filed under.
 *
 * `sourceNoteId` wins because it is where the task line physically lives. A
 * task typed in the Tasks page has no source note but can still be attached to
 * one, so the first related note is the next best answer. Everything else is
 * unfiled.
 */
export const getTaskNoteId = (task: Task): string | null =>
  task.sourceNoteId ?? task.linkedNoteIds[0] ?? null

const usesLocation = (node: TaskFilterNode): boolean =>
  'match' in node ? node.rules.some(usesLocation) : node.field === 'location'

/**
 * Whether a filter narrows by folder or note, as a chip or an advanced rule,
 * and so needs the note index.
 */
export const hasLocationFilter = (
  filters: Pick<TaskFilters, 'folderPaths' | 'noteIds' | 'expression'>
): boolean =>
  (filters.folderPaths?.length ?? 0) > 0 ||
  (filters.noteIds?.length ?? 0) > 0 ||
  (filters.expression ? usesLocation(filters.expression) : false)
