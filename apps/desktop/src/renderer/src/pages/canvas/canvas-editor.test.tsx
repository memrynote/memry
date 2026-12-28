/**
 * CanvasEditor persistence-safety tests.
 *
 * jsdom cannot host the real Excalidraw (no layout, no canvas), so the
 * component is stubbed with a controllable imperative API. The subject here is
 * the serialize/flush safety net around it:
 *
 * 1. The init-window wipe (regression): Excalidraw applies initialData
 *    asynchronously, so right after mount getSceneElements() is [] while
 *    appState.isLoading is true. StrictMode's simulated remount runs the
 *    persistence effect's cleanup flush inside that window with the wrapper
 *    still connected — without the isLoading serialize guard that flush
 *    persisted an EMPTY scene over the stored drawing.
 * 2. Cmd/Ctrl+S must flush to the vault and never reach Excalidraw's
 *    save-to-disk file dialog.
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { commands } from '../../../../generated/bindings'

import { buildMindMap } from '@/components/note/mind-map'
import { mindMapDestinations } from '@/components/note/mind-map/mind-map-destination'
import { mintSnapshotElements } from '@/components/note/mind-map/mind-map-snapshot'
import type { MindMapBoxElement, MindMapElement } from '@/components/note/mind-map/mind-map-types'
import { CanvasEditor } from './canvas-editor'
import { clearCardTitleCache } from './canvas-link-target-title'
import { resetTooLargeNotices } from './canvas-too-large-notice'

interface FakeApi {
  getSceneElements: () => unknown[]
  getAppState: () => Record<string, unknown>
  onChange: (listener: () => void) => () => void
  getFiles: () => Record<string, unknown>
  scrollToContent: (...args: unknown[]) => void
  updateScene: (...args: unknown[]) => void
}

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  toastSuccess: vi.fn(),
  // Mutable fake-Excalidraw state each test drives to simulate init phases.
  api: {
    elements: [] as unknown[],
    isLoading: true,
    selectedElementIds: {},
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- the widening is needed: tsc infers `false`, so the tests' later assignments of 'info'/'editor' fail to typecheck
    showHyperlinkPopup: false as false | 'info' | 'editor',
    /** The camera onChange reports. `null` = pre-init, no camera in appState. */
    viewport: null as { scrollX: number; scrollY: number; zoom: { value: number } } | null
  },
  dispatch: vi.fn(),
  getTab: vi.fn(() => ({ viewState: {} })),
  identity: { tabId: 't1', groupId: 'g1', entityId: 'c1' } as {
    tabId: string
    groupId: string
    entityId?: string
  } | null,
  linkDialogProps: {} as Record<string, unknown>,
  onChange: null as (() => void) | null,
  excalidrawProps: {} as Record<string, unknown>,
  liveOpened: vi.fn(),
  liveClosed: vi.fn(),
  // Mirrors the real serializeAsJSON's formatting — `JSON.stringify(data,
  // null, 2)`. The dedupe baseline is compared byte-for-byte against this
  // output, so a compact fake would hide the very mismatch these tests cover.
  serializeAsJSON: vi.fn((elements: unknown[], ..._rest: unknown[]) =>
    JSON.stringify({ elements }, null, 2)
  ),
  openTab: vi.fn(),
  toastError: vi.fn(),
  scrollToContent: vi.fn(),
  updateScene: vi.fn(),
  noteGet: vi.fn(),
  fileGet: vi.fn(),
  taskGet: vi.fn(),
  eventGet: vi.fn(),
  /** Live `canvas:too-large` subscribers, so a test can fire the event. */
  tooLargeListeners: new Set<(event: { id: string }) => void>()
}))

vi.mock('@excalidraw/excalidraw', () => ({
  Excalidraw: (props: {
    excalidrawAPI: (api: FakeApi) => void
    onChange: () => void
    [key: string]: unknown
  }) => {
    mocks.excalidrawProps = props
    // The real Excalidraw passes (elements, appState, files); the editor reads
    // appState from it, so the fake has to hand one over too.
    mocks.onChange = () => {
      ;(props.onChange as unknown as (e: unknown[], a: unknown, f: unknown) => void)(
        mocks.api.elements,
        {
          showHyperlinkPopup: mocks.api.showHyperlinkPopup,
          isLoading: mocks.api.isLoading,
          ...mocks.api.viewport
        },
        {}
      )
    }
    // The real Excalidraw hands out its imperative API on mount — long before
    // initialData is applied. A child effect still runs before the parent's
    // persistence effect, so the ordering under test is preserved (calling it
    // during render would be a cross-component setState → render loop).
    React.useEffect(() => {
      props.excalidrawAPI({
        getSceneElements: () => mocks.api.elements,
        getAppState: () => ({
          isLoading: mocks.api.isLoading,
          selectedElementIds: mocks.api.selectedElementIds,
          // The camera and the tool, which the node-link overlay reads before
          // it will answer a hover. Identity camera: a client point is a scene
          // point, so a test can aim at an element's own coordinates.
          activeTool: { type: 'selection' },
          selectedElementsAreBeingDragged: false,
          resizingElement: null,
          offsetLeft: 0,
          offsetTop: 0,
          scrollX: 0,
          scrollY: 0,
          zoom: { value: 1 }
        }),
        // The overlay re-answers its hover on every committed change; nothing
        // in these suites drives one, so the subscription only has to exist.
        onChange: () => () => {},
        getFiles: () => ({}),
        scrollToContent: (...args: unknown[]) => mocks.scrollToContent(...args),
        updateScene: (...args: unknown[]) => mocks.updateScene(...args)
      })
      // oxlint-disable-next-line react/exhaustive-deps -- mount-only, like the real API handoff
    }, [])
    return <div data-testid="excalidraw" />
  },
  serializeAsJSON: (elements: unknown[], ...rest: unknown[]) =>
    mocks.serializeAsJSON(elements, ...rest),
  // The identity camera the fake appState describes, so the overlay's hit test
  // can be aimed with plain element coordinates.
  viewportCoordsToSceneCoords: (point: { clientX: number; clientY: number }) => ({
    x: point.clientX,
    y: point.clientY
  }),
  languages: [],
  defaultLang: { code: 'en' },
  // Library persistence is covered by the adapter's own tests; here it only
  // needs to exist so the hook call does not blow up the component.
  useHandleLibrary: () => {},
  CaptureUpdateAction: { EVENTUALLY: 'eventually', IMMEDIATELY: 'immediately', NEVER: 'never' }
}))
vi.mock('@excalidraw/excalidraw/index.css', () => ({}))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))
vi.mock('react-i18next', () => ({ getI18n: () => ({ language: 'en' }) }))
vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => mocks.toastError(...args),
    success: (...args: unknown[]) => mocks.toastSuccess(...args)
  }
}))
vi.mock('@/services/canvas-service', () => ({
  canvasService: {
    update: (...args: unknown[]) => mocks.update(...args),
    uploadAsset: vi.fn(),
    canUploadAsset: vi.fn(async () => ({ canUpload: true })),
    liveOpened: (...args: unknown[]) => mocks.liveOpened(...args),
    liveClosed: (...args: unknown[]) => mocks.liveClosed(...args)
  },
  // Keeping two editors of one canvas in step has its own suite (canvas-two-editors.test.tsx).
  onCanvasUpdated: () => () => {},
  onCanvasTooLarge: (callback: (event: { id: string }) => void) => {
    mocks.tooLargeListeners.add(callback)
    return () => mocks.tooLargeListeners.delete(callback)
  }
}))
vi.mock('./canvas-card-overlay', () => ({ CanvasCardLayer: () => null }))
vi.mock('./canvas-frame-layer', () => ({ CanvasFrameLayer: () => null }))
vi.mock('@/contexts/tabs', () => ({
  useTabActions: () => ({ openTab: mocks.openTab }),
  // The camera lives in the owning tab's viewState, so the view-state hooks
  // need a dispatch/getTab pair even in the suites that never look at it.
  useTabActionsOptional: () => ({ dispatch: mocks.dispatch, getTab: mocks.getTab })
}))
vi.mock('@/contexts/tabs/tab-identity', () => ({ useTabIdentity: () => mocks.identity }))
// The link picker is mounted (closed) alongside Excalidraw, so its data
// sources have to exist even for the suites that never open it.
// The picker's own rows are covered by canvas-link-candidates.test.ts; here the
// subject is the wiring, so the dialog is a prop recorder.
vi.mock('./canvas-link-dialog', () => ({
  CanvasLinkDialog: (props: Record<string, unknown>) => {
    mocks.linkDialogProps = props
    return null
  }
}))
vi.mock('@/hooks/use-projects-list', () => ({
  useProjectsList: () => ({ projects: [], isLoading: false })
}))
vi.mock('@/services/search-service', () => ({
  searchService: { quick: () => Promise.resolve({ results: [], queryTimeMs: 0 }) }
}))
vi.mock('@/services/calendar-service', () => ({
  calendarService: {
    searchEvents: () => Promise.resolve({ events: [] }),
    getEvent: (...args: unknown[]) => mocks.eventGet(...args)
  }
}))
vi.mock('@/services/tasks-service', () => ({
  tasksService: { get: (...args: unknown[]) => mocks.taskGet(...args) },
  onProjectUpdated: () => () => {}
}))
vi.mock('@/services/notes-service', () => ({
  notesService: {
    get: (...args: unknown[]) => mocks.noteGet(...args),
    getFile: (...args: unknown[]) => mocks.fileGet(...args),
    getFolders: async () => []
  }
}))
vi.mock('@/lib/save-registry', () => ({
  registerPendingSave: vi.fn(),
  unregisterPendingSave: vi.fn()
}))
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))
// The editor unblocks previously-failed asset uploads on a sync state change; the
// subscription only has to exist for these suites.
vi.mock('@/services/sync-service', () => ({ onSyncStatusChanged: () => () => {} }))
vi.mock('./canvas-externalize', () => ({
  externalizeSceneAssets: (scene: string) => Promise.resolve(scene)
}))

