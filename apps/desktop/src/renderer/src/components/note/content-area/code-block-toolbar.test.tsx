import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Profiler } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CodeBlockToolbar } from './code-block-toolbar'

let selectionChangeCallback: (() => void) | null = null
let mockLiveView: {
  state: {
    selection: {
      $from: {
        depth: number
        parent: { type: { name: string }; attrs: Record<string, unknown> }
        node: (d: number) => { type: { name: string }; attrs: Record<string, unknown> }
      }
    }
  }
} | null = null

const editor = {
  isEditable: true,
  getBlock: vi.fn(() => ({ type: 'codeBlock', props: { language: 'powershell' } })),
  updateBlock: vi.fn(),
  getTextCursorPosition: vi.fn(() => ({ block: { type: 'paragraph', id: 'p1' } })),
  _tiptapEditor: {
    get editorView() {
      return mockLiveView
    },
    get view() {
      return mockLiveView
    }
  }
}

vi.mock('@blocknote/react', () => ({
  useBlockNoteEditor: () => editor,
  useEditorSelectionChange: (cb: () => void) => {
    selectionChangeCallback = cb
  }
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key.split('.').at(-1) ?? key })
}))

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

const writeText = vi.fn<(text: string) => Promise<void>>()

function makeEditor(code = 'Get-ChildItem') {
  const container = document.createElement('div')
  const block = document.createElement('div')
  block.dataset.contentType = 'codeBlock'
  block.dataset.id = 'code-1'
  block.getBoundingClientRect = vi.fn(
    () => ({ top: 100, left: 40, right: 440, bottom: 200 }) as DOMRect
  )
  const pre = document.createElement('pre')
  pre.textContent = code
  block.appendChild(pre)
  container.appendChild(block)
  document.body.appendChild(container)
  return { container, block, pre }
}

