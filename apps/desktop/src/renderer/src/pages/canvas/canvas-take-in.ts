/**
 * Another editor's save, merged into a live Excalidraw surface (#7409). The rules are in
 * `canvas-merge.ts`; this module reads them off the live editor. It lives in the Excalidraw
 * chunk: only CanvasEditor imports it.
 */

import { CaptureUpdateAction, serializeAsJSON } from '@excalidraw/excalidraw'
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import type {
  AppState,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState
} from '@excalidraw/excalidraw/types'

import { sceneFilesForWebview } from './canvas-file-urls'
import {
  mergeStoredAppState,
  mergeStoredScene,
  sceneVersions,
  type DocumentAppState,
  type SceneVersions
} from './canvas-merge'

/** What an editor last knew to be on disk: the base of a merge. */
export interface DiskBase {
  versions: SceneVersions
  appState: DocumentAppState
}

export const diskBase = (
  elements: readonly ExcalidrawElement[],
  appState: DocumentAppState | null | undefined
): DiskBase => ({ versions: sceneVersions(elements), appState: appState ?? {} })

/** The background and grid as `serializeAsJSON` would save them; `{}` when unreadable. */
export function documentAppState(api: ExcalidrawImperativeAPI): DocumentAppState {
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- serializeAsJSON output, read defensively
    const empty = JSON.parse(serializeAsJSON([], api.getAppState(), {}, 'local')) as {
      appState?: DocumentAppState
    }
    return empty.appState ?? {}
  } catch {
    return {}
  }
}

/** What the user is drawing, dragging, resizing or typing in: a merge leaves it as it is. */
function pinnedIds(api: ExcalidrawImperativeAPI): Set<string> {
  const state = api.getAppState()
  const ids = new Set<string>()
  for (const element of [state.editingTextElement, state.resizingElement, state.newElement]) {
    if (element) ids.add(element.id)
  }
  if (state.selectedElementsAreBeingDragged) {
    for (const id of Object.keys(state.selectedElementIds)) ids.add(id)
  }
  return ids
}

/**
 * Merges the saved `scene` into `api`'s surface and returns the new base, with `keptLocal` set
 * when the surface still has something of its own to save, and `heldPinned` when it kept an
 * element under the user's hand over the saved copy. Throws when `scene` does not parse;
 * the surface is then left as it is.
 */
export function applySavedScene(
  api: ExcalidrawImperativeAPI,
  scene: string,
  base: DiskBase
): { base: DiskBase; keptLocal: boolean; heldPinned: boolean } {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- serializeAsJSON output another editor saved, read defensively
  const parsed = (scene ? JSON.parse(scene) : {}) as ExcalidrawInitialDataState
  const storedElements = parsed.elements ?? []
  const merged = mergeStoredScene(
    api.getSceneElementsIncludingDeleted(),
    storedElements,
    base.versions,
    pinnedIds(api)
  )
  // The background and grid are the document's too, and two editors that disagree on them
  // would save over each other forever; one changed here and not saved yet stays.
  const background = mergeStoredAppState(
    documentAppState(api),
    parsed.appState ?? {},
    base.appState
  )
  const files = sceneFilesForWebview(parsed.files)
  if (files) api.addFiles(Object.values(files))
  api.updateScene({
    elements: merged.elements,
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- updateScene merges a partial appState; its type asks for the keys of a full one
    appState: background.appState as unknown as AppState,
    // Another editor's work is not this editor's to undo.
    captureUpdate: CaptureUpdateAction.NEVER
  })
  return {
    base: diskBase(storedElements, parsed.appState),
    keptLocal: merged.keptLocal || background.keptLocal,
    heldPinned: merged.heldPinned
  }
}