const STORED_SCENE = JSON.stringify({ elements: [{ id: 'stroke-1', type: 'freedraw' }] })

/**
 * The same ink as it comes back from `canvas:get`: main injects the
 * `memryAssets` asset sidecar and re-emits the document compactly, so the
 * stored string is never byte-identical to what serializeAsJSON produced.
 */
const STORED_SCENE_WITH_SIDECAR = JSON.stringify({
  elements: [{ id: 'stroke-1', type: 'freedraw' }],
  memryAssets: [
    {
      fileId: 'file-1',
      contentHash: 'abc123',
      mimeType: 'image/png',
      byteLength: 42
    }
  ]
})

/** Drives the fake Excalidraw through "initialData has been applied". */
function finishInit(): void {
  mocks.api.elements = [{ id: 'stroke-1', type: 'freedraw' }]
  mocks.api.isLoading = false
}

describe('CanvasEditor persistence safety', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.update.mockReset().mockResolvedValue({ id: 'c1' })
    mocks.toastSuccess.mockReset()
    mocks.serializeAsJSON.mockClear()
    mocks.api.elements = []
    mocks.api.isLoading = true
    mocks.api.selectedElementIds = {}
    mocks.api.showHyperlinkPopup = false
    mocks.onChange = null
    // The editor reports live-canvas ownership to main so agent writes can be
    // routed to this instance (#916); this suite only needs the calls to land.
    mocks.liveOpened.mockReset().mockResolvedValue({ ok: true })
    mocks.liveClosed.mockReset().mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('never persists the empty init-window scene on a StrictMode remount (wipe regression)', async () => {
    // StrictMode mounts, runs effects, then simulates a remount: cleanup (which
    // flushes the persister) runs while the wrapper is still connected and the
    // fake scene is still in its pre-init state ([] + isLoading).
    render(
      <React.StrictMode>
        <CanvasEditor
          canvasId="c1"
          initialSha256={null}
          initialUpdatedAt={1}
          initialScene={STORED_SCENE}
        />
      </React.StrictMode>
    )
    await act(async () => {
      await vi.runAllTimersAsync()
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('persists a changed scene after init completes', async () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)
    finishInit()
    act(() => mocks.onChange?.())
    await act(async () => {
      await vi.runAllTimersAsync()
    })
    expect(mocks.update).toHaveBeenCalledTimes(1)
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'c1',
        scene: JSON.stringify({ elements: mocks.api.elements }, null, 2)
      })
    )
  })

  it('does not re-save a stored scene carrying the memryAssets sidecar (no edit)', async () => {
    // Excalidraw fires onChange of its own accord once initialData is applied.
    // Before the baseline was normalized, that first persist compared a fresh
    // serializeAsJSON output against the sidecar-carrying, compactly re-emitted
    // stored string, "found" a change, and rewrote + re-synced the scene on
    // every canvas tab visit.
    render(
      <CanvasEditor
        canvasId="c1"
        initialSha256={null}
        initialUpdatedAt={1}
        initialScene={STORED_SCENE_WITH_SIDECAR}
      />
    )
    finishInit()
    act(() => mocks.onChange?.())
    await act(async () => {
      await vi.runAllTimersAsync()
    })

    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('Cmd+S flushes to the vault and never reaches Excalidraw', async () => {
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )
    finishInit()
    act(() => mocks.onChange?.())

    const documentKeydown = vi.fn()
    document.addEventListener('keydown', documentKeydown)
    try {
      const wrapper = container.querySelector('[data-canvas-editor="c1"]')!
      const prevented = !fireEvent.keyDown(wrapper.querySelector('[data-testid="excalidraw"]')!, {
        key: 's',
        metaKey: true
      })
      // Flushed immediately — no 800ms debounce wait.
      await act(async () => {
        await Promise.resolve()
      })
      expect(prevented).toBe(true)
      expect(documentKeydown).not.toHaveBeenCalled()
      expect(mocks.update).toHaveBeenCalledTimes(1)
      expect(mocks.toastSuccess).toHaveBeenCalledWith('canvas.savedToVault')
    } finally {
      document.removeEventListener('keydown', documentKeydown)
    }
  })

  it('does not re-serialize the scene when only the viewport moved (pan/zoom)', async () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)
    finishInit()

    // A real edit: serialized once and written.
    act(() => mocks.onChange?.())
    await act(async () => {
      await vi.runAllTimersAsync()
    })
    expect(mocks.update).toHaveBeenCalledTimes(1)

    // Full-scene serializes only — the appState fingerprint probe passes [].
    const sceneSerializes = (): number =>
      mocks.serializeAsJSON.mock.calls.filter((call) => call[0].length > 0).length
    const before = sceneSerializes()
    expect(before).toBeGreaterThan(0)

    // Pan/zoom fires onChange but leaves every element untouched. Before the
    // signature gate each of these paid a full serializeAsJSON (multi-MB with
    // inline images) purely to discover the string was identical.
    act(() => mocks.onChange?.())
    await act(async () => {
      await vi.runAllTimersAsync()
    })
    act(() => mocks.onChange?.())
    await act(async () => {
      await vi.runAllTimersAsync()
    })

    expect(sceneSerializes()).toBe(before)
    expect(mocks.update).toHaveBeenCalledTimes(1)
  })

  it('saves over the bytes it read, then over the bytes it wrote', async () => {
    mocks.update.mockReset().mockResolvedValue({ id: 'c1', tooLarge: false, sha256: 'sha-b' })
    render(
      <CanvasEditor canvasId="c1" initialScene="" initialSha256="sha-a" initialUpdatedAt={1} />
    )
    finishInit()
    act(() => mocks.onChange?.())
    await act(async () => {
      await vi.runAllTimersAsync()
    })
    mocks.api.elements = [...mocks.api.elements, { id: 'stroke-2', type: 'freedraw' }]
    act(() => mocks.onChange?.())
    await act(async () => {
      await vi.runAllTimersAsync()
    })

    expect(mocks.update).toHaveBeenCalledTimes(2)
    expect(mocks.update).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ expectedSha256: 'sha-a' })
    )
    expect(mocks.update).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ expectedSha256: 'sha-b' })
    )
  })

  it('tells the user when a save fails', async () => {
    mocks.update.mockReset().mockRejectedValue({ kind: 'invalid', code: 'x', message: 'x' })
    mocks.toastError.mockReset()
    render(<CanvasEditor canvasId="c1" initialScene="" initialSha256={null} initialUpdatedAt={1} />)
    finishInit()
    act(() => mocks.onChange?.())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })

    expect(mocks.toastError).toHaveBeenCalledWith('canvas.actionFailed', {
      id: 'canvas-save-failed-c1'
    })
  })

  it('persists an edit made right after the previous save (flush is never gated)', async () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)
    finishInit()
    act(() => mocks.onChange?.())
    await act(async () => {
      await vi.runAllTimersAsync()
    })
    expect(mocks.update).toHaveBeenCalledTimes(1)

    // New stroke, then an immediate flush (Cmd+S / tab close / quit) inside the
    // debounce window: the fingerprint moved, so it must reach the vault.
    mocks.api.elements = [...mocks.api.elements, { id: 'stroke-2', type: 'freedraw' }]
    act(() => mocks.onChange?.())
    const wrapper = document.querySelector('[data-canvas-editor="c1"]')!
    fireEvent.keyDown(wrapper.querySelector('[data-testid="excalidraw"]')!, {
      key: 's',
      metaKey: true
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(mocks.update).toHaveBeenCalledTimes(2)
    expect(mocks.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ scene: JSON.stringify({ elements: mocks.api.elements }, null, 2) })
    )
  })

  it('parses the stored scene lazily and keeps no copy of it', () => {
    render(
      <CanvasEditor
        canvasId="c1"
        initialSha256={null}
        initialUpdatedAt={1}
        initialScene={STORED_SCENE}
      />
    )

    // initialData is a function so the parsed scene lives only for the length
    // of Excalidraw's componentDidMount, instead of being retained for the
    // tab's lifetime alongside the raw string and the persister baseline.
    const initialData = mocks.excalidrawProps.initialData as () => unknown
    expect(typeof initialData).toBe('function')
    expect(initialData()).toEqual({
      elements: [{ id: 'stroke-1', type: 'freedraw' }],
      appState: {},
      files: undefined,
      scrollToContent: true
    })
  })

  it('parses the stored scene once on mount and avoids mount-time JSON.stringify', () => {
    const parseSpy = vi.spyOn(JSON, 'parse')
    const stringifySpy = vi.spyOn(JSON, 'stringify')
    try {
      render(
        <CanvasEditor
          canvasId="c1"
          initialSha256={null}
          initialUpdatedAt={1}
          initialScene={STORED_SCENE_WITH_SIDECAR}
        />
      )

      const initialData = mocks.excalidrawProps.initialData as () => unknown
      expect(typeof initialData).toBe('function')
      expect(initialData()).toEqual({
        elements: [{ id: 'stroke-1', type: 'freedraw' }],
        appState: {},
        files: undefined,
        scrollToContent: true
      })

      const sceneParses = parseSpy.mock.calls.filter(
        ([text]) => text === STORED_SCENE_WITH_SIDECAR
      ).length
      const sceneStringifies = stringifySpy.mock.calls.filter(
        ([value]) => typeof value === 'object' && value !== null && 'elements' in value
      ).length
      expect(sceneParses).toBe(1)
      expect(sceneStringifies).toBe(0)
    } finally {
      parseSpy.mockRestore()
      stringifySpy.mockRestore()
    }
  })

  it('refuses to mount the editor on an unparseable stored scene', () => {
    const { container } = render(
      <CanvasEditor
        canvasId="c1"
        initialSha256={null}
        initialUpdatedAt={1}
        initialScene="{not json"
      />
    )

    expect(container.querySelector('[data-canvas-editor="c1"]')).toBeNull()
    expect(container.textContent).toContain('canvas.corruptScene')
  })

  it('disables Excalidraw file actions (open / save to disk) via UIOptions', () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)
    expect(mocks.excalidrawProps.UIOptions).toEqual({
      canvasActions: { export: false, loadScene: false, saveToActiveFile: false }
    })
  })
})