describe('CodeBlockToolbar', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    writeText.mockReset().mockResolvedValue(undefined)
    editor.updateBlock.mockReset()
    editor.getTextCursorPosition.mockReset().mockReturnValue({
      block: { type: 'paragraph', id: 'p1' }
    })
    toastError.mockReset()
    selectionChangeCallback = null
    mockLiveView = null
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })
  })

  it('shows nothing until the pointer is over a code block', () => {
    // #given
    const { container } = makeEditor()

    // #when
    render(<CodeBlockToolbar containerEl={container} />)

    // #then
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('copies the block’s code, then confirms', async () => {
    // #given
    const { container, pre } = makeEditor('Get-ChildItem')
    render(<CodeBlockToolbar containerEl={container} />)

    // #when
    fireEvent.pointerOver(pre)
    fireEvent.click(screen.getByRole('button', { name: 'copy' }))

    // #then
    expect(writeText).toHaveBeenCalledWith('Get-ChildItem')
    await waitFor(() => expect(screen.getByRole('button', { name: 'copied' })).toBeTruthy())
  })

  it('tells the user when the clipboard refuses the write', async () => {
    // #given a clipboard that rejects, as an unfocused window's does.
    writeText.mockRejectedValue(new DOMException('', 'NotAllowedError'))
    const { container, pre } = makeEditor()
    render(<CodeBlockToolbar containerEl={container} />)

    // #when
    fireEvent.pointerOver(pre)
    fireEvent.click(screen.getByRole('button', { name: 'copy' }))

    // #then an error toast, and no "Copied" confirmation.
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('clipboardFailed'))
    expect(screen.getByRole('button', { name: 'copy' })).toBeTruthy()
  })

  it('places itself in the block’s block-start / inline-end corner', () => {
    // #given a 400px-wide block at top 100, right 440.
    const { container, pre } = makeEditor()
    render(<CodeBlockToolbar containerEl={container} />)

    // #when
    fireEvent.pointerOver(pre)

    // #then 8px in from the top, its inline-end edge 8px in from the right.
    const toolbar = screen.getByRole('button').parentElement
    expect(toolbar?.style.top).toBe('108px')
    expect(toolbar?.style.left).toBe('432px')
    expect(toolbar?.style.transform).toBe('translateX(-100%)')
  })

  it('writes the picked language back to the block', () => {
    // #given
    const { container, pre } = makeEditor()
    render(<CodeBlockToolbar containerEl={container} />)
    fireEvent.pointerOver(pre)

    // #when
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'kusto' } })

    // #then
    expect(editor.updateBlock).toHaveBeenCalledWith('code-1', {
      type: 'codeBlock',
      props: { language: 'kusto' }
    })
  })

  it('goes away when the pointer moves to a non-code block', () => {
    // #given
    const { container, pre } = makeEditor()
    const paragraph = document.createElement('p')
    container.appendChild(paragraph)
    render(<CodeBlockToolbar containerEl={container} />)
    fireEvent.pointerOver(pre)
    expect(screen.getByRole('button')).toBeTruthy()

    // #when
    fireEvent.pointerOver(paragraph)

    // #then
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('does not re-render on global scroll or resize while idle, and remeasures while active', () => {
    const { container, block, pre } = makeEditor()
    let renders = 0
    render(
      <Profiler
        id="code-toolbar"
        onRender={() => {
          renders++
        }}
      >
        <CodeBlockToolbar containerEl={container} />
      </Profiler>
    )
    const afterMount = renders

    // Dispatch unrelated scroll and resize events while no code block is active.
    act(() => {
      for (let i = 0; i < 20; i++) {
        window.dispatchEvent(new Event('scroll'))
        window.dispatchEvent(new Event('resize'))
      }
    })
    expect(renders).toBe(afterMount)

    // Hover the code block, change its rect, and fire scroll: toolbar remeasures.
    fireEvent.pointerOver(pre)
    expect(screen.getByRole('button').parentElement?.style.top).toBe('108px')

    ;(block.getBoundingClientRect as ReturnType<typeof vi.fn>).mockReturnValue({
      top: 240,
      left: 40,
      right: 440,
      bottom: 340
    })
    act(() => {
      window.dispatchEvent(new Event('scroll'))
    })
    expect(screen.getByRole('button').parentElement?.style.top).toBe('248px')
  })

  it('skips getTextCursorPosition on selectionChange outside code blocks and focuses regular code blocks', () => {
    const { container } = makeEditor()
    render(<CodeBlockToolbar containerEl={container} />)

    // Caret in a paragraph: O(1) ProseMirror check avoids editor.getTextCursorPosition().
    mockLiveView = {
      state: {
        selection: {
          $from: {
            depth: 2,
            parent: { type: { name: 'paragraph' }, attrs: {} },
            node: () => ({ type: { name: 'blockContainer' }, attrs: { id: 'p1' } })
          }
        }
      }
    }
    act(() => {
      selectionChangeCallback?.()
    })
    expect(editor.getTextCursorPosition).not.toHaveBeenCalled()
    expect(screen.queryByRole('button')).toBeNull()

    // Caret in a drawn memry-portal code block: stays hidden without getTextCursorPosition().
    mockLiveView = {
      state: {
        selection: {
          $from: {
            depth: 2,
            parent: { type: { name: 'codeBlock' }, attrs: { language: 'memry-portal' } },
            node: () => ({ type: { name: 'blockContainer' }, attrs: { id: 'portal-1' } })
          }
        }
      }
    }
    act(() => {
      selectionChangeCallback?.()
    })
    expect(editor.getTextCursorPosition).not.toHaveBeenCalled()
    expect(screen.queryByRole('button')).toBeNull()

    // Caret in a regular codeBlock: mounts toolbar using container block id directly.
    mockLiveView = {
      state: {
        selection: {
          $from: {
            depth: 2,
            parent: { type: { name: 'codeBlock' }, attrs: { language: 'powershell' } },
            node: () => ({ type: { name: 'blockContainer' }, attrs: { id: 'code-1' } })
          }
        }
      }
    }
    act(() => {
      selectionChangeCallback?.()
    })
    expect(editor.getTextCursorPosition).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'copy' })).toBeTruthy()
  })
})
