/**
 * CanvasEditor — the Excalidraw-importing chunk.
 *
 * Loaded lazily from CanvasPage so @excalidraw/excalidraw (and its CSS) stay
 * out of the main renderer bundle. Fonts are self-hosted (see
 * public/excalidraw-asset-path.js) because the CSP blocks Excalidraw's CDN.
 */

import React, {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  Excalidraw,
  serializeAsJSON,
  languages,
  defaultLang,
  useHandleLibrary,
  CaptureUpdateAction
} from '@excalidraw/excalidraw'
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import type {
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState
} from '@excalidraw/excalidraw/types'
import '@excalidraw/excalidraw/index.css'
import { useTheme } from 'next-themes'
import { getI18n } from 'react-i18next'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import { useTabActions } from '@/contexts/tabs'
import { useTabEntityViewState } from '@/hooks/use-tab-entity-view-state'
import { parseMemryHref, tabFromMemryHref } from '@/lib/memry-links'
import { notesService } from '@/services/notes-service'
import { canvasService, onCanvasTooLarge, type Canvas } from '@/services/canvas-service'
import { onSyncStatusChanged } from '@/services/sync-service'
import { registerPendingSave, unregisterPendingSave } from '@/lib/save-registry'
import { createLogger } from '@/lib/logger'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { CanvasLinkDialog } from './canvas-link-dialog'
import { claimTooLargeNotice, rearmTooLargeNotice } from './canvas-too-large-notice'
import {
  elementLinkTarget,
  truncateLabel,
  HYPERLINK_ANCHOR_SELECTOR,
  linkBubbleLabel,
  type LabelElement
} from './canvas-link-label'
import { lookupCardTitle } from './canvas-link-target-title'
import { resolveLinkTarget } from './canvas-link-target'
import { resolveCanvasLink } from './canvas-link-open'
import {
  computeSceneSignature,
  createScenePersister,
  normalizeStoredScene
} from './canvas-persistence'
import { canonicalSceneJson, sceneFilesForWebview } from './canvas-file-urls'
import { applySavedScene, diskBase, documentAppState, type DiskBase } from './canvas-take-in'
import { externalizeSceneAssets, retryCanvasAssetUploads } from './canvas-externalize'
import { pickExcalidrawLangCode } from './excalidraw-lang'
import { CanvasCardLayer } from './canvas-card-overlay'
import { CanvasNodeLinkLayer } from './canvas-node-link-overlay'
import { CanvasFrameLayer } from './canvas-frame-layer'
import { CanvasCommandOwner } from './canvas-command-owner'
import { LayoutGrid } from '@/lib/icons'
import { createVaultLibraryAdapter } from './canvas-library-adapter'
import { extractEntityRefs } from './canvas-cards'
import {
  registerLiveCanvas,
  unregisterLiveCanvas,
  type LiveCanvasHandle
} from './canvas-live-registry'
import type { SceneEditElement } from './canvas-scene-edit'
import {
  CANVAS_VIEWPORT_KEY,
  parseCanvasViewport,
  sameViewport,
  viewportFromAppState,
  type CanvasViewport,
  type ViewportAppState
} from './canvas-viewport'
import { InsideCanvasSurfaceContext } from './canvas-surface-context'
import { CanvasClusterSuggest } from './canvas-cluster-suggest'
import { useAISettingsContext } from '@/contexts/ai-settings-context'
import { openLink } from '@/lib/external-link-guard'

const log = createLogger('SpatialCanvas')

const SCENE_SAVE_DEBOUNCE_MS = 800
/**
 * How often the camera is committed to tab state while the user pans or zooms.
 * Excalidraw's onChange fires per frame, and every commit mints a new
 * tab-system state object and re-renders every `useTabGroup` consumer.
 */
const VIEWPORT_SAVE_THROTTLE_MS = 500
/** Saves refused because another editor saved first, before the last try goes unguarded. */
const SAVE_ATTEMPTS = 3

/** `canvas_update`'s refusal of a save whose `expectedUpdatedAt` is stale. */
const isCanvasConflict = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === 'canvas_conflict'

/**
 * The appState slice that positions the camera.
 *
 * Cast because `zoom` is typed as a branded `NormalizedZoomValue` that the
 * library does not export a constructor for. The number is Excalidraw's own,
 * round-tripped through tab state, and `parseCanvasViewport` has already held it
 * to the library's range.
 */
const viewportAppState = (
  viewport: CanvasViewport
): NonNullable<ExcalidrawInitialDataState['appState']> =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Excalidraw's initial appState is a full AppState partial; only the camera is known here
  ({
    scrollX: viewport.scrollX,
    scrollY: viewport.scrollY,
    zoom: { value: viewport.zoom }
  }) as NonNullable<ExcalidrawInitialDataState['appState']>

/** What a host that embeds the editor can ask of it. */
export interface CanvasEditorHandle {
  /** Persist pending changes now rather than waiting out the autosave debounce. */
  flush: () => Promise<void>
}

interface CanvasEditorProps {
  canvasId: string
  /** Serialized scene as stored (serializeAsJSON output), '' when never drawn on. */
  initialScene: string
  /**
   * The sha256 of the document scene `initialScene` was read from (`null`: none). Every save
   * sends the scene it drew over, so a change made since by anyone else is kept as a copy.
   */
  initialSha256: string | null
  /**
   * The `updatedAt` of that same read. Every save sends it too, so a save by another editor of
   * this canvas since is taken in and saved over rather than kept as a copy (#7409).
   */
  initialUpdatedAt: number
  /**
   * Set when the canvas is drawn inside a note (a whiteboard block) rather than
   * in a canvas tab of its own.
   *
   * The note's tab is not this canvas's, so the camera is neither restored from
   * nor written to tab state — two boards in one note would share one slot —
   * and the drawing is framed to fit the block instead. `editing: false` is view
   * mode: nothing on the surface can change, so its onChange feeds no autosave
   * (opening a note full of boards writes nothing) and it does not claim live
   * ownership of the canvas: an open canvas tab, which can change, is the
   * editor an agent write must reach.
   */
  embed?: { editing: boolean }
  ref?: React.Ref<CanvasEditorHandle>
}

