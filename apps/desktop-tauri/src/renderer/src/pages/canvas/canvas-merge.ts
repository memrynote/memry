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

/** Excalidraw's rule (`reconcile.ts` shouldDiscardRemoteElement), so every editor picks the same edit. */
const localWins = (local: MergeElement, stored: MergeElement): boolean =>
  local.version > stored.version ||
  (local.version === stored.version && local.versionNonce < stored.versionNonce)

/**
 * The scene an editor shows after another editor's save.
 *
 * `local` is what this editor shows, deleted elements included; `stored` is the
 * saved scene; `base` is what this editor last knew to be on disk. Per element
 * the newer edit wins. An element on one side only is a deletion when the other
 * side had it at `base` and has not edited it since (an agent write drops a
 * card from the scene outright), else it was drawn or edited there and stays.
 * `keptLocal` is set when the result differs from `stored`, so the editor still
 * has something of its own to save.
 */
export function mergeStoredScene<E extends MergeElement>(
  local: readonly E[],
  stored: readonly E[],
  base: SceneVersions
): { elements: E[]; keptLocal: boolean } {
  const localById = new Map(local.map((e) => [e.id, e]))
  const storedIds = new Set(stored.map((e) => e.id))
  /** On disk at `base` and not edited since: gone from the other side means deleted there. */
  const unchangedSinceBase = (e: E): boolean => {
    const seen = base.get(e.id)
    return seen !== undefined && e.version <= seen
  }
  let keptLocal = false
  const merged: E[] = []
  for (const theirs of stored) {
    const ours = localById.get(theirs.id)
    if (!ours) {
      if (unchangedSinceBase(theirs)) keptLocal = true
      else merged.push(theirs)
    } else if (localWins(ours, theirs)) {
      merged.push(ours)
      keptLocal = true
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
  return { elements: ordered, keptLocal }
}