/**
 * The too-large-to-sync notice (#1625/C2).
 *
 * The scene autosaves on every change, and main emits `canvas:too-large` for
 * each oversized save — so a per-event toast reappeared every time the user
 * nudged an element. The notice is edge-triggered instead: announced when the
 * canvas stops syncing, re-armed only once a save syncs again.
 */
describe('CanvasEditor too-large-to-sync notice', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.update.mockReset().mockResolvedValue({ id: 'c1', tooLarge: true })
    mocks.toastError.mockReset()
    mocks.serializeAsJSON.mockClear()
    mocks.api.elements = []
    mocks.api.isLoading = true
    mocks.api.selectedElementIds = {}
    mocks.api.showHyperlinkPopup = false
    mocks.onChange = null
    mocks.tooLargeListeners.clear()
    // The notice is remembered for the whole app session, so each test starts
    // from a fresh one.
    resetTooLargeNotices()
    mocks.liveOpened.mockReset().mockResolvedValue({ ok: true })
    mocks.liveClosed.mockReset().mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /** Fires main's `canvas:too-large` broadcast at the mounted editor. */
  function emitTooLarge(id: string): void {
    act(() => {
      for (const listener of mocks.tooLargeListeners) {
        listener({ id })
      }
    })
  }

  /** Drives one autosave with a changed scene, so the persister actually writes. */
  async function saveOnce(elements: unknown[]): Promise<void> {
    mocks.api.elements = elements
    mocks.api.isLoading = false
    act(() => {
      mocks.onChange?.()
    })
    await act(async () => {
      await vi.runAllTimersAsync()
    })
  }

  it('announces an oversized scene once across repeated autosaves', async () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    await saveOnce([{ id: 'a' }])
    await saveOnce([{ id: 'a' }, { id: 'b' }])
    await saveOnce([{ id: 'a' }, { id: 'b' }, { id: 'c' }])

    expect(mocks.update).toHaveBeenCalledTimes(3)
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).toHaveBeenCalledWith('canvas.tooLargeToSync', {
      id: 'canvas-too-large-c1'
    })
  })

  it('collapses repeated too-large events into the one notice', () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    emitTooLarge('c1')
    emitTooLarge('c1')
    emitTooLarge('c1')

    expect(mocks.toastError).toHaveBeenCalledTimes(1)
  })

  it('ignores a too-large event for a different canvas', () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    emitTooLarge('other')

    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('re-announces after a save syncs again', async () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    emitTooLarge('c1')
    mocks.update.mockResolvedValue({ id: 'c1', tooLarge: false })
    await saveOnce([{ id: 'a' }])
    emitTooLarge('c1')

    expect(mocks.toastError).toHaveBeenCalledTimes(2)
  })

  /**
   * #1643: only the active tab is mounted, so leaving the canvas destroys the
   * editor and coming back builds a new one. The notice must not start over
   * with it — the user meets the same warning again on every tab switch.
   */
  it('stays quiet when the canvas is left and reopened in the same session', async () => {
    const first = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )
    await saveOnce([{ id: 'a' }])
    expect(mocks.toastError).toHaveBeenCalledTimes(1)

    first.unmount()

    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)
    await saveOnce([{ id: 'a' }, { id: 'b' }])

    expect(mocks.update).toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
  })

  /**
   * What makes the remount visible without the user touching anything: a canvas
   * with externalized images is stored with a top-level `memryAssets` sidecar
   * that serializeAsJSON never writes back, so the loaded scene and the
   * serialized scene always differ and the first autosave after mount always
   * runs — oversized, on arrival.
   */
  it('announces once for an image scene that saves on mount, not once per visit', async () => {
    const storedScene = JSON.stringify({
      elements: [{ id: 'img-1' }],
      files: { 'file-1': { dataURL: 'memry-file://local/canvas-assets/abc.png' } },
      memryAssets: [{ fileId: 'file-1', contentHash: 'abc', extension: 'png' }]
    })
    // No edit anywhere below: the scene Excalidraw reports is exactly the one
    // that was stored, and the save happens because the sidecar cannot be
    // serialized back.
    const openCanvas = async (): Promise<{ unmount: () => void }> => {
      const view = render(
        <CanvasEditor
          canvasId="c1"
          initialSha256={null}
          initialUpdatedAt={1}
          initialScene={storedScene}
        />
      )
      await saveOnce([{ id: 'img-1' }])
      return view
    }

    const first = await openCanvas()
    expect(mocks.update).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
    first.unmount()

    const second = await openCanvas()
    second.unmount()

    expect(mocks.update.mock.calls.length).toBeGreaterThan(1)
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
  })

  it('still warns for a different canvas opened in the same session', async () => {
    const first = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )
    await saveOnce([{ id: 'a' }])
    first.unmount()

    mocks.update.mockResolvedValue({ id: 'c2', tooLarge: true })
    render(<CanvasEditor canvasId="c2" initialSha256={null} initialUpdatedAt={1} initialScene="" />)
    await saveOnce([{ id: 'a' }, { id: 'b' }])

    expect(mocks.toastError).toHaveBeenCalledTimes(2)
    expect(mocks.toastError).toHaveBeenLastCalledWith('canvas.tooLargeToSync', {
      id: 'canvas-too-large-c2'
    })
  })

  it('warns again after the canvas shrinks under the ceiling and grows past it', async () => {
    const first = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )
    await saveOnce([{ id: 'a' }])
    mocks.update.mockResolvedValue({ id: 'c1', tooLarge: false })
    await saveOnce([{ id: 'a' }, { id: 'b' }])
    first.unmount()

    mocks.update.mockResolvedValue({ id: 'c1', tooLarge: true })
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)
    await saveOnce([{ id: 'a' }, { id: 'b' }, { id: 'c' }])

    expect(mocks.toastError).toHaveBeenCalledTimes(2)
  })
})

