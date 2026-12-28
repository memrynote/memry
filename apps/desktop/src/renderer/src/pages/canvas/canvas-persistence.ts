/**
 * Debounced, deduped persistence for an Excalidraw scene.
 *
 * Excalidraw's onChange fires on every state commit, including pan/zoom, so
 * saves are debounced, and the scene is serialized only when a save actually
 * runs. The serialized output is compared against the last persisted value
 * before writing — serializeAsJSON strips volatile appState (scroll, zoom,
 * selection), so scroll/zoom-only changes serialize identically and are
 * skipped. Pure logic with no Excalidraw imports so it stays unit-testable.
 *
 * That string compare deduped correctly but still paid a full
 * serializeAsJSON (multi-MB once images are inline) on every debounce fire,
 * i.e. every 800 ms of pure panning. A cheap signature (see
 * computeSceneSignature) now gates the serialize: unchanged signature means
 * nothing that reaches the serialized scene moved, so no serialize runs. The
 * signature is only ever a gate in front of the existing exact string
 * compare — it never decides what gets written.
 */

export interface ScenePersisterOptions {
  /**
   * Reads and serializes the current scene. Returns null when the scene is
   * not readable (editor API not ready or already torn down).
   */
  serialize: () => string | null
  /**
   * Cheap fingerprint of everything that reaches the serialized scene, used to
   * skip the serialize when nothing content-relevant changed. Returns null
   * when it cannot be computed, which falls through to a full serialize —
   * "unknown" must never be mistaken for "unchanged".
   */
  signature?: () => string | null
  /**
   * Persists a serialized scene. Returns the serialized scene it wrote when that is not `scene`
   * (it took in another editor's save first), the new dedupe baseline.
   */
  save: (scene: string) => Promise<string | void>
  /** Idle time after the last change before a save runs. */
  debounceMs: number
  /**
   * Baseline for dedupe: the scene as last loaded/persisted. May be passed as a
   * lazy getter so mount does not pay `JSON.parse` + `JSON.stringify` until a
   * save actually runs.
   */
  lastSavedScene: string | (() => string)
  /** Called when a save fails. The change stays pending and is retried on the next flush/save. */
  onError?: (error: unknown) => void
}

/** The element fields the signature reads. A subset of ExcalidrawElement. */
export interface SceneSignatureElement {
  id: string
  version?: number
  versionNonce?: number
}

export interface SceneSignatureInput {
  /** The scene's non-deleted elements, in scene order. */
  elements: readonly SceneSignatureElement[]
  /** The scene's binary files map (only its key set matters here). */
  files: Readonly<Record<string, unknown>> | null | undefined
  /**
   * serializeAsJSON output for an EMPTY scene with the live appState. Only a
   * handful of appState keys are exported into a saved scene, and asking
   * Excalidraw itself (rather than hard-coding its export allowlist) keeps
   * this exact across Excalidraw upgrades — at the cost of stringifying a
   * few constants and that handful of keys.
   */
  appStateJson: string
}

/**
 * Fingerprint of everything serializeAsJSON puts on disk, without touching the
 * expensive parts (element geometry, inline image data URLs).
 *
 * Excalidraw bumps `version`/`versionNonce` on every element mutation, so the
 * per-element tuple covers edits, and the id list covers add/delete/reorder.
 * INVARIANT for future scene-writing code: any code path that changes what an
 * element serializes to must either bump its version or change the id set —
 * both agent write paths (canvas-scene-edit) do, because they add or drop
 * elements. Anything that patches an element in place without bumping its
 * version would not be seen here.
 */
export function computeSceneSignature(input: SceneSignatureInput): string {
  const parts: string[] = [String(input.elements.length)]
  for (const element of input.elements) {
    parts.push(`${element.id}:${element.version ?? 0}:${element.versionNonce ?? 0}`)
  }
  // File ids are sorted because Excalidraw's files map has no stable key order,
  // and a reorder alone is not a change.
  const fileIds = input.files ? Object.keys(input.files).toSorted().join(',') : ''
  return `${parts.join('\n')}\u0000${fileIds}\u0000${input.appStateJson}`
}

export interface ScenePersister {
  /** Marks the scene dirty and (re)starts the debounce timer. */
  notifyChange: () => void
  /** Cancels the timer and persists immediately (no-op when nothing changed). */
  flush: () => Promise<void>
  /** True while a debounced save is scheduled. */
  hasPendingChange: () => boolean
  /** Runs `task` between saves, never during one. */
  exclusive: (task: () => Promise<void> | void) => Promise<void>
  /** Another editor's save is now on disk: `scene` is the new dedupe baseline. */
  rebase: (scene: string) => void
}

