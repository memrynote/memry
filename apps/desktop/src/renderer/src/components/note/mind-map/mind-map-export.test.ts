import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { exportToBlob, exportToSvg } from '@excalidraw/excalidraw'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
// jsdom's Blob has no arrayBuffer().
const pngBlob = (): Blob =>
  Object.assign(new Blob([PNG], { type: 'image/png' }), { arrayBuffer: async () => PNG.buffer })

vi.mock('@excalidraw/excalidraw', () => ({
  convertToExcalidrawElements: vi.fn(),
  exportToSvg: vi.fn(),
  exportToBlob: vi.fn()
}))

const invokeBinary = vi.hoisted(() => vi.fn(async () => null))
vi.mock('@/lib/ipc-binary', () => ({ invokeBinary }))

import { copySceneAsImage, copySceneAsVector, type MindMapSceneSource } from './mind-map-export'

const source = { getSceneElements: () => [], getFiles: () => ({}) } as unknown as MindMapSceneSource

/** An export the test finishes by hand, so a write can be caught before it. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

class FakeClipboardItem {
  constructor(readonly items: Record<string, Promise<Blob>>) {}
}

/** Read through FileReader: jsdom's Blob has no text(). */
const blobText = (blob: Blob): Promise<string> =>
  new Promise((done) => {
    const reader = new FileReader()
    reader.addEventListener('load', () =>
      done(typeof reader.result === 'string' ? reader.result : '')
    )
    reader.readAsText(blob)
  })

describe('mind map copy', () => {
  /** What the webview's clipboard received, once each promised value settled. */
  let received: Record<string, Blob>[]
  let refuse: boolean
  // Like an engine: the write settles once every promised value has, and rejects with a failed one.
  const write = vi.fn(async (items: FakeClipboardItem[]) => {
    const [item] = items
    const types = Object.keys(item.items)
    const blobs = await Promise.all(types.map((type) => item.items[type]))
    if (refuse) throw new DOMException('no user gesture', 'NotAllowedError')
    received.push(Object.fromEntries(types.map((type, i) => [type, blobs[i]])))
  })

  beforeEach(() => {
    received = []
    refuse = false
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true })
    vi.mocked(exportToBlob).mockImplementation(async () => pngBlob())
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('data-map', 'yes')
    vi.mocked(exportToSvg).mockResolvedValue(svg)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    write.mockClear()
    invokeBinary.mockClear()
  })

  describe('copySceneAsImage', () => {
    it('asks for the clipboard inside the click, before the export finishes', async () => {
      const png = deferred<Blob>()
      vi.mocked(exportToBlob).mockReturnValue(png.promise)

      const copied = copySceneAsImage(source)
      expect(write).toHaveBeenCalledTimes(1)

      png.resolve(pngBlob())
      await copied
      expect(received).toEqual([{ 'image/png': expect.any(Blob) }])
      expect(invokeBinary).not.toHaveBeenCalled()
    })

    it('puts the same PNG on the clipboard through the app when the webview refuses it', async () => {
      refuse = true
      await copySceneAsImage(source)
      expect(invokeBinary).toHaveBeenCalledWith('clipboard_write_image', PNG, {})
    })

    it('surfaces a refused native write to the caller', async () => {
      refuse = true
      invokeBinary.mockRejectedValueOnce({ code: 'clipboard_write', message: 'no clipboard' })
      await expect(copySceneAsImage(source)).rejects.toEqual({
        code: 'clipboard_write',
        message: 'no clipboard'
      })
    })

    it('surfaces a failed export without reaching the app path', async () => {
      vi.mocked(exportToBlob).mockRejectedValue(new Error('Rasterising failed'))
      await expect(copySceneAsImage(source)).rejects.toThrow('Rasterising failed')
      expect(invokeBinary).not.toHaveBeenCalled()
    })
  })

  describe('copySceneAsVector', () => {
    it('asks for the clipboard inside the click and writes the SVG markup as text', async () => {
      const svg = deferred<SVGSVGElement>()
      vi.mocked(exportToSvg).mockReturnValue(svg.promise)

      const copied = copySceneAsVector(source)
      expect(write).toHaveBeenCalledTimes(1)

      const markup = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      markup.setAttribute('data-map', 'yes')
      svg.resolve(markup)
      await copied
      expect(Object.keys(received[0])).toEqual(['text/plain'])
      expect(await blobText(received[0]['text/plain'])).toContain('data-map="yes"')
    })

    it('reports a refused vector copy to the caller', async () => {
      refuse = true
      await expect(copySceneAsVector(source)).rejects.toThrow('no user gesture')
      expect(invokeBinary).not.toHaveBeenCalled()
    })
  })
})