/**
 * Link clicks (#Aurelie): Excalidraw's own handler ends in
 * `window.open(undefined, target)` + `newWindow.location = url`, which under
 * Electron either silently no-ops (the real URL never reaches the main-process
 * allowlist) or reloads the whole SPA document. The editor takes the click over
 * via `onLinkOpen` and must always prevent that fallback.
 */
describe('CanvasEditor link opening', () => {
  const PROD_DOC = 'file:///Applications/Memry.app/Contents/renderer/index.html'

  function clickLink(link: string): { defaultPrevented: boolean } {
    const onLinkOpen = mocks.excalidrawProps.onLinkOpen as (
      element: { id: string; link: string },
      event: { preventDefault: () => void; defaultPrevented: boolean }
    ) => void
    const event = {
      defaultPrevented: false,
      preventDefault(): void {
        this.defaultPrevented = true
      }
    }
    onLinkOpen({ id: 'shape-1', link }, event)
    return event
  }

  beforeEach(() => {
    mocks.openTab.mockReset()
    mocks.toastError.mockReset()
    mocks.scrollToContent.mockReset()
    mocks.updateScene.mockReset()
    mocks.noteGet.mockReset().mockResolvedValue({ id: 'n1', title: 'Roadmap' })
    mocks.fileGet.mockReset().mockResolvedValue(null)
    vi.spyOn(commands, 'shellOpenLink').mockReset().mockResolvedValue(null)
    mocks.api.elements = [{ id: 'shape-1', type: 'rectangle' }]
    mocks.api.isLoading = false
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { href: PROD_DOC }
    })
  })

  it('opens a linked note in a tab instead of letting Excalidraw navigate', async () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    const event = clickLink('memry://note/n1')
    await act(async () => {})

    expect(event.defaultPrevented).toBe(true)
    expect(mocks.noteGet).toHaveBeenCalledWith('n1')
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'note', path: '/note/n1', title: 'Roadmap' })
    )
    expect(commands.shellOpenLink).not.toHaveBeenCalled()
  })

  /**
   * The receiving half of a saved mind map's links.
   *
   * Nothing here is typed out by hand — the scene is minted by the real
   * snapshot path and the click goes through the real overlay, so this is the
   * actual round trip: what the mind map WRITES into a canvas is what this
   * editor READS back out of one. A hand-written href would let the two drift
   * apart and still pass.
   */
  function savedMindMap(): { elements: MindMapElement[]; listBox: MindMapBoxElement } {
    const map = buildMindMap(
      [
        {
          id: 'b-h',
          type: 'heading',
          props: { level: 1 },
          content: [{ type: 'text', text: 'Risks' }]
        },
        {
          id: 'b-li',
          type: 'bulletListItem',
          content: [{ type: 'text', text: 'Vendor lock-in' }]
        }
      ],
      { rootLabel: 'Roadmap', noteId: 'n1' }
    )
    const elements = mintSnapshotElements(map, { noteId: 'n1', generatedLabel: 'Snapshot' })
    const listBox = elements.find(
      (element): element is MindMapBoxElement =>
        element.type === 'rectangle' && element.id === 'mm-b-li'
    )
    if (!listBox) throw new Error('the saved map no longer draws a box for the list item')
    return { elements, listBox }
  }

  /** Moves the pointer onto a box, which is what summons the overlay's card. */
  function hover(box: MindMapBoxElement): void {
    fireEvent.pointerMove(screen.getByTestId('excalidraw'), {
      clientX: box.x + box.width / 2,
      clientY: box.y + box.height / 2
    })
  }

  /**
   * The load-bearing half of "a saved map reads like the map it was saved
   * from": the drawing library paints its permanent glyph off `element.link`,
   * so a saved map must not put its href there.
   */
  it('leaves `element.link` empty on a saved map, so no box wears a glyph', () => {
    const { elements } = savedMindMap()

    for (const element of elements) {
      expect(element).not.toHaveProperty('link')
    }
  })

  it('lands a heading-anchored note link at that heading, not at the top', async () => {
    const { elements, listBox } = savedMindMap()
    // A list item borrows the heading above it: heading TEXT is the only anchor
    // that still means anything on a device that never minted these block ids.
    expect(listBox.customData?.memryHref).toBe('memry://note/n1#Risks')
    mocks.api.elements = elements

    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)
    hover(listBox)
    fireEvent.click(screen.getByTestId('canvas-node-link-card'))
    await act(async () => {})

    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'note',
        path: '/note/n1',
        viewState: { headingText: 'Risks' }
      })
    )
  })

  it('names the destination on hover instead of printing the href', () => {
    const map = buildMindMap(
      [
        {
          id: 'b-h',
          type: 'heading',
          props: { level: 1 },
          content: [{ type: 'text', text: 'Risks' }]
        }
      ],
      { rootLabel: 'Roadmap', noteId: 'n1' }
    )
    const elements = mintSnapshotElements(map, {
      noteId: 'n1',
      generatedLabel: 'Snapshot',
      labels: mindMapDestinations(map.nodes)
    })
    const headingBox = elements.find(
      (element): element is MindMapBoxElement =>
        element.type === 'rectangle' && element.id === 'mm-b-h'
    )!
    mocks.api.elements = elements

    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)
    hover(headingBox)

    // The name the save froze into the href, read back out of it — never
    // `memry://note/n1#Risks`.
    expect(screen.getByTestId('canvas-node-link-card')).toHaveTextContent('Roadmap → Risks')
  })

  it('shows nothing over a shape that carries no map link', () => {
    mocks.api.elements = [{ id: 'plain', type: 'rectangle', x: 0, y: 0, width: 50, height: 50 }]

    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)
    fireEvent.pointerMove(screen.getByTestId('excalidraw'), { clientX: 10, clientY: 10 })

    expect(screen.queryByTestId('canvas-node-link-card')).toBeNull()
  })

  it('opens at the top when the link names a block, which this device never minted', async () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    clickLink('memry://note/n1#^b-h')
    await act(async () => {})

    const tab = mocks.openTab.mock.calls[0][0] as { viewState?: unknown }
    expect(tab.viewState).toBeUndefined()
  })

  it('reports a deleted target rather than opening a blank tab', async () => {
    mocks.noteGet.mockResolvedValue(null)
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    clickLink('memry://note/gone')
    await act(async () => {})

    expect(mocks.openTab).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('canvas.link.itemMissing')
  })

  it('moves the viewport to an element link instead of reloading the app', () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    const event = clickLink(`${PROD_DOC}?element=shape-1`)

    expect(event.defaultPrevented).toBe(true)
    expect(mocks.scrollToContent).toHaveBeenCalledWith(
      { id: 'shape-1', type: 'rectangle' },
      expect.objectContaining({ fitToContent: true })
    )
    expect(mocks.updateScene).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { selectedElementIds: { 'shape-1': true } } })
    )
    expect(commands.shellOpenLink).not.toHaveBeenCalled()
  })

  it('reports an element link whose target has since been deleted', () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    clickLink(`${PROD_DOC}?element=deleted-shape`)

    expect(mocks.scrollToContent).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('canvas.link.elementMissing')
  })

  it('hands a web link to the shell, whose allowlist decides what leaves the app', () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    const event = clickLink('https://example.com/docs')

    expect(event.defaultPrevented).toBe(true)
    expect(commands.shellOpenLink).toHaveBeenCalledWith('https://example.com/docs')
  })

  it('still blocks Excalidraw entirely when there is nothing to act on', () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    const event = clickLink('   ')

    expect(event.defaultPrevented).toBe(true)
    expect(commands.shellOpenLink).not.toHaveBeenCalled()
    expect(mocks.openTab).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})

