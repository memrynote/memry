/**
 * Two live editors of one canvas stay in step (#7409).
 *
 * Window 1 mounts the canvas twice (its tab and an editing board, or a split
 * pane); window 2 mounts it once. A second window is a second module graph,
 * React included, loaded after `vi.resetModules()`, so it has its own
 * live-canvas registry, as a real window does. Both share one fake
 * `canvas_update` / `canvas_get` / `canvas updated` that keeps main's rules:
 * a stale `expectedUpdatedAt` is refused and writes nothing; a save over a
 * scene it did not read (`expectedSha256`) keeps that scene as a conflict copy;
 * the event reaches every window before the saver's reply.
 *
 * jsdom cannot host the real Excalidraw, so each mount gets a fake surface that
 * keeps its own elements and, like the real one, reports `updateScene` through
 * `onChange`.
 */

import { act, render } from '@testing-library/react'
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Element {
  id: string
  type: string
  version: number
  versionNonce: number
  isDeleted?: boolean
}

interface Surface {
  elements: Element[]
  onChange: () => void
}

interface CanvasUpdate {
  scene: string
  expectedSha256?: string | null
  expectedUpdatedAt?: number | null
}

type Announce = (event: { payload: { canvas: { id: string; updatedAt: number } } }) => void

const mocks = vi.hoisted(() => {
  const hash = (text: string): string => {
    let h = 5381
    for (let i = 0; i < text.length; i++) h = (h * 33 + text.charCodeAt(i)) | 0
    return `sha-${h >>> 0}`
  }
  const disk = {
    scene: '',
    sha256: null as string | null,
    updatedAt: 1,
    saves: 0,
    reads: 0,
    copies: [] as string[],
    /** Held back instead of delivered, to race a save against the event. */
    holdEvents: false,
    held: [] as (() => void)[]
  }
  const listeners = new Set<Announce>()
  const announce = (): void => {
    const event = { payload: { canvas: { id: 'c1', updatedAt: disk.updatedAt } } }
    const send = (): void => listeners.forEach((listener) => listener(event))
    // Main emits before the command returns, so the saver hears its own save first.
    if (disk.holdEvents) disk.held.push(send)
    else queueMicrotask(send)
  }
  const view = () => ({
    id: 'c1',
    title: 'Plan',
    folder: null,
    icon: null,
    ownerNoteId: null,
    createdAt: 1,
    updatedAt: disk.updatedAt,
    scene: disk.scene,
    sha256: disk.sha256
  })
  const canvasUpdate = async (input: CanvasUpdate) => {
    if (input.expectedUpdatedAt != null && input.expectedUpdatedAt !== disk.updatedAt) {
      // oxlint-disable-next-line typescript/only-throw-error -- a Tauri command rejects with its CommandError object, not an Error
      throw {
        kind: 'conflict',
        code: 'canvas_conflict',
        message: 'Canvas was modified by someone else since it was read'
      }
    }
    if ((input.expectedSha256 ?? null) !== disk.sha256 && input.scene !== disk.scene) {
      disk.copies.push(disk.scene)
    }
    disk.scene = input.scene
    disk.sha256 = hash(input.scene)
    disk.updatedAt += 1
    disk.saves += 1
    announce()
    return { ...view(), tooLarge: false }
  }
  const listen = () => Promise.resolve(() => undefined)
  return {
    disk,
    listeners,
    surfaces: [] as Surface[],
    bindings: {
      commands: {
        canvasUpdate,
        canvasGet: async () => {
          disk.reads += 1
          return view()
        },
        canvasLiveOpened: async () => ({ ok: true }),
        canvasLiveClosed: async () => ({ ok: true }),
        canvasCanUploadAsset: async () => ({ canUpload: false })
      },
      events: {
        canvasUpdatedEvent: {
          listen: (handler: Announce) => {
            listeners.add(handler)
            return Promise.resolve(() => listeners.delete(handler))
          }
        },
        canvasTooLargeEvent: { listen }
      }
    }
  }
})

vi.mock('../../../../generated/bindings', () => mocks.bindings)