export function createScenePersister(options: ScenePersisterOptions): ScenePersister {
  const { serialize, signature, save, debounceMs, onError } = options
  let lastSavedGetter: (() => string) | null =
    typeof options.lastSavedScene === 'function' ? options.lastSavedScene : null
  let lastSaved: string = typeof options.lastSavedScene === 'string' ? options.lastSavedScene : ''
  // Null means "no signature corresponds to what is on disk yet", so the first
  // persist after mount always serializes. It only advances after the scene is
  // known to be on disk (saved, or byte-identical to what is stored), which is
  // what makes a failed save retry rather than get gated away.
  let lastSignature: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  // Serializes saves so a flush during an in-flight debounced save waits for it.
  let chain: Promise<void> = Promise.resolve()

  const resolveLastSaved = (): string => {
    if (lastSavedGetter !== null) {
      lastSaved = lastSavedGetter()
      lastSavedGetter = null
    }
    return lastSaved
  }

  const persist = async (): Promise<void> => {
    const currentSignature = signature?.() ?? null
    if (currentSignature !== null && currentSignature === lastSignature) {
      return
    }
    const scene = serialize()
    if (scene === null) {
      return
    }
    if (scene === resolveLastSaved()) {
      lastSignature = currentSignature
      return
    }
    lastSaved = (await save(scene)) ?? scene
    lastSavedGetter = null
    lastSignature = currentSignature
  }

  const run = (): Promise<void> => {
    chain = chain.then(persist).catch((error: unknown) => {
      onError?.(error)
    })
    return chain
  }

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  return {
    notifyChange: (): void => {
      clearTimer()
      timer = setTimeout(() => {
        timer = null
        void run()
      }, debounceMs)
    },
    flush: (): Promise<void> => {
      clearTimer()
      return run()
    },
    hasPendingChange: (): boolean => timer !== null,
    exclusive: (task): Promise<void> => {
      const next = chain.then(task)
      chain = next.catch(() => {})
      return next
    },
    rebase: (scene): void => {
      lastSaved = scene
      lastSavedGetter = null
      lastSignature = null
    }
  }
}

/**
 * Top-level scene keys the MAIN process adds on the way to disk. Neither is
 * part of what `serializeAsJSON` emits, so both come off the dedupe baseline.
 * `memry` (the id + timestamps sidecar) is already stripped by
 * `scene-file.stripCanvasMeta` before the renderer sees a scene; it is listed
 * here so the baseline stays correct if that ever stops being true.
 */
const MAIN_INJECTED_SCENE_KEYS = ['memryAssets', 'memry'] as const

/**
 * The stored scene as the RENDERER would have serialized it — the dedupe
 * baseline `createScenePersister` needs.
 *
 * `canvas:get` never hands back the bytes the renderer wrote. On the way to
 * disk main injects the `memryAssets` asset sidecar (canvas-handlers →
 * asset-service) and re-emits the document canonically (scene-file
 * `canonicalize`/`stripCanvasMeta`): compact, fixed key order. The renderer's
 * `serializeAsJSON` emits `JSON.stringify(data, null, 2)` and no sidecar, so
 * the stored string and a freshly serialized one could never be equal — the
 * first persist after EVERY mount saw a change and paid for it with a scene
 * rewrite, a sync push and an `updatedAt` bump, once per canvas tab visit,
 * with nothing edited.
 *
 * This only changes what the comparison sees. Nothing here touches what gets
 * persisted: the sidecar still reaches disk and sync, which is what a
 * receiving device needs to restore externalized images.
 *
 * Returns the input untouched when it is empty or not a JSON object — a
 * corrupt scene refuses to mount the editor at all, and a baseline that fails
 * to match only costs the redundant save this removes, never an edit.
 */
export function normalizeStoredScene(sceneJson: string): string {
  if (!sceneJson) {
    return sceneJson
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(sceneJson)
  } catch {
    return sceneJson
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return sceneJson
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- untyped JSON or persisted data narrowed at its boundary; fields are read defensively after
  const scene = parsed as Record<string, unknown>
  for (const key of MAIN_INJECTED_SCENE_KEYS) {
    delete scene[key]
  }
  // Two spaces because that is what serializeAsJSON emits; the baseline is
  // compared byte-for-byte against its output.
  return JSON.stringify(scene, null, 2)
}