/**
 * The "Link to item" picker's wiring. What the picker itself lists is covered
 * by canvas-link-candidates.test.ts; here the subject is which selection may
 * open it and what selecting a row writes onto the scene.
 */
describe('CanvasEditor link picker', () => {
  function pressShortcut(container: HTMLElement): void {
    fireEvent.keyDown(container.querySelector('[data-canvas-editor]') as Element, {
      key: 'K',
      metaKey: true,
      shiftKey: true
    })
  }

  beforeEach(() => {
    mocks.toastError.mockReset()
    mocks.toastSuccess.mockReset()
    mocks.updateScene.mockReset()
    mocks.linkDialogProps = {}
    mocks.api.isLoading = false
    mocks.api.showHyperlinkPopup = false
  })

  it('opens the picker for a single selected shape', () => {
    mocks.api.elements = [{ id: 'shape-1', type: 'rectangle' }]
    mocks.api.selectedElementIds = { 'shape-1': true }
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )

    pressShortcut(container)

    expect(mocks.linkDialogProps.open).toBe(true)
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('refuses to guess which of several selected shapes to link', () => {
    mocks.api.elements = [
      { id: 'shape-1', type: 'rectangle' },
      { id: 'shape-2', type: 'ellipse' }
    ]
    mocks.api.selectedElementIds = { 'shape-1': true, 'shape-2': true }
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )

    pressShortcut(container)

    expect(mocks.linkDialogProps.open).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledWith('canvas.link.selectOneShape')
  })

  it('says so when nothing is selected', () => {
    mocks.api.elements = [{ id: 'shape-1', type: 'rectangle' }]
    mocks.api.selectedElementIds = {}
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )

    pressShortcut(container)

    expect(mocks.toastError).toHaveBeenCalledWith('canvas.link.selectOneShape')
  })

  it('will not put a second link on a card, which already opens its own item', () => {
    mocks.api.elements = [
      { id: 'card-1', type: 'rectangle', customData: { entityType: 'note', entityId: 'n1' } }
    ]
    mocks.api.selectedElementIds = { 'card-1': true }
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )

    pressShortcut(container)

    expect(mocks.linkDialogProps.open).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledWith('canvas.link.cardsCannotLink')
  })

  it('writes the chosen href onto the shape and marks the scene dirty', () => {
    mocks.api.elements = [
      { id: 'shape-1', type: 'rectangle' },
      { id: 'shape-2', type: 'ellipse' }
    ]
    mocks.api.selectedElementIds = { 'shape-1': true }
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )
    pressShortcut(container)

    act(() => {
      ;(mocks.linkDialogProps.onPick as (href: string) => void)('memry://note/n1')
    })

    const [call] = mocks.updateScene.mock.calls as [{ elements: { id: string; link?: string }[] }][]
    expect(call[0].elements).toEqual([
      { id: 'shape-1', type: 'rectangle', link: 'memry://note/n1' },
      { id: 'shape-2', type: 'ellipse' }
    ])
    expect(mocks.toastSuccess).toHaveBeenCalledWith('canvas.link.linked')
  })

  it('reports a shape deleted while the picker was open instead of writing nowhere', () => {
    mocks.api.elements = [{ id: 'shape-1', type: 'rectangle' }]
    mocks.api.selectedElementIds = { 'shape-1': true }
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )
    pressShortcut(container)

    mocks.api.elements = []
    act(() => {
      ;(mocks.linkDialogProps.onPick as (href: string) => void)('memry://note/n1')
    })

    expect(mocks.updateScene).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('canvas.link.elementMissing')
  })
})

