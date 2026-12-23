import { enqueueJournalUpdate } from '../journal/runtime-effects'
import { syncNoteUpdate } from '../notes/runtime-effects'

/**
 * The header hash each note last pushed for an outside edit. The index row the
 * watcher compares against is written by the projector after the ingest, so a
 * fast A -> B -> A revert can read A from a row that never saw B and take the
 * revert for "unchanged". A stale entry costs at most one extra push.
 */
const lastPushed = new Map<string, string>()

/**
 * Pushes the record that carries an outside edit's header (cover, tags,
 * aliases, properties) when the header changed: the note record, or for a
 * journal day the journal record, never a note item (#6675). True when it
 * pushed.
 */
export function pushOutsideHeaderEdit(
  note: { id: string; date: string | null },
  frontmatterHash: string,
  indexedHash: string | null
): boolean {
  const pushed = lastPushed.get(note.id)
  if (frontmatterHash === indexedHash && (pushed === undefined || pushed === frontmatterHash)) {
    return false
  }
  lastPushed.set(note.id, frontmatterHash)
  if (note.date === null) syncNoteUpdate(note.id)
  else enqueueJournalUpdate(note.id, note.date)
  return true
}
