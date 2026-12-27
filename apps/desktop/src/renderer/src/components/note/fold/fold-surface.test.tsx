import { useEffect, useRef, useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { FoldLayers, FoldLevel } from '@memry/contracts/note-fold'
import { commands, events } from '../../../../../generated/bindings'
import { layers } from './fold-fixtures'
import { FoldLevelControl } from './fold-level-control'
import { FoldSurface } from './fold-surface'
import { useNoteFold } from './use-note-fold'
import { useEditorTarget, type EditorHandle } from '@/commands/editor-target'

function Host({ wordCount = 1104 }: { wordCount?: number }) {
  const fold = useNoteFold('note-1', wordCount)
  return (
    <>
      {fold.control && <FoldLevelControl {...fold.control} />}
      <FoldSurface fold={fold}>
        <div data-testid="editor" contentEditable suppressContentEditableWarning>
          the editor
        </div>
      </FoldSurface>
    </>
  )
}

function serve(snapshot: FoldLayers): void {
  vi.mocked(commands.foldRun).mockResolvedValue(snapshot)
}

/** Folds from the chrome control (to Brief), then picks the level on the pill. */
async function chooseLevel(level: FoldLevel): Promise<void> {
  await userEvent.click(await screen.findByTestId('note-fold-control'))
  if (level !== 'brief')
    await userEvent.click(await screen.findByTestId(`note-fold-level-${level}`))
}

function TypingHost({ editor }: { editor: EditorHandle }) {
  const fold = useNoteFold('note-1', 1104)
  const node = useRef<HTMLDivElement>(null)
  const [handle, setHandle] = useState<EditorHandle | null>(null)
  useEffect(() => {
    // oxlint-disable-next-line react-you-might-not-need-an-effect/no-derived-state -- test host mirrors the DOM node ref after mount; the ref is unavailable during render
    setHandle({ ...editor, domElement: node.current ?? undefined })
  }, [editor])
  useEditorTarget(handle)
  return (
    <>
      {fold.control && <FoldLevelControl {...fold.control} />}
      <FoldSurface fold={fold}>
        <div ref={node}>
          <div className="ProseMirror" contentEditable suppressContentEditableWarning>
            <div className="bn-block" data-id="b1">
              <div className="bn-block-content">Where we are</div>
            </div>
            <div className="bn-block" data-id="b2">
              <div className="bn-block-content">
                First sentence here. Second sentence here. Third sentence here.
              </div>
            </div>
            <div className="bn-block" data-id="b3">
              <div className="bn-block-content">Next steps are the changelog and the email.</div>
            </div>
          </div>
        </div>
      </FoldSurface>
    </>
  )
}

function fakeEditor(): EditorHandle & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    setTextCursorPosition: (block, placement) => calls.push(`cursor:${block}:${placement}`),
    insertInlineContent: (content) => calls.push(`insert:${content.join('')}`),
    toggleStyles: () => {},
    getTextCursorPosition: () => undefined,
    updateBlock: () => {},
    insertBlocks: () => {},
    undo: () => true,
    redo: () => true,
    focus: () => {}
  }
}