/**
 * Excalidraw's own "Create link" action — the chain button under Actions and
 * Cmd/Ctrl+K — opens a box that only takes a typed address. It works by setting
 * appState.showHyperlinkPopup to "editor", which reaches the editor through
 * onChange, so the button is answered with our item picker instead.
 */
describe('CanvasEditor native link action', () => {
  beforeEach(() => {
    mocks.toastError.mockReset()
    mocks.updateScene.mockReset()
    mocks.linkDialogProps = {}
    mocks.api.isLoading = false
    mocks.api.showHyperlinkPopup = false
    mocks.api.elements = [{ id: 'shape-1', type: 'rectangle' }]
    mocks.api.selectedElementIds = { 'shape-1': true }
  })

  it('answers the built-in link button with the item picker, and closes its URL box', () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    mocks.api.showHyperlinkPopup = 'editor'
    act(() => mocks.onChange?.())

    expect(mocks.linkDialogProps.open).toBe(true)
    expect(mocks.updateScene).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { showHyperlinkPopup: false } })
    )
  })

  it('acts once per opening, not on every change while the popup is up', () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    mocks.api.showHyperlinkPopup = 'editor'
    act(() => mocks.onChange?.())
    act(() => mocks.onChange?.())
    act(() => mocks.onChange?.())

    expect(mocks.updateScene).toHaveBeenCalledTimes(1)
  })

  it('re-arms after the popup closes, so the next click opens the picker again', () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    mocks.api.showHyperlinkPopup = 'editor'
    act(() => mocks.onChange?.())
    mocks.api.showHyperlinkPopup = false
    act(() => mocks.onChange?.())
    mocks.api.showHyperlinkPopup = 'editor'
    act(() => mocks.onChange?.())

    expect(mocks.updateScene).toHaveBeenCalledTimes(2)
  })

  it("leaves the 'info' popup alone, where the remove-link button lives", () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    mocks.api.showHyperlinkPopup = 'info'
    act(() => mocks.onChange?.())

    expect(mocks.linkDialogProps.open).toBe(false)
    expect(mocks.updateScene).not.toHaveBeenCalled()
  })
})

/**
 * Excalidraw's link bubble prints `element.link` verbatim, so a link to a note
 * read as `memry://note/s5b2qadr6tg4`. There is no prop to change what it
 * renders, so the editor swaps the text in place once the bubble appears.
 */
describe('CanvasEditor link bubble label', () => {
  async function mountAnchor(container: HTMLElement, href: string): Promise<HTMLAnchorElement> {
    const wrapper = container.querySelector('[data-canvas-editor]') as HTMLElement
    const anchor = document.createElement('a')
    anchor.className = 'excalidraw-hyperlinkContainer-link'
    anchor.setAttribute('href', href)
    anchor.textContent = href
    await act(async () => {
      wrapper.appendChild(anchor)
      await Promise.resolve()
    })
    return anchor
  }

  beforeEach(() => {
    mocks.api.isLoading = false
    mocks.api.elements = []
  })

  it("shows the linked item's name instead of its id", async () => {
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )

    const anchor = await mountAnchor(
      container,
      'memry://note/s5b2qadr6tg4?label=memrynote%20Launch'
    )

    expect(anchor.textContent).toBe('memrynote Launch')
  })

  it('leaves a web address as written, where the URL is the honest label', async () => {
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )

    const anchor = await mountAnchor(container, 'https://example.com/docs')

    expect(anchor.textContent).toBe('https://example.com/docs')
  })

  it('leaves a link written before labels existed as written', async () => {
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )

    const anchor = await mountAnchor(container, 'memry://note/n1')

    expect(anchor.textContent).toBe('memry://note/n1')
  })
})

/**
 * An element link ("link to object") is built by Excalidraw from the app's own
 * URL plus ?element=<id>, so the bubble read as "http://localhost:5173/?element=…".
 * Excalidraw elements have no name, so the target is named from the live scene.
 */