vi.mock('@excalidraw/excalidraw', async () => {
  const { useEffect, useRef } = await import('react')
  const visible = (elements: Element[]): Element[] => elements.filter((e) => !e.isDeleted)
  const appState = { isLoading: false, scrollX: 0, scrollY: 0, zoom: { value: 1 } }
  return {
    Excalidraw: (props: {
      initialData: () => { elements?: Element[] } | null
      excalidrawAPI: (api: unknown) => void
      onChange: (elements: Element[], state: unknown, files: unknown) => void
    }) => {
      const propsRef = useRef(props)
      propsRef.current = props
      useEffect(() => {
        const surface: Surface = {
          elements: [...(props.initialData()?.elements ?? [])],
          onChange: () =>
            propsRef.current.onChange(visible(surface.elements), { ...appState, editing: true }, {})
        }
        mocks.surfaces.push(surface)
        props.excalidrawAPI({
          getSceneElements: () => visible(surface.elements),
          getSceneElementsIncludingDeleted: () => surface.elements,
          getAppState: () => appState,
          getFiles: () => ({}),
          addFiles: () => {},
          onChange: () => () => {},
          scrollToContent: () => {},
          updateScene: (scene: { elements?: Element[] }) => {
            if (scene.elements) surface.elements = [...scene.elements]
            surface.onChange()
          }
        })
        // oxlint-disable-next-line react/exhaustive-deps -- mount-only, like the real API handoff
      }, [])
      return null
    },
    serializeAsJSON: (elements: Element[]) => JSON.stringify({ elements }, null, 2),
    viewportCoordsToSceneCoords: (point: { clientX: number; clientY: number }) => ({
      x: point.clientX,
      y: point.clientY
    }),
    languages: [],
    defaultLang: { code: 'en' },
    useHandleLibrary: () => {},
    CaptureUpdateAction: { EVENTUALLY: 'eventually', IMMEDIATELY: 'immediately', NEVER: 'never' }
  }
})
vi.mock('@excalidraw/excalidraw/index.css', () => ({}))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@memry/i18n/renderer', () => ({ useT: () => ({ t: (key: string) => key }) }))
vi.mock('react-i18next', () => ({ getI18n: () => ({ language: 'en' }) }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('./canvas-card-overlay', () => ({ CanvasCardLayer: () => null }))
vi.mock('./canvas-frame-layer', () => ({ CanvasFrameLayer: () => null }))
vi.mock('./canvas-node-link-overlay', () => ({ CanvasNodeLinkLayer: () => null }))
vi.mock('./canvas-link-dialog', () => ({ CanvasLinkDialog: () => null }))
vi.mock('@/contexts/tabs', () => ({
  useTabActions: () => ({ openTab: vi.fn() }),
  useTabActionsOptional: () => ({ dispatch: vi.fn(), getTab: () => ({ viewState: {} }) })
}))
vi.mock('@/contexts/tabs/tab-identity', () => ({
  useTabIdentity: () => ({ tabId: 't1', groupId: 'g1', entityId: 'c1' })
}))
vi.mock('@/lib/save-registry', () => ({
  registerPendingSave: vi.fn(),
  unregisterPendingSave: vi.fn()
}))
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))
vi.mock('@/services/sync-service', () => ({ onSyncStatusChanged: () => () => {} }))
vi.mock('./canvas-externalize', () => ({
  externalizeSceneAssets: (scene: string) => Promise.resolve(scene),
  retryCanvasAssetUploads: () => {}
}))

import { CanvasEditor } from './canvas-editor'

type Editor = typeof CanvasEditor

let nonce = 0
const rect = (id: string): Element => ({ id, type: 'rectangle', version: 1, versionNonce: ++nonce })

/** The user draws on `surface`. */
function draw(surface: Surface, id: string): void {
  surface.elements = [...surface.elements, rect(id)]
  surface.onChange()
}

/** The user erases `id` on `surface`: Excalidraw keeps it as a deleted element. */
function erase(surface: Surface, id: string): void {
  surface.elements = surface.elements.map((e) =>
    e.id === id ? { ...e, isDeleted: true, version: e.version + 1, versionNonce: ++nonce } : e
  )
  surface.onChange()
}

const shown = (surface: Surface): string[] =>
  surface.elements
    .filter((e) => !e.isDeleted)
    .map((e) => e.id)
    .toSorted()

const onDisk = (): string[] =>
  (JSON.parse(mocks.disk.scene || '{"elements":[]}') as { elements: Element[] }).elements
    .map((e) => e.id)
    .toSorted()

/** Past the autosave debounce, with every save, event and catch-up it sets off. */
async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000)
  })
}

const props = () => ({
  canvasId: 'c1',
  initialScene: mocks.disk.scene,
  initialSha256: mocks.disk.sha256,
  initialUpdatedAt: mocks.disk.updatedAt
})

/** Window 2: its own module graph and React, so its own live-canvas registry. */
async function openSecondWindow(): Promise<{ surface: Surface; close: () => void }> {
  vi.resetModules()
  const reactB = await import('react')
  const rtlB = await import('@testing-library/react')
  const { CanvasEditor: EditorB } = (await import('./canvas-editor')) as { CanvasEditor: Editor }
  const { unmount } = rtlB.render(reactB.createElement(EditorB, props()))
  await settle()
  return { surface: mocks.surfaces.at(-1) as Surface, close: unmount }
}

