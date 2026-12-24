import { act, renderHook } from '@testing-library/react'
import type { DragEvent } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PROMPT_FILES_MAX_BYTES } from '../memry-file-block'
import { useComposerFiles } from '../composer-files'

const { osDragUris, stageOsFiles, stageRelease, readBinary, toastError } = vi.hoisted(() => ({
  osDragUris: vi.fn(),
  stageOsFiles: vi.fn(),
  stageRelease: vi.fn(),
  readBinary: vi.fn(),
  toastError: vi.fn()
}))
vi.mock('../../../../generated/bindings', () => ({
  commands: {
    dropOsDragUris: osDragUris,
    dropStageOsFiles: stageOsFiles,
    dropStageRelease: stageRelease
  }
}))
vi.mock('@/lib/ipc-binary', () => ({ readBinary }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() })
}))

beforeEach(() => {
  vi.clearAllMocks()
  stageRelease.mockResolvedValue(null)
})

function dropEvent(files: File[], types: string[], uriList = '') {
  return {
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    dataTransfer: {
      types,
      files: Object.assign(files, { item: (index: number) => files[index] ?? null }),
      getData: (type: string) => (type === 'text/uri-list' ? uriList : '')
    }
  } as unknown as DragEvent & { preventDefault: ReturnType<typeof vi.fn> }
}

/** WebKitGTK's form of an OS file drag: a URI list that reads empty, no `File` objects. */
const gtkDrop = () => dropEvent([], ['text/uri-list', 'text/html'])

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text)

async function drop(
  result: { current: ReturnType<typeof useComposerFiles> },
  event: DragEvent
): Promise<void> {
  await act(async () => {
    result.current.dropHandlers.onDropCapture(event)
    await Promise.resolve()
  })
}

describe('useComposerFiles drop', () => {
  it('attaches the files of a Linux OS drop through the shell staging', async () => {
    osDragUris.mockResolvedValue(['file:///home/u/app%20run.log', 'file:///home/u/photo.png'])
    stageOsFiles.mockResolvedValue([{ id: 'id0', path: '/stage/id0/app run.log' }])
    readBinary.mockResolvedValue(bytesOf('line one\nline two'))
    const { result } = renderHook(() => useComposerFiles(false))
    const event = gtkDrop()

    await drop(result, event)
    await vi.waitFor(() => expect(result.current.files).toHaveLength(1))

    expect(event.preventDefault).toHaveBeenCalled()
    expect(stageOsFiles).toHaveBeenCalledWith(['file:///home/u/app%20run.log'])
    expect(readBinary).toHaveBeenCalledWith('drop_stage_read', {
      path: '/stage/id0/app run.log',
      limit: PROMPT_FILES_MAX_BYTES + 1
    })
    expect(result.current.files[0]).toMatchObject({
      name: 'app run.log',
      text: 'line one\nline two'
    })
    expect(result.current.refusal).toEqual({ name: 'photo.png', reason: 'unsupported_type' })
    expect(stageRelease).toHaveBeenCalledWith(['id0'])
  })

  it('refuses a dropped file past the prompt budget as too large', async () => {
    osDragUris.mockResolvedValue(['file:///home/u/big.log'])
    stageOsFiles.mockResolvedValue([{ id: 'id0', path: '/stage/id0/big.log' }])
    readBinary.mockResolvedValue(new Uint8Array(PROMPT_FILES_MAX_BYTES + 1).fill(97))
    const { result } = renderHook(() => useComposerFiles(false))

    await drop(result, gtkDrop())
    await vi.waitFor(() => expect(result.current.refusal).not.toBeNull())

    expect(result.current.files).toEqual([])
    expect(result.current.refusal).toEqual({ name: 'big.log', reason: 'too_large' })
  })

  it('uses the drop up without staging when no dropped file has a prompt type', async () => {
    osDragUris.mockResolvedValue(['file:///home/u/photo.png'])
    stageOsFiles.mockResolvedValue([])
    const { result } = renderHook(() => useComposerFiles(false))

    await drop(result, gtkDrop())
    await vi.waitFor(() => expect(result.current.refusal).not.toBeNull())

    expect(stageOsFiles).toHaveBeenCalledWith([])
    expect(readBinary).not.toHaveBeenCalled()
  })

  it('tells the user when the OS drop names no file', async () => {
    osDragUris.mockResolvedValue([])
    stageOsFiles.mockResolvedValue([])
    const { result } = renderHook(() => useComposerFiles(false))

    await drop(result, gtkDrop())
    await vi.waitFor(() => expect(toastError).toHaveBeenCalled())

    expect(stageOsFiles).toHaveBeenCalledWith([])
    expect(result.current.files).toEqual([])
  })

  it('tells the user when the shell refuses the drop', async () => {
    osDragUris.mockRejectedValue({ code: 'drop_not_dropped' })
    const { result } = renderHook(() => useComposerFiles(false))

    await drop(result, gtkDrop())
    await vi.waitFor(() => expect(toastError).toHaveBeenCalled())

    expect(stageOsFiles).not.toHaveBeenCalled()
  })

  it('attaches File objects (macOS, Windows) without the shell', async () => {
    const { result } = renderHook(() => useComposerFiles(false))
    const event = dropEvent([new File(['hello'], 'notes.md')], ['Files'])

    await drop(result, event)
    await vi.waitFor(() => expect(result.current.files).toHaveLength(1))

    expect(event.preventDefault).toHaveBeenCalled()
    expect(result.current.files[0]).toMatchObject({ name: 'notes.md', text: 'hello' })
    expect(osDragUris).not.toHaveBeenCalled()
  })

  it('leaves a dropped web link to the editor', async () => {
    const { result } = renderHook(() => useComposerFiles(false))
    const event = dropEvent([], ['text/uri-list'], 'https://example.com/')

    await drop(result, event)

    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(osDragUris).not.toHaveBeenCalled()
  })

  it('accepts a drag that may carry OS files on WebKitGTK', () => {
    const { result } = renderHook(() => useComposerFiles(false))
    const event = gtkDrop()

    result.current.dropHandlers.onDragOver(event)

    expect(event.preventDefault).toHaveBeenCalled()
  })

  it('takes no drop while disabled', async () => {
    const { result } = renderHook(() => useComposerFiles(true))
    const event = gtkDrop()

    await drop(result, event)

    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(osDragUris).not.toHaveBeenCalled()
  })
})
