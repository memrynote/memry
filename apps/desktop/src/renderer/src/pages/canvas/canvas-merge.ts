/**
 * Folding another editor's save into a live editor of the same canvas (#7409).
 *
 * One canvas can be live in several editors at once: its tab in two windows, or
 * its tab plus an editing board in a note. Each editor saves the whole scene, so
 * an editor that never takes in the others' saves overwrites them, and the save
 * guard keeps the overwritten scene as a conflict copy. Pure logic with no
 * Excalidraw imports so it stays unit-testable.
 */

/** The element fields a merge reads. A subset of ExcalidrawElement. */
export interface MergeElement {
  id: string
  version: number
  versionNonce: number
  isDeleted?: boolean
  index?: string | null
}

/** Per element id, the version this editor last knew to be on disk. */
export type SceneVersions = ReadonlyMap<string, number>

/** The versions of a stored scene's elements. A stored scene holds no deleted elements. */
export function sceneVersions(elements: readonly MergeElement[]): Map<string, number> {
  return new Map(elements.filter((e) => !e.isDeleted).map((e) => [e.id, e.version]))
}

/**
 * Excalidraw's rule (`reconcile.ts` shouldDiscardRemoteElement), so every editor picks the same
 * edit: the copy with the higher `version` (more recorded changes to that element) wins, and a tie
 * goes to the lower `versionNonce`.
 */
const localWins = (local: MergeElement, stored: MergeElement): boolean =>
  local.version > stored.version ||
  (local.version === stored.version && local.versionNonce < stored.versionNonce)

/**
 * The scene an editor shows after another editor's save.
 *
 * `local` is what this editor shows, deleted elements included; `stored` is the
 * saved scene; `base` is what this editor last knew to be on disk; `pinned`
 * holds the elements the user is drawing, dragging, resizing or typing in here,
 * which always stay as they are (Excalidraw's reconcile does the same). Per
 * element the copy with more recorded changes wins (see `localWins`). An element on one side only is a deletion when the other
 * side had it at `base` and has not edited it since (an agent write drops a
 * card from the scene outright), else it was drawn or edited there and stays.
 * `keptLocal` is set when the result differs from `stored`, so the editor still
 * has something of its own to save; `heldPinned` when a pinned element stays
 * over a copy that would have won.
 */
export function mergeStoredScene<E extends MergeElement>(
  local: readonly E[],
  stored: readonly E[],
  base: SceneVersions,
  pinned: ReadonlySet<string> = new Set()
): { elements: E[]; keptLocal: boolean; heldPinned: boolean } {
  const localById = new Map(local.map((e) => [e.id, e]))
  const storedIds = new Set(stored.map((e) => e.id))
  /** On disk at `base` and not edited since: gone from the other side means deleted there. */
  const unchangedSinceBase = (e: E): boolean => {
    const seen = base.get(e.id)
    return seen !== undefined && e.version <= seen && !pinned.has(e.id)
  }
  let keptLocal = false
  let heldPinned = false
  const merged: E[] = []
  for (const theirs of stored) {
    const ours = localById.get(theirs.id)
    if (!ours) {
      if (unchangedSinceBase(theirs)) keptLocal = true
      else merged.push(theirs)
    } else if (localWins(ours, theirs)) {
      merged.push(ours)
      keptLocal = true
    } else if (pinned.has(ours.id)) {
      // Stays under the user's hand, and is not saved over the newer copy for it.
      merged.push(ours)
      heldPinned = true
    } else {
      merged.push(theirs)
    }
  }
  for (const ours of local) {
    if (storedIds.has(ours.id) || unchangedSinceBase(ours)) continue
    merged.push(ours)
    if (!ours.isDeleted) keptLocal = true
  }
  // Excalidraw orders by fractional index; the stored scene is already in that order.
  const ordered = merged.every((e) => typeof e.index === 'string')
    ? merged.toSorted((a, b) =>
        (a.index ?? '') < (b.index ?? '') ? -1 : a.index === b.index ? 0 : 1
      )
    : merged
  return { elements: ordered, keptLocal, heldPinned }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** A scene's exported appState: the background and grid keys `serializeAsJSON` keeps. */
export type DocumentAppState = Readonly<Record<string, unknown>>

/**
 * The document appState an editor shows after another editor's save. A key this editor changed
 * since `base` (a background or grid not saved yet) keeps its value here; every other key takes
 * the saved one; so does a key `base` lacks (nothing saved since this editor opened an empty
 * canvas). `keptLocal` is set when the result differs from `stored`.
 */
export function mergeStoredAppState(
  local: DocumentAppState,
  stored: DocumentAppState,
  base: DocumentAppState
): { appState: Record<string, unknown>; keptLocal: boolean } {
  const appState: Record<string, unknown> = { ...stored }
  let keptLocal = false
  for (const key of Object.keys(local)) {
    if (!(key in base) || same(local[key], base[key]) || same(local[key], stored[key])) continue
    appState[key] = local[key]
    keptLocal = true
  }
  return { appState, keptLocal }
}