describe('two live editors of one canvas', () => {
  let unmountTab: () => void
  let unmountBoard: () => void
  let closeSecondWindow: () => void
  let tab: Surface
  let board: Surface
  let other: Surface

  beforeEach(async () => {
    vi.useFakeTimers()
    Object.assign(mocks.disk, {
      scene: '',
      sha256: null,
      updatedAt: 1,
      saves: 0,
      reads: 0,
      copies: [],
      holdEvents: false,
      held: []
    })
    mocks.surfaces.length = 0
    unmountTab = render(<CanvasEditor {...props()} />).unmount
    unmountBoard = render(<CanvasEditor {...props()} />).unmount
    await settle()
    ;[tab, board] = mocks.surfaces as [Surface, Surface]
    ;({ surface: other, close: closeSecondWindow } = await openSecondWindow())
  })

  afterEach(async () => {
    unmountTab()
    unmountBoard()
    closeSecondWindow()
    // Both windows stop listening once their last editor is gone, so none outlives its test.
    await vi.waitFor(() => {
      if (mocks.listeners.size > 0) throw new Error('a window still listens for canvas updates')
    })
    vi.useRealTimers()
  })

  it('shows an edit in every other editor, in this window and the next', async () => {
    draw(tab, 'r1')
    await settle()

    expect(onDisk()).toEqual(['r1'])
    expect(shown(board)).toEqual(['r1'])
    expect(shown(other)).toEqual(['r1'])
    // One read per window, for the editors that missed the save; none echo it back.
    expect(mocks.disk.reads).toBe(2)
    expect(mocks.disk.saves).toBe(1)
  })

  it("saves over another editor's edit without a conflict copy", async () => {
    draw(tab, 'r1')
    await settle()
    draw(board, 'r2')
    await settle()
    draw(other, 'r3')
    await settle()

    expect(onDisk()).toEqual(['r1', 'r2', 'r3'])
    expect(shown(tab)).toEqual(['r1', 'r2', 'r3'])
    expect(mocks.disk.copies).toEqual([])
    expect(mocks.disk.saves).toBe(3)
  })

  it('takes in a save it raced and saves the merge, not a copy', async () => {
    // Both editors have unsaved strokes when the tab's save lands; the board
    // has not heard of it when its own save runs.
    mocks.disk.holdEvents = true
    draw(tab, 'r1')
    draw(other, 'r2')
    await settle()

    expect(onDisk()).toEqual(['r1', 'r2'])
    expect(mocks.disk.copies).toEqual([])

    mocks.disk.holdEvents = false
    for (const send of mocks.disk.held.splice(0)) send()
    await settle()

    expect(shown(tab)).toEqual(['r1', 'r2'])
    expect(shown(board)).toEqual(['r1', 'r2'])
    // Nothing left to save: the editors do not keep rewriting each other.
    const saves = mocks.disk.saves
    await settle()
    expect(mocks.disk.saves).toBe(saves)
  })

  it('keeps an element erased in one editor erased in the others', async () => {
    draw(tab, 'r1')
    await settle()
    erase(other, 'r1')
    await settle()

    expect(shown(tab)).toEqual([])
    expect(shown(board)).toEqual([])

    draw(board, 'r2')
    await settle()
    expect(onDisk()).toEqual(['r2'])
    expect(mocks.disk.copies).toEqual([])
  })

  it('takes in a synced save stamped by a clock behind this one when its own save is refused', async () => {
    draw(tab, 'r1')
    await settle()
    // Sync lands another device's scene, stamped earlier than the save it replaces.
    const synced = JSON.stringify({ elements: [rect('r1'), rect('r9')] }, null, 2)
    Object.assign(mocks.disk, { scene: synced, sha256: 'sha-synced', updatedAt: 0 })
    for (const listener of mocks.listeners) {
      listener({ payload: { canvas: { id: 'c1', updatedAt: 0 } } })
    }
    await settle()

    draw(board, 'r2')
    await settle()
    expect(onDisk()).toEqual(['r1', 'r2', 'r9'])
    expect(mocks.disk.copies).toEqual([])
  })

  it.each([
    ['the tab', 'board'],
    ['the board', 'tab']
  ] as const)('keeps %s in step after the other mount closes', async (_name, closes) => {
    if (closes === 'board') unmountBoard()
    else unmountTab()
    const kept = closes === 'board' ? tab : board

    draw(other, 'r1')
    await settle()
    expect(shown(kept)).toEqual(['r1'])

    draw(kept, 'r2')
    await settle()
    expect(onDisk()).toEqual(['r1', 'r2'])
    expect(shown(other)).toEqual(['r1', 'r2'])
    expect(mocks.disk.copies).toEqual([])
  })
})
