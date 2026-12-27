/* oxlint-disable typescript/no-explicit-any */

/**
 * Leaf registry mapping mounted note IDs to their live BlockNote editor
 * instances. Kept dependency-free so navigation helpers (`App.tsx` deep links,
 * PDF highlight back-navigation) never pull BlockNote or `editor-schema` into
 * the initial bundle.
 */

export const activeNoteEditors = new Map<string, any>()

export function getActiveNoteEditor(noteId?: string): any {
  if (!noteId) return null
  return activeNoteEditors.get(noteId) ?? null
}
