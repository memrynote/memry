/**
 * Canvas Folder Service
 *
 * The canvas folder commands of Step 30e1 (`commands/canvas_folders.rs`) in the shapes of
 * Electron's `canvasFolder:*` channels. A refusal rejects with its `errors:canvasFolder.*` key
 * as the message, which `extractErrorMessage` translates, as Electron's handler did.
 */

import type { z } from 'zod'
import type {
  CanvasFolder,
  CanvasFolderListResponse,
  CanvasFolderDeleteResponse,
  CanvasFolderCreateSchema,
  CanvasFolderRenameSchema,
  CanvasFolderMoveSchema,
  CanvasFolderSetIconSchema,
  CanvasFolderDeleteSchema,
  CanvasFolderCreatedEvent,
  CanvasFolderMutationResponse,
  CanvasFolderUpdatedEvent,
  CanvasFolderDeletedEvent
} from '@memry/contracts/canvas-folder-api'
import { commands, events } from '../../../generated/bindings'
import { subscribeToEvent } from './tauri-event'

export type { CanvasFolder }

export type CanvasFolderService = {
  list: () => Promise<CanvasFolderListResponse>
  create: (input: z.input<typeof CanvasFolderCreateSchema>) => Promise<CanvasFolderMutationResponse>
  rename: (input: z.input<typeof CanvasFolderRenameSchema>) => Promise<CanvasFolderMutationResponse>
  move: (input: z.input<typeof CanvasFolderMoveSchema>) => Promise<CanvasFolderMutationResponse>
  setIcon: (
    input: z.input<typeof CanvasFolderSetIconSchema>
  ) => Promise<CanvasFolderMutationResponse>
  delete: (input: z.input<typeof CanvasFolderDeleteSchema>) => Promise<CanvasFolderDeleteResponse>
  setIconColor: (input: {
    path: string
    iconColor: string | null
  }) => Promise<CanvasFolderMutationResponse>
}

export const canvasFolderService: CanvasFolderService = {
  list: () => commands.canvasFolderList(),
  create: ({ parent, name }) => commands.canvasFolderCreate(parent ?? null, name),
  rename: ({ path, name }) => commands.canvasFolderRename(path, name),
  move: ({ path, parent }) => commands.canvasFolderMove(path, parent),
  setIcon: async ({ path, icon, iconColor }) => {
    if (icon === undefined) {
      if (iconColor === undefined) throw new TypeError('Expected an icon or icon color')
      return commands.canvasFolderSetIconColor(path, iconColor)
    }
    const res = await commands.canvasFolderSetIcon(path, icon)
    if (icon !== null && iconColor !== undefined) {
      return commands.canvasFolderSetIconColor(path, iconColor)
    }
    return res
  },
  setIconColor: ({ path, iconColor }) => commands.canvasFolderSetIconColor(path, iconColor),
  delete: ({ path }) => commands.canvasFolderDelete(path)
}

export function onCanvasFolderCreated(
  callback: (event: CanvasFolderCreatedEvent) => void
): () => void {
  return subscribeToEvent(events.canvasFolderCreatedEvent, callback)
}

export function onCanvasFolderUpdated(
  callback: (event: CanvasFolderUpdatedEvent) => void
): () => void {
  return subscribeToEvent(events.canvasFolderUpdatedEvent, ({ folder, previousPath }) =>
    callback(previousPath ? { folder, previousPath } : { folder })
  )
}

export function onCanvasFolderDeleted(
  callback: (event: CanvasFolderDeletedEvent) => void
): () => void {
  return subscribeToEvent(events.canvasFolderDeletedEvent, callback)
}