export const CanvasEditor = ({
  canvasId,
  initialScene,
  initialSha256,
  initialUpdatedAt,
  embed,
  ref
}: CanvasEditorProps): React.JSX.Element => {
  const embedded = embed !== undefined
  const viewMode = embed?.editing === false
  const embedInstanceId = useId()
  const { t } = useT('common')
  const { resolvedTheme } = useTheme()
  const { openTab } = useTabActions()
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null)
  const [linkPickerOpen, setLinkPickerOpen] = useState(false)
  const [linkTargetId, setLinkTargetId] = useState<string | null>(null)
  const [layoutOpen, setLayoutOpen] = useState(false)
  const openAddCardRef = useRef<(() => void) | null>(null)
  /** Latched while Excalidraw's own link editor is being intercepted. */
  const linkEditorHandledRef = useRef(false)
  /** Card titles already resolved for the link bubble, so relabels are stable. */
  const cardTitles = useRef(new Map<string, string>())

  /**
   * Hands the imperative API out to BOTH sinks, from one stable identity.
   *
   * Stable because `excalidrawAPI` is one of the props Excalidraw's own memo
   * comparator shallow-compares: an inline arrow is a fresh identity on every
   * render of this component, so it fails that comparison every time and
   * re-renders the whole surface — which fires `onChange`, which sets state
   * here, which renders again. A `useCallback` breaks that circuit before it
   * can close. (The same shape did close, and OOM'd, in the mind map.)
   *
   * Both sinks are load-bearing. The ref is what every callback below reads at
   * call time, so it always describes the surface as it is right now; the state
   * is what render-time consumers need — `useHandleLibrary` and the gate that
   * mounts `CanvasCardLayer` — and a ref cannot drive either.
   */
  const handleApi = useCallback((instance: ExcalidrawImperativeAPI): void => {
    apiRef.current = instance
    setApi(instance)
  }, [])

  // Parse the stored scene ONCE on mount to check validity and hand the parsed
  // object to Excalidraw's `initialData` callback via a one-shot box. The box
  // drops its reference as soon as `initialData` consumes it so no second full
  // copy (inline image data URLs and all) stays alive for the tab's lifetime;
  // a second call (e.g. StrictMode remount) falls back to re-parsing.
  const initialSceneParse = useMemo(() => {
    if (!initialScene) {
      return { corrupt: false, take: null as (() => ExcalidrawInitialDataState) | null }
    }
    let parsed: ExcalidrawInitialDataState
    try {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- untyped JSON or persisted data narrowed at its boundary; fields are read defensively after
      parsed = JSON.parse(initialScene) as ExcalidrawInitialDataState
    } catch (err) {
      log.error('Failed to parse stored canvas scene; refusing to mount editor', err)
      return { corrupt: true, take: null as (() => ExcalidrawInitialDataState) | null }
    }
    let consumed = false
    let cached: ExcalidrawInitialDataState | undefined = parsed
    return {
      corrupt: false,
      take: (): ExcalidrawInitialDataState => {
        if (!consumed) {
          consumed = true
          const value = cached!
          cached = undefined
          return value
        }
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- untyped JSON or persisted data narrowed at its boundary; fields are read defensively after
        return JSON.parse(initialScene) as ExcalidrawInitialDataState
      }
    }
  }, [initialScene])
  const { corrupt } = initialSceneParse

  // Where this TAB was last looking. Stored per tab rather than in the scene:
  // the scene's exported appState carries no viewport at all (see
  // `canvas-viewport.ts`), and two split panes on one canvas are two cameras.
  const [storedViewport, setStoredViewport] = useTabEntityViewState<CanvasViewport | null>({
    key: CANVAS_VIEWPORT_KEY,
    defaultValue: null,
    parse: parseCanvasViewport
  })
  /**
   * Mount-time snapshot of that camera. `initialData` is read once, from
   * componentDidMount, so reading the live value inside `loadInitialData` would
   * only churn the callback's identity on every write we make ourselves. An
   * embedded board starts from none (see `embed`).
   */
  const restoredViewportRef = useRef(embedded ? null : storedViewport)
  /** Live camera, mirrored out of onChange. The only thing teardown may persist. */
  // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
  const viewportRef = useRef(restoredViewportRef.current)
  /** Last camera actually written, so a commit that changes nothing is skipped. */
  // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
  const committedViewportRef = useRef(restoredViewportRef.current)
  const viewportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const setStoredViewportRef = useRef(setStoredViewport)

  useLayoutEffect(() => {
    setStoredViewportRef.current = setStoredViewport
  }, [setStoredViewport])

  const commitViewport = useCallback((): void => {
    viewportTimerRef.current = null
    const next = viewportRef.current
    if (next === null || sameViewport(next, committedViewportRef.current)) {
      return
    }
    committedViewportRef.current = next
    setStoredViewportRef.current(next)
  }, [])

  /**
   * Mirrors the camera out of onChange, throttled.
   *
   * Ignored while `isLoading`: Excalidraw fires onChange during init carrying
   * its default appState (origin, 100%), and recording that would overwrite the
   * stored camera with the origin before initialData has even been applied —
   * the same init-window hazard the serialize guard below exists for.
   */
  const recordViewport = useCallback(
    (appState: ViewportAppState & { isLoading?: boolean }): void => {
      // The tab state belongs to the note an embedded board sits in.
      if (embedded || appState.isLoading) {
        return
      }
      const next = viewportFromAppState(appState)
      if (!next) {
        return
      }
      viewportRef.current = next
      if (viewportTimerRef.current === null) {
        viewportTimerRef.current = setTimeout(commitViewport, VIEWPORT_SAVE_THROTTLE_MS)
      }
    },
    [commitViewport, embedded]
  )

  // Final write at teardown, from the REF — never from the API. On a tab switch
  // React destroys the Excalidraw child before this parent's cleanup runs, so by
  // then `getAppState()` describes a torn-down editor; that is the same reason
  // the serialize path checks `wrapperRef.isConnected`.
  useEffect(() => {
    return () => {
      if (viewportTimerRef.current !== null) {
        clearTimeout(viewportTimerRef.current)
        viewportTimerRef.current = null
      }
      commitViewport()
    }
  }, [commitViewport])

  /** What this editor last knew to be on disk; see `mergeStoredScene`. */
  const diskBaseRef = useRef<DiskBase>(diskBase([], {}))

  const loadInitialData = useCallback((): ExcalidrawInitialDataState | null => {
    const viewport = restoredViewportRef.current
    if (!initialScene) {
      // Never drawn on — but the user may still have panned or zoomed here, and
      // an empty canvas is the easiest place of all to get lost in.
      return viewport
        ? ({
            elements: [],
            appState: viewportAppState(viewport),
            scrollToContent: false
          } satisfies ExcalidrawInitialDataState)
        : null
    }
    // Reuse the single mount-time parse via the one-shot handoff so mount does
    // not pay a second JSON.parse while still releasing the parsed copy as soon
    // as Excalidraw consumes it.
    const parsed = initialSceneParse.take
      ? initialSceneParse.take()
      : // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- untyped JSON or persisted data narrowed at its boundary; fields are read defensively after
        (JSON.parse(initialScene) as ExcalidrawInitialDataState)
    diskBaseRef.current = diskBase(parsed.elements ?? [], parsed.appState)
    return {
      elements: parsed.elements ?? [],
      appState: { ...parsed.appState, ...(viewport ? viewportAppState(viewport) : {}) },
      files: sceneFilesForWebview(parsed.files),
      // `scrollToContent` runs AFTER the appState restore and would undo it, so
      // it stays the fallback for a tab that has no camera of its own yet.
      scrollToContent: viewport === null
    } satisfies ExcalidrawInitialDataState
  }, [initialScene, initialSceneParse])

  // An embedded board has no camera of its own, and `scrollToContent` only
  // centres the drawing at 100%: a sketch wider than the block would open
  // cropped. So it is framed whole, once, as soon as initialData has landed —
  // which can already have happened by the time the API reaches this effect.
  useEffect(() => {
    if (!api || !embedded) return undefined
    let framed = false
    const frame = (): void => {
      framed = true
      if (api.getSceneElements().length === 0) return
      api.scrollToContent(undefined, { fitToContent: true, animate: false })
    }
    if (!api.getAppState().isLoading) {
      frame()
      return undefined
    }
    return api.onChange((_elements, appState) => {
      if (!framed && !appState.isLoading) frame()
    })
  }, [api, embedded])

  // An image whose upload failed is not re-attempted on the very next save
  // (see canvas-externalize); a change in sync state — auth restored, network
  // back, sync resumed — is what makes it worth trying again. Subscribed
  // directly rather than through useSync so a sync tick does not re-render
  // this editor.
  useEffect(() => onSyncStatusChanged(() => retryCanvasAssetUploads()), [])

  // §5.6: a save whose scene is too large to sync is kept locally but never
  // pushed; surface it so the divergence is never silent.
  //
  // The signal fires on EVERY oversized save, and the scene is auto-saved
  // whenever anything on the canvas moves — so announcing it per event buried
  // the user under an endless stack of identical toasts while they worked
  // (#1625/C2). The announcement is therefore edge-triggered: once when the
  // canvas stops syncing, re-armed only after a save syncs again. The stable
  // toast id is the second line of defence — sonner replaces rather than
  // stacks, so even a repeat announcement can never pile up.
  //
  // That edge is remembered OUTSIDE this component (#1643): only the active tab
  // is mounted, so leaving the canvas destroys this editor and returning builds
  // a fresh one — a per-instance ref re-armed itself on every tab switch, and
  // the first save after mount is not the user's doing (a stored scene with
  // externalized images carries a `memryAssets` sidecar that serializeAsJSON
  // never writes back, so it always differs from what is on disk and always
  // saves). See canvas-too-large-notice for the exact scope.
  const announceSyncability = useCallback(
    (tooLarge: boolean): void => {
      if (!tooLarge) {
        rearmTooLargeNotice(canvasId)
        return
      }
      if (!claimTooLargeNotice(canvasId)) {
        return
      }
      toast.error(t('canvas.tooLargeToSync'), { id: `canvas-too-large-${canvasId}` })
    },
    [canvasId, t]
  )
  // The persister's save closure is built once per canvas, so it reads the
  // announcer through a ref rather than re-creating the persister on every
  // language change.
  const announceSyncabilityRef = useRef(announceSyncability)
  useEffect(() => {
    announceSyncabilityRef.current = announceSyncability
  }, [announceSyncability])
  // A failing save keeps the strokes pending and retries; the user is told once per canvas.
  const announceSaveFailedRef = useRef(() => {})
  useEffect(() => {
    announceSaveFailedRef.current = () =>
      toast.error(t('canvas.actionFailed'), { id: `canvas-save-failed-${canvasId}` })
  }, [canvasId, t])

  useEffect(() => {
    return onCanvasTooLarge((event) => {
      if (event.id === canvasId) {
        announceSyncabilityRef.current(true)
      }
    })
  }, [canvasId])

  const persisterRef = useRef<{ notifyChange: () => void; flush: () => Promise<void> } | null>(null)
  /** What the live-canvas registry asks of this editor's document; see `LiveCanvasHandle`. */
  const documentRef = useRef<Pick<LiveCanvasHandle, 'catchUp'> | null>(null)

  useEffect(() => {
    if (corrupt) {
      return undefined
    }
    // Shared by serialize and signature so a readable-scene check can never
    // drift between them: a signature taken from a scene the serializer would
    // refuse to read must not advance the dedupe baseline.
    const readableApi = (): ExcalidrawImperativeAPI | null => {
      const current = apiRef.current
      if (!current) {
        return null
      }
      // Teardown guard: on an in-session unmount (tab switch / close), React
      // destroys the Excalidraw child BEFORE this parent's effect cleanup
      // runs its flush — at which point getSceneElements() returns [] and we
      // would serialize (and persist) an empty scene, wiping the real one.
      // The wrapper node is already detached from the document by then, so
      // treat a disconnected wrapper as "torn down, not readable" (the
      // serialize contract's null case). During normal saves and the
      // beforeunload/quit flush the wrapper is still connected, so those
      // persist as before.
      if (!wrapperRef.current?.isConnected) {
        return null
      }
      // Init guard: Excalidraw applies initialData asynchronously after
      // mount (componentDidMount → initializeScene). Until that resolves,
      // getSceneElements() returns [] while appState.isLoading is true —
      // and the isConnected guard above does not cover this window (e.g.
      // StrictMode's simulated remount runs this effect's cleanup flush
      // with the wrapper still attached). Serializing here would persist
      // an empty scene over the stored one, so treat a still-loading
      // scene as not readable.
      if (current.getAppState().isLoading) {
        return null
      }
      return current
    }

    // The document bytes this editor last read or wrote, and that record's `updatedAt`, sent
    // with each save.
    let drawnOver = initialSha256
    let readAt = initialUpdatedAt

    /**
     * Takes in a save this editor did not make (#7409): the saved scene merged with what is
     * drawn here, which becomes what this editor saves over. Runs between saves only, on a read
     * newer than this editor's last save. False when it could not: the editor is gone or the
     * saved scene does not parse.
     */
    const takeIn = (stored: Canvas): boolean => {
      const liveApi = readableApi()
      if (!liveApi) return false
      if (stored.sha256 !== drawnOver) {
        let merged: ReturnType<typeof applySavedScene>
        try {
          merged = applySavedScene(liveApi, stored.scene, diskBaseRef.current)
        } catch (err) {
          log.error('Failed to take in a saved canvas scene; keeping this editor as it is', err)
          return false
        }
        drawnOver = stored.sha256
        diskBaseRef.current = merged.base
        // An element held under the user's hand differs from the save but is not this editor's
        // to save over it: the surface as it is now is the baseline, or the two editors would
        // save over each other until the gesture ends.
        const held = merged.heldPinned && !merged.keptLocal ? serializeScene() : null
        persister.rebase(held ?? normalizeStoredScene(stored.scene))
        // What this editor drew that the save does not have yet.
        if (merged.keptLocal) persister.notifyChange()
      }
      // Else a rename or a move: the scene this editor drew over is still the one on disk.
      readAt = stored.updatedAt
      return true
    }

    const serializeScene = (): string | null => {
      const liveApi = readableApi()
      if (!liveApi) {
        return null
      }
      try {
        return canonicalSceneJson(
          serializeAsJSON(
            liveApi.getSceneElements(),
            liveApi.getAppState(),
            liveApi.getFiles(),
            'local'
          )
        )
      } catch (err) {
        log.error('Failed to serialize canvas scene', err)
        trackRendererError('canvas_scene_serialize', err)
        return null
      }
    }

    const externalize = async (scene: string): Promise<string> => {
      try {
        return await externalizeSceneAssets(
          scene,
          canvasId,
          (input) => canvasService.uploadAsset(input),
          // One cheap question per save, ahead of any image bytes: a
          // signed-out or sync-less device keeps its images inline instead
          // of failing an upload per image per save (#1581).
          { canUpload: async () => (await canvasService.canUploadAsset()).canUpload }
        )
      } catch (err) {
        log.error('Failed to externalize canvas assets; saving scene as-is', err)
        trackRendererError('canvas_asset_externalize', err)
        // Fall back to the original scene — the pre-push size guard surfaces oversize saves.
        return scene
      }
    }

    /**
     * Saves `first`. A save refused because another editor saved since this one read takes that
     * save in and saves the merge (#7409). `written` is the serialized scene that was saved.
     */
    const saveOverReads = async (
      first: string
    ): Promise<{
      saved: Awaited<ReturnType<typeof canvasService.update>>
      written: string
      elements: readonly ExcalidrawElement[]
      appState: ReturnType<typeof documentAppState> | null
    }> => {
      let written = first
      for (let attempt = 1; ; attempt++) {
        const elements = apiRef.current?.getSceneElements() ?? []
        const appState = apiRef.current ? documentAppState(apiRef.current) : null
        try {
          const saved = await canvasService.update({
            id: canvasId,
            scene: await externalize(written),
            // Advisory entity refs are derived from the same scene, so the dedupe
            // key (scene string) still governs whether a save runs.
            entityRefs: extractEntityRefs(elements),
            expectedSha256: drawnOver,
            // The last try goes without it: a save that races every try is kept as a copy.
            expectedUpdatedAt: attempt < SAVE_ATTEMPTS ? readAt : undefined
          })
          return { saved, written, elements, appState }
        } catch (err) {
          if (attempt >= SAVE_ATTEMPTS || !isCanvasConflict(err)) throw err
          const stored = await canvasService.get(canvasId)
          if (!stored || stored.unreadable) throw err
          const tookIn = takeIn(stored)
          const merged = tookIn ? serializeScene() : null
          if (merged === null) {
            if (tookIn) throw err
            // Nothing to merge into: the editor is closing, or the saved scene does not parse.
            // The last try goes unguarded over the scene this editor read, so main keeps the
            // other save as a conflict copy and writes these strokes, as before #7409.
            attempt = SAVE_ATTEMPTS - 1
            continue
          }
          written = merged
        }
      }
    }

    const persister = createScenePersister({
      // Cheap gate in front of the serialize below: onChange fires for pan and
      // zoom too, and without this every 800 ms of idle panning paid a full
      // serializeAsJSON (inline image data URLs included) just to discover the
      // string was unchanged. Null on any failure — never "unchanged".
      signature: () => {
        const liveApi = readableApi()
        if (!liveApi) {
          return null
        }
        try {
          return computeSceneSignature({
            elements: liveApi.getSceneElements(),
            files: liveApi.getFiles(),
            // serializeAsJSON exports only a few appState keys; running it
            // over an empty scene yields exactly those, without paying for
            // elements or files.
            appStateJson: serializeAsJSON([], liveApi.getAppState(), {}, 'local')
          })
        } catch (err) {
          log.error('Failed to fingerprint canvas scene; falling back to a full serialize', err)
          return null
        }
      },
      serialize: serializeScene,
      save: async (scene) => {
        const { saved, written, elements, appState } = await saveOverReads(scene)
        drawnOver = saved.sha256
        readAt = saved.updatedAt
        diskBaseRef.current = diskBase(elements, appState)
        // The only signal that carries BOTH edges: the too-large event fires
        // for oversized saves only, so a save that syncs again is what re-arms
        // the announcement above.
        announceSyncabilityRef.current(saved.tooLarge)
        return written
      },
      debounceMs: SCENE_SAVE_DEBOUNCE_MS,
      // Lazily normalized on the first persist so mount does not pay a third
      // JSON.parse + JSON.stringify(null, 2) before any edit or flush occurs.
      lastSavedScene: () => normalizeStoredScene(initialScene),
      onError: (err) => {
        log.error('Failed to save canvas scene', err)
        // The persister keeps the change pending and retries, but a failing
        // save is silent data loss in the making — it must reach telemetry.
        trackRendererError('canvas_scene_save', err)
        announceSaveFailedRef.current()
      }
    })
    // PR #747 lesson: the debounce window must survive quit. The registry's
    // flush runs on the main process's app:request-flush handshake and on
    // beforeunload, so the last strokes are persisted before shutdown/reload.
    // An embedded board is keyed per instance: the same canvas can be open in
    // its tab and in any number of notes at once, and a shared key would let
    // the first of them to unmount unregister the others' flush.
    const registryKey = embedded
      ? `canvas:${canvasId}:embed:${embedInstanceId}`
      : `canvas:${canvasId}`
    registerPendingSave(registryKey, () => persister.flush())
    persisterRef.current = persister
    documentRef.current = {
      catchUp: (updatedAt, read) =>
        persister.exclusive(async () => {
          // This editor's own save, or one it already took in.
          if (updatedAt <= readAt) return
          const stored = await read()
          if (!stored || stored.unreadable) {
            log.warn(`Canvas ${canvasId} could not be read to take in a save; keeping this editor`)
            return
          }
          // The window's one read can predate a save this editor made since. A save from a
          // device whose clock is behind is taken in when this editor's own save is refused.
          if (stored.updatedAt > readAt) takeIn(stored)
        })
    }
    return () => {
      unregisterPendingSave(registryKey)
      void persister.flush()
      persisterRef.current = null
      documentRef.current = null
    }
  }, [canvasId, initialScene, initialSha256, initialUpdatedAt, corrupt, embedded, embedInstanceId])

  /**
   * Excalidraw's link bubble prints `element.link` verbatim, so a link to a note
   * reads as `memry://note/s5b2qadr6tg4`. There is no prop to change what it
   * renders, so the text is swapped in place once the bubble appears, using the
   * title the href carries. If Excalidraw ever renames that class the swap stops
   * happening and the URL shows again — the pre-existing behaviour, not a break.
   */
  useEffect(() => {
    const wrapper = wrapperRef.current
    if (!wrapper || corrupt || typeof MutationObserver === 'undefined') return undefined

    const setText = (anchor: HTMLAnchorElement, label: string): void => {
      if (anchor.isConnected && anchor.textContent !== label) {
        anchor.textContent = label
      }
    }

    const relabel = (): void => {
      for (const anchor of wrapper.querySelectorAll<HTMLAnchorElement>(HYPERLINK_ANCHOR_SELECTOR)) {
        // `href` is resolved by the DOM (and a custom scheme survives it); the
        // attribute is what Excalidraw actually wrote.
        const href = anchor.getAttribute('href')
        const label = linkBubbleLabel(href)
        if (label) {
          setText(anchor, label)
          continue
        }

        // An element link ("link to object") reads as the app's own URL with
        // ?element=<id>. Excalidraw elements have no name, so the target is
        // read out of the live scene instead: a card is named by the item it
        // shows, a shape by the text on it.
        const action = resolveCanvasLink(href, window.location.href)
        if (action.kind !== 'element') {
          continue
        }
        // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- Excalidraw's element/appState types are wider than the structural subset this module reads, narrowed at the library boundary
        const elements = (apiRef.current?.getSceneElements() ?? []) as unknown as LabelElement[]
        const target = elementLinkTarget(action.elementId, elements)

        if (target.kind === 'text') {
          setText(anchor, truncateLabel(target.text))
          continue
        }
        if (target.kind === 'shape') {
          setText(anchor, t('canvas.link.shapeTarget'))
          continue
        }
        if (target.kind === 'missing') {
          setText(anchor, t('canvas.link.missingTarget'))
          continue
        }
        // A card costs one read. Writing a placeholder first and the title
        // second would feed this observer its own mutation forever (placeholder
        // → title → relabel → placeholder → …), so nothing is written until the
        // title is known, and it is remembered so every later relabel writes
        // the SAME text and the loop terminates.
        const cardKey = `${target.entityType}:${target.entityId}`
        const known = cardTitles.current.get(cardKey)
        if (known) {
          setText(anchor, known)
          continue
        }
        void lookupCardTitle(target.entityType, target.entityId).then((title) => {
          if (!title) return
          cardTitles.current.set(cardKey, truncateLabel(title))
          setText(anchor, truncateLabel(title))
        })
      }
    }

    relabel()
    const observer = new MutationObserver(relabel)
    observer.observe(wrapper, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [corrupt, t])

  // Agent MCP writes to THIS canvas must reach this live instance rather than a
  // headless read-modify-write, or our next autosave overwrites them (#916 §2e).
  // Main is told which window owns the canvas so it can route the write here.
  // A board in view mode stays out of it (see `embed`).
  useEffect(() => {
    if (!api || corrupt || viewMode) return undefined

    const handle: LiveCanvasHandle = {
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- Excalidraw's element/appState types are wider than the structural subset this module reads, narrowed at the library boundary
      getElements: () => api.getSceneElements() as unknown as SceneEditElement[],
      updateScene: (elements) => {
        api.updateScene({
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Excalidraw wants its branded ordered-element type; the scene model is structurally identical but not nominally typed
          elements: elements as never,
          captureUpdate: CaptureUpdateAction.IMMEDIATELY
        })
      },
      flush: async () => {
        await persisterRef.current?.flush()
      },
      // Through the ref: the document is rebuilt when the editor is handed a new read.
      catchUp: async (updatedAt, read) => {
        await documentRef.current?.catchUp(updatedAt, read)
      }
    }
    registerLiveCanvas(canvasId, handle)
    void canvasService.liveOpened(canvasId)

    return () => {
      unregisterLiveCanvas(canvasId, handle)
      void canvasService.liveClosed(canvasId)
    }
  }, [api, canvasId, corrupt, viewMode])

  useImperativeHandle(
    ref,
    () => ({
      flush: async () => {
        await persisterRef.current?.flush()
      }
    }),
    []
  )

  // The library is vault-global, not per canvas: Excalidraw keeps one shared
  // collection, and this editor remounts per canvas id, so anything held in
  // component state would be lost on the next tab switch. The adapter is
  // rebuilt per mount but reads from the vault, so that remount is harmless.
  const libraryAdapter = useMemo(
    () =>
      createVaultLibraryAdapter({
        list: () => canvasService.libraryList(),
        save: (libraryItems) => canvasService.librarySave(libraryItems),
        onError: (err, operation) => {
          log.error(`Failed to ${operation} canvas library`, err)
          trackRendererError(`canvas_library_${operation}`, err)
          if (operation === 'save') {
            // A failed load leaves the panel as-is and retries on the next
            // save; a failed save means the user's import is not on disk, so
            // only that one is worth interrupting them for.
            toast.error(t('canvas.libraryStoreFailed'))
          }
        }
      }),
    [t]
  )

  useHandleLibrary({ excalidrawAPI: api, adapter: libraryAdapter })

  /**
   * Opens the vault item a `memry://` link points at.
   *
   * Kinds that get a tab of their own (a note, a filed binary) are read first:
   * the item may have been deleted since the link was drawn, and a note tab
   * whose entity is gone opens blank with no way back to what went wrong. The
   * singleton views (Tasks, Inbox, Calendar) open regardless of whether their
   * focus target still exists, so they are not worth the round trip.
   *
   * A HEADING anchor on the link is consumed here rather than in
   * `tabFromMemryHref`, which deliberately says only WHICH item to open: where
   * inside it to land is the opening page's business, and the note page already
   * takes a heading through `viewState.headingText` (matched by text, trimmed
   * and case-folded, once its own editor has produced headings). Text is the
   * only anchor a link written into a canvas can carry — the file outlives the
   * document that produced it, and block ids do not. A BLOCK anchor is
   * therefore ignored: it would name a block this device has never minted.
   */
  const openMemryTarget = useCallback(
    async (href: string): Promise<void> => {
      const parsed = parseMemryHref(href)
      if (!parsed) return

      let title: string | undefined
      if (parsed.kind === 'note' || parsed.kind === 'file') {
        const item =
          parsed.kind === 'file'
            ? await notesService.getFile(parsed.id).catch(() => null)
            : await notesService.get(parsed.id).catch(() => null)
        if (!item) {
          toast.error(t('canvas.link.itemMissing'))
          return
        }
        title = item.title
      }

      const tab = tabFromMemryHref(href, { title, now: Date.now() })
      if (!tab) {
        toast.error(t('canvas.link.itemMissing'))
        return
      }

      const heading =
        parsed.kind === 'note' && parsed.anchor?.type === 'heading' ? parsed.anchor.text : null

      openTab(heading ? { ...tab, viewState: { ...tab.viewState, headingText: heading } } : tab)
    },
    [openTab, t]
  )

  /**
   * Every link click on this canvas is ours. Excalidraw's fallback ends in
   * `window.open(undefined, target)` + `newWindow.location = url`, which under
   * Electron either does nothing at all (the real URL never reaches the
   * main-process allowlist, so `newWindow` is null) or — for its own element
   * links, when `isLocalLink` matches — assigns `window.location` and reloads
   * the entire app. Preventing the event's default is what disables both.
   */
  const openHref = useCallback(
    (href: string | null | undefined): void => {
      const action = resolveCanvasLink(href, window.location.href)

      switch (action.kind) {
        case 'memry':
          void openMemryTarget(action.href)
          return
        case 'element': {
          const canvasApi = apiRef.current
          if (!canvasApi) return
          const target = canvasApi.getSceneElements().find((el) => el.id === action.elementId)
          if (!target) {
            toast.error(t('canvas.link.elementMissing'))
            return
          }
          canvasApi.scrollToContent(target, { fitToContent: true, animate: true })
          canvasApi.updateScene({
            appState: { selectedElementIds: { [action.elementId]: true } },
            captureUpdate: CaptureUpdateAction.EVENTUALLY
          })
          return
        }
        case 'external':
          // The shell's allowlist is the single gate on which schemes leave the app.
          openLink(action.url)
          return
        case 'ignore':
          return
      }
    },
    [openMemryTarget, t]
  )

  const handleLinkOpen = useCallback<
    NonNullable<React.ComponentProps<typeof Excalidraw>['onLinkOpen']>
  >(
    (element, event) => {
      event.preventDefault()
      openHref(element.link)
    },
    [openHref]
  )

  /** Opens the "Link to item" picker for the current selection (see `resolveLinkTarget`). */
  const openLinkPicker = useCallback((): void => {
    const canvasApi = apiRef.current
    if (!canvasApi) return

    const target = resolveLinkTarget(canvasApi)
    if (target.kind !== 'shape') {
      toast.error(
        target.kind === 'card' ? t('canvas.link.cardsCannotLink') : t('canvas.link.selectOneShape')
      )
      return
    }

    setLinkTargetId(target.elementId)
    setLinkPickerOpen(true)
  }, [t])

  /** Writes the chosen item's href onto the shape the picker was opened for. */
  const applyLink = useCallback(
    (href: string): void => {
      const canvasApi = apiRef.current
      const targetId = linkTargetId
      if (!canvasApi || !targetId) return

      const elements = canvasApi.getSceneElements()
      if (!elements.some((el) => el.id === targetId)) {
        // Deleted while the picker was open.
        toast.error(t('canvas.link.elementMissing'))
        return
      }

      canvasApi.updateScene({
        elements: elements.map((el) => (el.id === targetId ? { ...el, link: href } : el)),
        captureUpdate: CaptureUpdateAction.IMMEDIATELY
      })
      // updateScene does not run the editor's onChange, so the persister has to
      // be told or the link would sit unsaved until the next unrelated edit.
      persisterRef.current?.notifyChange()
      toast.success(t('canvas.link.linked'))
    },
    [linkTargetId, t]
  )

  /**
   * Excalidraw's own "Create link" action — the chain button under Actions, and
   * Cmd/Ctrl+K — only knows how to take a typed address. It works by setting
   * `appState.showHyperlinkPopup` to "editor", which reaches us through
   * onChange, so the button can be answered with our item picker instead of
   * its URL box without touching Excalidraw's DOM.
   *
   * Its "info" popup is left alone: that is where an existing link's edit and
   * remove buttons live, and removing a link stays Excalidraw's job.
   */
  const interceptLinkEditor = useCallback(
    (appState: { showHyperlinkPopup: false | 'info' | 'editor' }): void => {
      if (appState.showHyperlinkPopup !== 'editor') {
        linkEditorHandledRef.current = false
        return
      }
      // onChange fires repeatedly while the popup is open; act once per opening.
      if (linkEditorHandledRef.current) return
      linkEditorHandledRef.current = true

      apiRef.current?.updateScene({
        appState: { showHyperlinkPopup: false },
        captureUpdate: CaptureUpdateAction.NEVER
      })
      openLinkPicker()
    },
    [openLinkPicker]
  )

  /**
   * The change work, mirrored so `handleChange` can close over nothing.
   *
   * A dependency list would not do: `interceptLinkEditor` depends on
   * `openLinkPicker`, which depends on `t`, whose identity react-i18next only
   * holds across ordinary renders — one unstable link is enough to churn the
   * prop, and this is the prop that must never churn.
   */
  const changeHandlersRef = useRef({ recordViewport, interceptLinkEditor, viewMode })
  useLayoutEffect(() => {
    changeHandlersRef.current = { recordViewport, interceptLinkEditor, viewMode }
  }, [recordViewport, interceptLinkEditor, viewMode])

  // Stable for the same reason `handleApi` is: `onChange` is shallow-compared
  // by Excalidraw's memo, and it is the half of the loop that writes state.
  const handleChange = useCallback<
    NonNullable<React.ComponentProps<typeof Excalidraw>['onChange']>
  >((_elements, appState) => {
    // View mode cannot change the scene, yet Excalidraw still reports every
    // pan and zoom; the first such report after mount would pay for a save
    // whenever the stored bytes differ from this build's serialization.
    if (!changeHandlersRef.current.viewMode) persisterRef.current?.notifyChange()
    changeHandlersRef.current.recordViewport(appState)
    changeHandlersRef.current.interceptLinkEditor(appState)
  }, [])

  // "Suggest groups" sits beside the library button. Only in a canvas tab (an
  // embedded board is a view into a note, not a place to reorganise) and only
  // while the local embedding model is on. Stable identity for the same memo
  // reason as `handleApi`.
  const { enabled: embeddingsEnabled } = useAISettingsContext()
  const showClusterSuggest = !embedded && embeddingsEnabled && api !== null
  const renderTopRightUI = useCallback(
    (_isMobile: boolean, appState: { viewModeEnabled: boolean }): React.JSX.Element | null =>
      showClusterSuggest && !appState.viewModeEnabled && apiRef.current ? (
        <CanvasClusterSuggest
          api={apiRef.current}
          onSceneMutated={() => persisterRef.current?.notifyChange()}
        />
      ) : null,
    [showClusterSuggest]
  )

  // Excalidraw's own toolbar/menu i18n comes from its bundled translations via
  // langCode — independent of Memry's i18n and i18n:check; we do not translate
  // Excalidraw's internal UI ourselves.
  const langCode = useMemo(
    () => pickExcalidrawLangCode(getI18n().language, languages, defaultLang.code),
    []
  )

  if (corrupt) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center">
        <p className="text-sm text-destructive">{t('canvas.corruptScene')}</p>
      </div>
    )
  }

  // Cmd/Ctrl+S (and Cmd/Ctrl+Shift+S) would reach Excalidraw's document-level
  // keydown listener and open its save-to-disk file dialog — file semantics
  // that don't exist here: the scene autosaves into the vault. Intercept in
  // the capture phase (Excalidraw listens on document in the bubble phase),
  // flush any pending change, and confirm the autosave instead.
  const handleKeyDownCapture = (event: React.KeyboardEvent): void => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && !event.altKey) {
      event.preventDefault()
      event.stopPropagation()
      void persisterRef.current?.flush()
      toast.success(t('canvas.savedToVault'))
      return
    }
    // Cmd/Ctrl+Shift+K opens the item picker for the selected shape. Caught in
    // the capture phase for the same reason Cmd+S is: Excalidraw listens on
    // document and would otherwise act on the key first.
    if (
      (event.metaKey || event.ctrlKey) &&
      event.shiftKey &&
      event.key.toLowerCase() === 'k' &&
      !event.altKey
    ) {
      event.preventDefault()
      event.stopPropagation()
      openLinkPicker()
    }
  }

  return (
    <InsideCanvasSurfaceContext.Provider value>
      <div
        ref={wrapperRef}
        className="relative h-full w-full"
        data-canvas-editor={canvasId}
        onKeyDownCapture={handleKeyDownCapture}
      >
        <Excalidraw
          excalidrawAPI={handleApi}
          initialData={loadInitialData}
          // The vault is the only store: hide Excalidraw's own file actions
          // (open .excalidraw, save to disk) so they can't bypass — or, via
          // loadScene, silently replace — the vault-persisted scene.
          UIOptions={{
            canvasActions: {
              export: false,
              loadScene: false,
              saveToActiveFile: false
            }
          }}
          onChange={handleChange}
          onLinkOpen={handleLinkOpen}
          renderTopRightUI={renderTopRightUI}
          // Controlled only when embedded, where the block's Edit/Done owns it:
          // a defined value also hides Excalidraw's own view-mode toggle, which
          // a canvas tab keeps.
          viewModeEnabled={embedded ? viewMode : undefined}
          // Three Memry themes exist (light/dark/white); anything not dark maps
          // to Excalidraw's light theme.
          theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
          langCode={langCode}
        />
        {api ? (
          <>
            <CanvasCardLayer
              excalidrawAPI={api}
              wrapperRef={wrapperRef}
              onSceneMutated={() => persisterRef.current?.notifyChange()}
              openAddCardRef={openAddCardRef}
              extraActions={
                viewMode ? null : (
                  <button
                    type="button"
                    onClick={() => setLayoutOpen(true)}
                    data-testid="canvas-layout-by-property"
                    className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-medium text-text-secondary shadow-sm transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <LayoutGrid className="size-3.5" aria-hidden="true" />
                    {t('canvas.frame.layoutAction')}
                  </button>
                )
              }
            />
            {/* Frames bound to a tag or property value: chips, and the
                metadata writes a card entering one of them triggers. */}
            <CanvasFrameLayer
              excalidrawAPI={api}
              editable={!viewMode}
              onSceneMutated={() => persisterRef.current?.notifyChange()}
              layoutOpen={layoutOpen}
              onLayoutOpenChange={setLayoutOpen}
            />
            {/* A saved mind map's boxes keep their href out of `element.link`,
                where the library would paint a glyph on every one of them; this
                is the affordance they carry instead. */}
            <CanvasNodeLinkLayer excalidrawAPI={api} wrapperRef={wrapperRef} onOpen={openHref} />
            {embedded ? null : (
              <CanvasCommandOwner
                openAddCardRef={openAddCardRef}
                openLayout={() => setLayoutOpen(true)}
                openLinkPicker={openLinkPicker}
              />
            )}
          </>
        ) : null}
        <CanvasLinkDialog
          open={linkPickerOpen}
          onOpenChange={setLinkPickerOpen}
          onPick={(href) => applyLink(href)}
        />
      </div>
    </InsideCanvasSurfaceContext.Provider>
  )
}