describe('CanvasEditor element link label', () => {
  const PROD_DOC = 'file:///Applications/Memry.app/Contents/renderer/index.html'

  async function mountAnchor(container: HTMLElement, href: string): Promise<HTMLAnchorElement> {
    const wrapper = container.querySelector('[data-canvas-editor]') as HTMLElement
    const anchor = document.createElement('a')
    anchor.className = 'excalidraw-hyperlinkContainer-link'
    anchor.setAttribute('href', href)
    anchor.textContent = href
    await act(async () => {
      wrapper.appendChild(anchor)
      await Promise.resolve()
    })
    return anchor
  }

  beforeEach(() => {
    clearCardTitleCache()
    mocks.api.isLoading = false
    mocks.noteGet.mockReset().mockResolvedValue({ id: 'n1', title: 'memrynote Launch' })
    mocks.taskGet.mockReset().mockResolvedValue(null)
    mocks.eventGet.mockReset().mockResolvedValue(null)
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { href: PROD_DOC }
    })
  })

  it('names a linked card by the item it shows, not by the app URL', async () => {
    mocks.api.elements = [
      { id: 'card-1', type: 'rectangle', customData: { entityType: 'note', entityId: 'n1' } }
    ]
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )

    const anchor = await mountAnchor(container, `${PROD_DOC}?element=card-1`)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.noteGet).toHaveBeenCalledWith('n1')
    expect(anchor.textContent).toBe('memrynote Launch')
  })

  it('keeps writing the same text on later relabels, so the observer settles', async () => {
    // Writing a placeholder first and the title second fed this observer its own
    // mutation forever (placeholder → title → relabel → placeholder → …), which
    // hung the suite. Every relabel after the title is known must be a no-op.
    mocks.api.elements = [
      { id: 'card-1', type: 'rectangle', customData: { entityType: 'note', entityId: 'n1' } }
    ]
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )
    const wrapper = container.querySelector('[data-canvas-editor]') as HTMLElement

    const anchor = await mountAnchor(container, `${PROD_DOC}?element=card-1`)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(anchor.textContent).toBe('memrynote Launch')

    // Force another mutation, which runs the observer again.
    await act(async () => {
      wrapper.appendChild(document.createElement('span'))
      await Promise.resolve()
    })

    expect(anchor.textContent).toBe('memrynote Launch')
    // One read only: the title is remembered, not re-fetched per relabel.
    expect(mocks.noteGet).toHaveBeenCalledTimes(1)
  })

  it('names a linked shape by the text on it', async () => {
    mocks.api.elements = [
      { id: 'r-1', type: 'rectangle' },
      { id: 't-1', type: 'text', text: 'Phase two', containerId: 'r-1' }
    ]
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )

    const anchor = await mountAnchor(container, `${PROD_DOC}?element=r-1`)

    expect(anchor.textContent).toBe('Phase two')
  })

  it('falls back to a generic name for a shape carrying no text', async () => {
    mocks.api.elements = [{ id: 'r-1', type: 'ellipse' }]
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )

    const anchor = await mountAnchor(container, `${PROD_DOC}?element=r-1`)

    expect(anchor.textContent).toBe('canvas.link.shapeTarget')
  })

  it('says so when the linked shape is gone', async () => {
    mocks.api.elements = [{ id: 'other', type: 'rectangle' }]
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )

    const anchor = await mountAnchor(container, `${PROD_DOC}?element=r-1`)

    expect(anchor.textContent).toBe('canvas.link.missingTarget')
  })
})

/**
 * Viewport restore (#1508 A6, Aurelie): a canvas tab used to come back at 100%
 * zoom looking at the middle of the drawing, because the stored scene carries no
 * camera (`serializeAsJSON` drops scrollX/scrollY/zoom) and every mount fell
 * back to `scrollToContent`.
 */
describe('CanvasEditor viewport restore', () => {
  const CAMERA = { scrollX: -420, scrollY: 96, zoom: 2 }

  interface InitialData {
    elements?: unknown[]
    appState?: Record<string, unknown>
    scrollToContent?: boolean
  }

  /** The stamped record `useTabEntityViewState` persists under the tab. */
  function storedCamera(entityId: string | undefined, value: unknown): void {
    mocks.getTab.mockReturnValue({ viewState: { canvasViewport: { entityId, value } } })
  }

  function readInitialData(): InitialData | null {
    return (mocks.excalidrawProps.initialData as () => InitialData | null)()
  }

  /** Only the writes that carry a camera; the tab has other view-state writers. */
  function cameraWrites(): unknown[] {
    return mocks.dispatch.mock.calls
      .map(
        ([action]) => action as { type: string; payload: { viewState?: Record<string, unknown> } }
      )
      .filter(
        (action) => action.type === 'SAVE_TAB_STATE' && action.payload.viewState?.canvasViewport
      )
      .map((action) => action.payload.viewState?.canvasViewport)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    mocks.update.mockReset().mockResolvedValue({ id: 'c1' })
    mocks.dispatch.mockReset()
    mocks.getTab.mockReset().mockReturnValue({ viewState: {} })
    mocks.identity = { tabId: 't1', groupId: 'g1', entityId: 'c1' }
    mocks.api.elements = []
    mocks.api.isLoading = true
    mocks.api.viewport = null
    mocks.onChange = null
    mocks.liveOpened.mockReset().mockResolvedValue({ ok: true })
    mocks.liveClosed.mockReset().mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('hands the tab camera to initialData and stands scrollToContent down', () => {
    storedCamera('c1', CAMERA)
    render(
      <CanvasEditor
        canvasId="c1"
        initialSha256={null}
        initialUpdatedAt={1}
        initialScene={STORED_SCENE}
      />
    )

    const data = readInitialData()

    expect(data?.appState).toMatchObject({
      scrollX: CAMERA.scrollX,
      scrollY: CAMERA.scrollY,
      zoom: { value: CAMERA.zoom }
    })
    // Excalidraw applies scrollToContent AFTER restoring appState, so leaving it
    // on would silently undo the camera we just restored.
    expect(data?.scrollToContent).toBe(false)
    expect(data?.elements).toEqual([{ id: 'stroke-1', type: 'freedraw' }])
  })

  it('centres on the drawing when the tab has no camera yet', () => {
    render(
      <CanvasEditor
        canvasId="c1"
        initialSha256={null}
        initialUpdatedAt={1}
        initialScene={STORED_SCENE}
      />
    )

    const data = readInitialData()

    expect(data?.scrollToContent).toBe(true)
    expect(data?.appState).not.toHaveProperty('scrollX')
  })

  it('restores the camera on a canvas that was never drawn on', () => {
    storedCamera('c1', CAMERA)
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    const data = readInitialData()

    expect(data).not.toBeNull()
    expect(data?.elements).toEqual([])
    expect(data?.appState).toMatchObject({ zoom: { value: CAMERA.zoom } })
    expect(data?.scrollToContent).toBe(false)
  })

  it('still hands Excalidraw nothing for an untouched empty canvas', () => {
    render(<CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />)

    expect(readInitialData()).toBeNull()
  })

  it('ignores a camera stamped with a different canvas', () => {
    // A preview tab is reused for the next item the user clicks, so the tab
    // outlives the entity its camera was measured against.
    storedCamera('another-canvas', CAMERA)
    render(
      <CanvasEditor
        canvasId="c1"
        initialSha256={null}
        initialUpdatedAt={1}
        initialScene={STORED_SCENE}
      />
    )

    expect(readInitialData()?.scrollToContent).toBe(true)
  })

  it('ignores a stored camera an older build could have written badly', () => {
    storedCamera('c1', { scrollX: 10, scrollY: 10, zoom: 900 })
    render(
      <CanvasEditor
        canvasId="c1"
        initialSha256={null}
        initialUpdatedAt={1}
        initialScene={STORED_SCENE}
      />
    )

    expect(readInitialData()?.scrollToContent).toBe(true)
  })

  it('records a pan/zoom once per throttle window, not once per frame', () => {
    render(
      <CanvasEditor
        canvasId="c1"
        initialSha256={null}
        initialUpdatedAt={1}
        initialScene={STORED_SCENE}
      />
    )
    finishInit()
    mocks.api.viewport = { scrollX: -10, scrollY: -20, zoom: { value: 1.5 } }

    act(() => {
      mocks.onChange?.()
      mocks.api.viewport = {
        scrollX: CAMERA.scrollX,
        scrollY: CAMERA.scrollY,
        zoom: { value: CAMERA.zoom }
      }
      mocks.onChange?.()
      mocks.onChange?.()
    })
    expect(cameraWrites()).toHaveLength(0)

    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(cameraWrites()).toEqual([{ entityId: 'c1', value: CAMERA }])
  })

  it('ignores the camera Excalidraw reports before initialData is applied', () => {
    render(
      <CanvasEditor
        canvasId="c1"
        initialSha256={null}
        initialUpdatedAt={1}
        initialScene={STORED_SCENE}
      />
    )
    // Still initialising: appState is Excalidraw's default (origin, 100%), and
    // recording it would overwrite the stored camera with the origin.
    mocks.api.viewport = { scrollX: 0, scrollY: 0, zoom: { value: 1 } }

    act(() => {
      mocks.onChange?.()
      vi.advanceTimersByTime(500)
    })

    expect(cameraWrites()).toHaveLength(0)
  })

  it('writes the last camera at teardown', () => {
    // The fake API exposes no camera at all, so a camera in this write can only
    // have come from the ref — which is the point: on a tab switch React
    // destroys the Excalidraw child before this cleanup runs.
    const { unmount } = render(
      <CanvasEditor
        canvasId="c1"
        initialSha256={null}
        initialUpdatedAt={1}
        initialScene={STORED_SCENE}
      />
    )
    finishInit()
    mocks.api.viewport = {
      scrollX: CAMERA.scrollX,
      scrollY: CAMERA.scrollY,
      zoom: { value: CAMERA.zoom }
    }

    act(() => {
      mocks.onChange?.()
    })
    expect(cameraWrites()).toHaveLength(0)

    act(() => {
      unmount()
    })

    expect(cameraWrites()).toEqual([{ entityId: 'c1', value: CAMERA }])
  })

  it('does not rewrite a camera that has not moved', () => {
    storedCamera('c1', CAMERA)
    const { unmount } = render(
      <CanvasEditor
        canvasId="c1"
        initialSha256={null}
        initialUpdatedAt={1}
        initialScene={STORED_SCENE}
      />
    )
    finishInit()
    mocks.api.viewport = {
      scrollX: CAMERA.scrollX,
      scrollY: CAMERA.scrollY,
      zoom: { value: CAMERA.zoom }
    }

    act(() => {
      mocks.onChange?.()
      vi.advanceTimersByTime(500)
      unmount()
    })

    expect(cameraWrites()).toHaveLength(0)
  })
})

/**
 * Prop identity across the Excalidraw boundary.
 *
 * Excalidraw memoizes itself and shallow-compares most of the props it is
 * handed — `excalidrawAPI` and `onChange` among them. An inline arrow for
 * either is a fresh identity on every render of this editor, so the surface
 * re-renders on every render of the editor, and `onChange` writes state back
 * into the editor: a circuit that stays open only for as long as nothing
 * happens to close it. The mind map was handed the same shape and took a
 * vitest worker to 4 GB with it, so this pins the identities down.
 */
describe('CanvasEditor Excalidraw prop identity', () => {
  beforeEach(() => {
    mocks.excalidrawProps = {}
    mocks.linkDialogProps = {}
    mocks.toastError.mockReset()
    mocks.api.elements = [{ id: 'shape-1', type: 'rectangle' }]
    mocks.api.selectedElementIds = { 'shape-1': true }
    mocks.api.isLoading = false
    mocks.api.showHyperlinkPopup = false
  })

  it('hands the surface the same excalidrawAPI and onChange across a re-render', () => {
    const { rerender } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )
    const first = { ...mocks.excalidrawProps }

    rerender(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )

    expect(mocks.excalidrawProps.excalidrawAPI).toBe(first.excalidrawAPI)
    expect(mocks.excalidrawProps.onChange).toBe(first.onChange)
  })

  it('keeps them stable when the editor re-renders on its own state', () => {
    const { container } = render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene="" />
    )
    const first = { ...mocks.excalidrawProps }

    // Opening the link picker is a real setState in the editor — the same kind
    // of write onChange performs, and the one that would feed the loop.
    fireEvent.keyDown(container.querySelector('[data-canvas-editor]') as Element, {
      key: 'K',
      metaKey: true,
      shiftKey: true
    })

    expect(mocks.linkDialogProps.open).toBe(true)
    expect(mocks.excalidrawProps.excalidrawAPI).toBe(first.excalidrawAPI)
    expect(mocks.excalidrawProps.onChange).toBe(first.onChange)
  })
})