describe('FoldSurface', () => {
  beforeEach(() => {
    vi.mocked(commands.foldRun).mockReset()
    // The first-note hint has its own test; it must not sit over these.
    localStorage.setItem('memry:note-fold-hint-seen', '1')
    Element.prototype.scrollIntoView = vi.fn()
  })

  it('shows no level control for a note too short to fold', async () => {
    serve(layers({ status: 'short', totalWords: 90 }))
    render(<Host wordCount={90} />)
    await waitFor(() => expect(commands.foldRun).toHaveBeenCalledWith('note-1', 'full'))
    expect(screen.queryByTestId('note-fold-control')).toBeNull()
    expect(screen.queryByTestId('note-fold-overlay')).toBeNull()
  })

  it('opens at Full: the editor shows and no overlay covers it', async () => {
    serve(layers())
    render(<Host />)
    await screen.findByTestId('note-fold-control')
    expect(screen.getByTestId('editor')).toBeVisible()
    expect(screen.queryByTestId('note-fold-overlay')).toBeNull()
  })

  it('folds over the editor without unmounting it, and Esc returns to Full', async () => {
    serve(layers())
    render(<Host />)
    await chooseLevel('brief')

    expect(await screen.findByTestId('note-fold-overlay')).toBeInTheDocument()
    expect(screen.getByTestId('note-fold-level')).toHaveTextContent('Brief')
    // The same editor node: folding never touches the document or its view.
    expect(screen.getByTestId('editor')).toBeInTheDocument()

    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('note-fold-overlay')).toBeNull())
    expect(screen.getByTestId('editor')).toBeVisible()
  })

  it('Esc closes an opened paragraph before it leaves the fold', async () => {
    serve(layers())
    render(<Host />)
    await chooseLevel('takeaway')
    await userEvent.click(await screen.findByText('Pro stays at $8'))
    expect(screen.getByText('Opened to Full · click again to fold')).toBeInTheDocument()

    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByText('Opened to Full · click again to fold')).toBeNull()
    )
    expect(screen.getByTestId('note-fold-overlay')).toBeInTheDocument()
  })

  it('returns to Full when the reader starts typing over the fold', async () => {
    serve(layers())
    render(<Host />)
    await chooseLevel('brief')
    const overlay = await screen.findByTestId('note-fold-overlay')

    fireEvent.keyDown(overlay, { key: 'a' })
    await waitFor(() => expect(screen.queryByTestId('note-fold-overlay')).toBeNull())
  })

  it('shows Brief for a level still being written, then switches when it arrives', async () => {
    serve(layers({ ready: [], status: 'writing' }))
    let notify: (event: { noteId: string }) => void = () => {}
    vi.mocked(events.noteFoldUpdatedEvent.listen).mockImplementation((callback) => {
      notify = (payload) => callback({ event: 'note-fold-updated-event', id: 0, payload })
      return Promise.resolve(() => {})
    })
    render(<Host />)
    await chooseLevel('key')
    expect(await screen.findByTestId('note-fold-body')).toHaveAttribute('data-fold-level', 'brief')

    serve(layers())
    notify({ noteId: 'note-1' })
    await waitFor(() =>
      expect(screen.getByTestId('note-fold-body')).toHaveAttribute('data-fold-level', 'key')
    )
  })

  it('steps one level per ctrl+scroll gesture and leaves plain scrolling alone', async () => {
    serve(layers())
    render(<Host />)
    await screen.findByTestId('note-fold-control')
    const editor = screen.getByTestId('editor')

    expect(fireEvent.wheel(editor, { deltaY: 100 })).toBe(true)
    expect(screen.queryByTestId('note-fold-overlay')).toBeNull()

    // Page zoom from a pinch is cancelled inside the note area.
    expect(fireEvent.wheel(editor, { deltaY: 100, ctrlKey: true })).toBe(false)
    expect(await screen.findByTestId('note-fold-body')).toHaveAttribute('data-fold-level', 'brief')
  })

  it('copies the folded view as Markdown on ⌘C, so the editor can paste it back as blocks', async () => {
    serve(layers())
    render(<Host />)
    await chooseLevel('takeaway')
    await screen.findByTestId('note-fold-overlay')

    const setData = vi.fn()
    const event = new Event('copy', { bubbles: true, cancelable: true })
    Object.assign(event, { clipboardData: { setData } })
    screen.getByTestId('note-fold-overlay').dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    expect(setData).toHaveBeenCalledWith(
      'text/plain',
      expect.stringContaining('## Where we are\n\nThe team plan barely sold')
    )
  })

  it('types the first character at the first paragraph on screen when none was touched', async () => {
    serve(layers())
    const editor = fakeEditor()
    render(<TypingHost editor={editor} />)
    await chooseLevel('brief')
    const overlay = await screen.findByTestId('note-fold-overlay')
    // p1 is scrolled past; p2 is the first line in view.
    const onScreen = (hash: string, top: number): void => {
      const line = overlay.querySelector(`[data-fold-paragraph="${hash}"]`) as HTMLElement
      line.getBoundingClientRect = () => ({ top, bottom: top + 28 }) as DOMRect
    }
    onScreen('p1', -100)
    onScreen('p2', 40)
    onScreen('p3', 90)

    fireEvent.keyDown(overlay, { key: 'x' })
    await waitFor(() => expect(editor.calls).toEqual(['cursor:b2:end', 'insert:x']))
  })

  it("types the character at the note's end rather than losing it when nothing is in view", async () => {
    serve(layers())
    const editor = fakeEditor()
    render(<TypingHost editor={editor} />)
    await chooseLevel('brief')
    fireEvent.keyDown(await screen.findByTestId('note-fold-overlay'), { key: 'y' })
    await waitFor(() => expect(editor.calls).toEqual(['cursor:b3:end', 'insert:y']))
  })

  it('types at the paragraph the reader last opened', async () => {
    serve(layers())
    const editor = fakeEditor()
    render(<TypingHost editor={editor} />)
    await chooseLevel('takeaway')
    await userEvent.click(await screen.findByText('Pro stays at $8'))
    fireEvent.keyDown(screen.getByTestId('note-fold-overlay'), { key: 'z' })
    await waitFor(() => expect(editor.calls).toEqual(['cursor:b2:end', 'insert:z']))
  })

  it('shows why unattended folding paused, surfaces usage limit detail, and lets the reader resume', async () => {
    const detail = "You've hit your limit · resets 5am"
    serve(layers({ ready: [], status: 'paused', pauseReason: 'rate_limit', pauseDetail: detail }))
    vi.mocked(commands.foldRetry).mockResolvedValue(
      layers({ ready: [], status: 'writing', pauseReason: null, pauseDetail: null })
    )
    render(<Host />)
    await chooseLevel('brief')

    const resumeButton = await screen.findByRole('button', {
      name: 'Paused (agent limit reached) · Resume'
    })
    expect(screen.getByTestId('note-fold-pause-detail')).toHaveTextContent(detail)
    await userEvent.click(resumeButton)
    expect(commands.foldRetry).toHaveBeenCalledWith('note-1')
  })

  it('toasts the usage limit message when a live fold transitions from writing to paused', async () => {
    const warnSpy = vi.spyOn(toast, 'warning').mockImplementation(() => '')
    try {
      const detail = "You've hit your limit · resets 5am"
      serve(layers({ ready: [], status: 'writing', agent: 'Claude' }))
      let notify: (event: { noteId: string }) => void = () => {}
      vi.mocked(events.noteFoldUpdatedEvent.listen).mockImplementationOnce((callback) => {
        notify = (payload) => callback({ event: 'note-fold-updated-event', id: 0, payload })
        return Promise.resolve(() => {})
      })
      render(<Host />)
      await screen.findByTestId('note-fold-control')
      expect(warnSpy).not.toHaveBeenCalled()

      serve(
        layers({
          ready: [],
          status: 'paused',
          pauseReason: 'rate_limit',
          pauseDetail: detail,
          agent: 'Claude'
        })
      )
      notify({ noteId: 'note-1' })
      await waitFor(() =>
        expect(warnSpy).toHaveBeenCalledWith(`Claude: ${detail}`, { id: 'note-fold-rate-limit' })
      )
    } finally {
      warnSpy.mockRestore()
    }
  })
})
