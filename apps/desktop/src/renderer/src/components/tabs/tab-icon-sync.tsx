/**
 * Keeps open note, folder, and canvas tab icons + pastel badge colors in sync
 * across all split panes when icons or colors change anywhere (sidebar, note
 * title, folder view, bulk actions, or incoming sync).
 *
 * Mounted at App level beside `CanvasTabTitleSync` so background tabs stay
 * current without closing and reopening.
 *
 * @module components/tabs/tab-icon-sync
 */

import * as React from 'react'

import { useTabActions } from '@/contexts/tabs'
import { createLogger } from '@/lib/logger'
import { onCanvasUpdated } from '@/services/canvas-service'
import { notesService, onFolderConfigUpdated, onNoteUpdated } from '@/services/notes-service'

const log = createLogger('Component:TabIconSync')

export function TabIconSync(): null {
  const { updateTabIconByEntityId } = useTabActions()

  React.useEffect(() => {
    const unsubNote = onNoteUpdated((event) => {
      if (!event?.id || !event.changes) return
      const hasEmoji = 'emoji' in event.changes
      const hasColor = 'iconColor' in event.changes
      if (!hasEmoji && !hasColor) return

      const patch: { emoji?: string | null; iconColor?: string | null } = {}
      if (hasEmoji) {
        patch.emoji = event.changes.emoji ?? null
      }
      if (hasColor) {
        patch.iconColor = event.changes.iconColor ?? null
      } else if (event.changes.emoji === null) {
        patch.iconColor = null
      }

      updateTabIconByEntityId(event.id, 'note', patch)
    })

    const unsubCanvas = onCanvasUpdated((event) => {
      const canvas = event?.canvas
      if (!canvas?.id) return
      updateTabIconByEntityId(canvas.id, 'canvas', {
        emoji: canvas.icon ?? null,
        iconColor: canvas.iconColor ?? null
      })
    })

    const unsubFolder = onFolderConfigUpdated((event) => {
      if (!event?.path) return
      if (event.icon !== undefined || event.iconColor !== undefined) {
        const patch: { emoji?: string | null; iconColor?: string | null } = {}
        if (event.icon !== undefined) {
          patch.emoji = event.icon
        }
        if (event.iconColor !== undefined) {
          patch.iconColor = event.iconColor
        } else if (event.icon === null) {
          patch.iconColor = null
        }
        updateTabIconByEntityId(event.path, 'folder', patch)
        return
      }
      void notesService
        .getFolderConfig(event.path)
        .then((config) => {
          updateTabIconByEntityId(event.path, 'folder', {
            emoji: config?.icon ?? null,
            iconColor: config?.iconColor ?? null
          })
        })
        .catch((err: unknown) => {
          log.warn('Failed to refresh folder tab icon after config update', err)
        })
    })

    return () => {
      unsubNote()
      unsubCanvas()
      unsubFolder()
    }
  }, [updateTabIconByEntityId])

  return null
}

export default TabIconSync