describe('CanvasEditor image URLs on Windows', () => {
  const CANONICAL = 'memry-file://local/C:/v/attachments/c1/pic.png'
  const WEBVIEW = 'https://memry-file.localhost/local/C:/v/attachments/c1/pic.png'

  beforeEach(() => {
    vi.useFakeTimers()
    mocks.update.mockReset().mockResolvedValue({ id: 'c1' })
    mocks.serializeAsJSON.mockClear()
    mocks.api.elements = []
    mocks.api.isLoading = true
    mocks.onChange = null
    mocks.liveOpened.mockReset().mockResolvedValue({ ok: true })
    mocks.liveClosed.mockReset().mockResolvedValue({ ok: true })
    document.documentElement.setAttribute('data-platform', 'win32')
  })

  afterEach(() => {
    document.documentElement.removeAttribute('data-platform')
    vi.useRealTimers()
  })

  it('loads a stored canonical image URL in the form WebView2 can load', () => {
    const stored = JSON.stringify({
      elements: [{ id: 'img-1', type: 'image' }],
      files: { f1: { id: 'f1', mimeType: 'image/png', dataURL: CANONICAL } }
    })
    render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene={stored} />
    )

    const initialData = (mocks.excalidrawProps.initialData as () => { files: unknown })()
    expect(initialData.files).toEqual({
      f1: { id: 'f1', mimeType: 'image/png', dataURL: WEBVIEW }
    })
  })

  it('saves the canonical form, so the https form never reaches the vault or sync', async () => {
    const stored = JSON.stringify({
      elements: [{ id: 'img-1', type: 'image' }],
      files: { f1: { id: 'f1', mimeType: 'image/png', dataURL: CANONICAL } }
    })
    mocks.serializeAsJSON.mockImplementation((elements: unknown[]) =>
      JSON.stringify(
        { elements, files: { f1: { id: 'f1', mimeType: 'image/png', dataURL: WEBVIEW } } },
        null,
        2
      )
    )
    render(
      <CanvasEditor canvasId="c1" initialSha256={null} initialUpdatedAt={1} initialScene={stored} />
    )
    mocks.api.elements = [
      { id: 'img-1', type: 'image' },
      { id: 'stroke-2', type: 'freedraw' }
    ]
    mocks.api.isLoading = false
    act(() => mocks.onChange?.())
    await act(async () => {
      await vi.runAllTimersAsync()
    })

    expect(mocks.update).toHaveBeenCalledTimes(1)
    const saved = (mocks.update.mock.calls[0][0] as { scene: string }).scene
    expect(saved).not.toContain('.localhost')
    expect(JSON.parse(saved).files.f1.dataURL).toBe(CANONICAL)
    mocks.serializeAsJSON.mockImplementation((elements: unknown[]) =>
      JSON.stringify({ elements }, null, 2)
    )
  })
})
