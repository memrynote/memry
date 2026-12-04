/**
 * The one announcement of a new canvas: the sync create and the renderer
 * event. The app's create, a duplicate, and a board brought back with its note
 * (by the block or by main's put-back) all end here, so none of them leaves a
 * canvas no other device hears about until the next engine start.
 *
 * @module canvas/created
 */

import {
  CanvasChannels,
  type Canvas,
  type CanvasCreatedEvent,
  type CanvasSummary,
  type CanvasTooLargeEvent
} from '@memry/contracts/canvas-api'
import { broadcastToAllWindows } from '../lib/window-broadcast'
import { syncCanvasCreate } from './sync-bridge'

/** Returns the canvas without its scene, as the renderer lists it. */
export function announceCanvasCreated(canvas: Canvas): CanvasSummary {
  const { scene, ...summary } = canvas
  const synced = syncCanvasCreate(canvas.id, scene)
  const created: CanvasCreatedEvent = { canvas: summary }
  broadcastToAllWindows(CanvasChannels.events.CREATED, created)
  if (!synced) {
    // Saved locally but too large to sync (§5.6): surface it, never silently.
    const tooLarge: CanvasTooLargeEvent = { id: canvas.id }
    broadcastToAllWindows(CanvasChannels.events.TOO_LARGE, tooLarge)
  }
  return summary
}
