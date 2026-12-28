import { useEffect } from 'react'
import { useTabActions } from '@/contexts/tabs'

/**
 * The e2e hooks that open a note or folder tab: `memry:test-open-note` and
 * `memry:test-open-folder`. Mount only once the session restore has settled.
 * RESTORE_SESSION replaces the whole tab state, so a tab opened before it lands
 * is wiped after the spec has already seen and clicked it (#3517). Until then
 * the events are dropped, and the specs resend them until the tab shows.
 */
export function TestTabOpeners(): null {
  const { openTab } = useTabActions()

  useEffect(() => {
    const openTestNote = (
      event: CustomEvent<{ id?: string; title?: string; emoji?: string | null }>
    ) => {
      const { id, title, emoji } = event.detail ?? {}
      if (!id || !title) return

      openTab({
        type: 'note',
        title,
        icon: 'file-text',
        emoji: emoji ?? undefined,
        path: `/notes/${id}`,
        entityId: id,
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    }

    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- window events have no map entry for this custom event name; only CustomEvent is ever dispatched
    window.addEventListener('memry:test-open-note', openTestNote as EventListener)
    return () =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- window events have no map entry for this custom event name; only CustomEvent is ever dispatched
      window.removeEventListener('memry:test-open-note', openTestNote as EventListener)
  }, [openTab])

  useEffect(() => {
    const openTestFolder = (event: CustomEvent<{ path?: string; title?: string }>) => {
      const { path, title } = event.detail ?? {}
      if (!path) return

      openTab({
        type: 'folder',
        title: title ?? path.split('/').pop() ?? 'Folder',
        icon: 'folder',
        path: `/folder/${encodeURIComponent(path)}`,
        entityId: path,
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    }

    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- window events have no map entry for this custom event name; only CustomEvent is ever dispatched
    window.addEventListener('memry:test-open-folder', openTestFolder as EventListener)
    return () =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- window events have no map entry for this custom event name; only CustomEvent is ever dispatched
      window.removeEventListener('memry:test-open-folder', openTestFolder as EventListener)
  }, [openTab])

  return null
}
