import { BlockNoteEditor } from '@blocknote/core'
import { act, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useBlockNoteSetup } from '@/components/note/content-area/hooks/use-block-note-setup'
import { PortalAncestryContext } from '@/components/note/content-area/portal/portal-context'
import {
  descendPortalAncestry,
  ROOT_PORTAL_ANCESTRY
} from '@/components/note/content-area/portal/portal-state'
import { TabIdentityProvider } from '@/contexts/tabs/tab-identity'
import { publishActiveContext, runCommand, useEditorTarget, type EditorHandle } from '.'
import { resetCommandStoreForTests } from './store'
import { applyEditorAction, EDITOR_ACTIONS, useEditorCommands } from './use-editor-commands'

const mocks = vi.hoisted(() => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  toastError: vi.fn()
}))

vi.mock('@/lib/logger', () => ({ createLogger: () => mocks.logger }))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))

function makeEditor(block: unknown = { id: 'block' }) {
  const domElement = document.createElement('div')
  const inner = document.createElement('span')
  inner.tabIndex = 0
  domElement.appendChild(inner)
  document.body.appendChild(domElement)
  return {
    toggleStyles: vi.fn(),
    getTextCursorPosition: vi.fn(() => ({ block })),
    updateBlock: vi.fn(),
    insertBlocks: vi.fn(),
    undo: vi.fn(() => true),
    redo: vi.fn(() => true),
    focus: vi.fn(),
    setTextCursorPosition: vi.fn(),
    insertInlineContent: vi.fn(),
    domElement,
    focusInside: () => inner.focus()
  } satisfies EditorHandle & { focusInside: () => void }
}

type TestEditor = ReturnType<typeof makeEditor>

const mounted: BlockNoteEditor[] = []
const SOURCE_ANCESTRY = descendPortalAncestry(ROOT_PORTAL_ANCESTRY, {
  kind: 'note',
  note: 'source',
  hide: []
})

function mountNote(id: string) {
  const editor = BlockNoteEditor.create({
    initialContent: [{ id, type: 'paragraph', content: id }]
  })
  const container = document.createElement('div')
  document.body.appendChild(container)
  editor.mount(container)
  mounted.push(editor)
  return { editor, container }
}

/** The same registration hook used by both the host ContentArea and its portal. */
function NoteTarget({
  note,
  portal = false
}: {
  note: ReturnType<typeof mountNote>
  portal?: boolean
}): ReactNode {
  return (
    <PortalAncestryContext.Provider value={portal ? SOURCE_ANCESTRY : ROOT_PORTAL_ANCESTRY}>
      <NoteSetup note={note} />
    </PortalAncestryContext.Provider>
  )
}

function NoteSetup({ note }: { note: ReturnType<typeof mountNote> }): null {
  useBlockNoteSetup({ editor: note.editor, editorContainerRef: { current: note.container } })
  return null
}

function Editor({ editor }: { editor: TestEditor }): null {
  useEditorTarget(editor)
  return null
}

function Owner(): null {
  useEditorCommands()
  return null
}

const inTab = (tabId: string, node: ReactNode): ReactNode => (
  <TabIdentityProvider tabId={tabId} groupId={`group-${tabId}`}>
    {node}
  </TabIdentityProvider>
)

beforeEach(() => {
  resetCommandStoreForTests()
  vi.clearAllMocks()
})

afterEach(() => {
  for (const editor of mounted.splice(0)) editor.unmount()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('applyEditorAction', () => {
  const act_ = (editor: TestEditor, id: keyof typeof EDITOR_ACTIONS) =>
    applyEditorAction(editor, EDITOR_ACTIONS[id])

  it('toggles inline styles without needing a block', () => {
    const editor = makeEditor()
    editor.getTextCursorPosition.mockReturnValue(undefined as never)
    expect(act_(editor, 'editor.bold')).toBe(true)
    expect(editor.toggleStyles).toHaveBeenCalledWith({ bold: true })
  })

  it('offers every heading level the editor supports, 1 through 6', () => {
    for (const level of [1, 2, 3, 4, 5, 6] as const) {
      const block = { id: `h${level}` }
      const editor = makeEditor(block)
      expect(act_(editor, `editor.heading${level}`)).toBe(true)
      expect(editor.updateBlock).toHaveBeenCalledWith(block, { type: 'heading', props: { level } })
    }
  })

  it('converts the current block to a bullet list', () => {
    const block = { id: 'b2' }
    const editor = makeEditor(block)
    act_(editor, 'editor.insertBulletList')
    expect(editor.updateBlock).toHaveBeenCalledWith(block, { type: 'bulletListItem' })
  })

  it('inserts a fresh table block after the cursor', () => {
    const block = { id: 'b3' }
    const editor = makeEditor(block)
    expect(act_(editor, 'editor.insertTable')).toBe(true)
    const [blocks, ref, placement] = editor.insertBlocks.mock.calls[0]
    expect((blocks[0] as { type: string }).type).toBe('table')
    expect(ref).toBe(block)
    expect(placement).toBe('after')
  })

  it('returns false when no block is focused for a block command', () => {
    const editor = makeEditor()
    editor.getTextCursorPosition.mockReturnValue(undefined as never)
    expect(act_(editor, 'editor.heading1')).toBe(false)
    expect(editor.updateBlock).not.toHaveBeenCalled()
  })
})

describe('editor commands target the active pane', () => {
  it('formats the editor of the active tab, not the last one mounted', async () => {
    const first = makeEditor()
    const second = makeEditor()
    render(
      <>
        <Owner />
        {inTab('tab-a', <Editor editor={first} />)}
        {inTab('tab-b', <Editor editor={second} />)}
      </>
    )

    act(() => publishActiveContext({ activeTabId: 'tab-a', activeGroupId: 'g' }))
    await expect(runCommand('editor.bold', 'menu')).resolves.toBe('ran')
    expect(first.toggleStyles).toHaveBeenCalledWith({ bold: true })
    expect(second.toggleStyles).not.toHaveBeenCalled()

    act(() => publishActiveContext({ activeTabId: 'tab-b', activeGroupId: 'g' }))
    await runCommand('editor.insertTable', 'menu')
    expect(second.insertBlocks).toHaveBeenCalledTimes(1)
    expect(first.insertBlocks).not.toHaveBeenCalled()
  })

  it('picks the editor focused last when a tab holds several', async () => {
    const top = makeEditor()
    const bottom = makeEditor()
    render(
      <>
        <Owner />
        {inTab(
          'journal',
          <>
            <Editor editor={top} />
            <Editor editor={bottom} />
          </>
        )}
      </>
    )
    act(() => publishActiveContext({ activeTabId: 'journal', activeGroupId: 'g' }))

    // Neither was focused: the most recently mounted one wins.
    await runCommand('editor.italic', 'menu')
    expect(bottom.toggleStyles).toHaveBeenCalledWith({ italic: true })

    act(() => top.focusInside())
    await runCommand('editor.code', 'menu')
    expect(top.toggleStyles).toHaveBeenCalledWith({ code: true })
    expect(bottom.toggleStyles).toHaveBeenCalledTimes(1)
  })

  it('targets real note blocks on lazy portal mount, explicit focus, blur, and unmount', async () => {
    const host = mountNote('host')
    const source = mountNote('source')
    const targets = (showPortal: boolean) => (
      <>
        <Owner />
        {inTab(
          'restored-tab',
          <>
            <NoteTarget note={host} />
            {showPortal && <NoteTarget note={source} portal />}
          </>
        )}
      </>
    )
    const { rerender } = render(targets(false))
    act(() => publishActiveContext({ activeTabId: 'restored-tab', activeGroupId: 'g' }))
    // Lazy mount after session restore: no editor has received focus yet.
    rerender(targets(true))
    expect(document.activeElement).toBe(document.body)
    const run = async (
      id: Parameters<typeof runCommand>[0],
      trigger: Parameters<typeof runCommand>[1] = 'menu'
    ) => {
      await act(async () => {
        await expect(runCommand(id, trigger)).resolves.toBe('ran')
      })
    }

    await run('editor.heading1')
    expect({
      host: host.editor.getBlock('host'),
      source: source.editor.getBlock('source')
    }).toMatchObject({
      host: { type: 'heading', props: { level: 1 } },
      source: { type: 'paragraph' }
    })

    act(() => source.editor.focus())
    expect(document.activeElement).toBe(source.editor.domElement)
    await run('editor.insertCodeBlock', 'keyboard')
    expect(source.editor.getBlock('source')?.type).toBe('codeBlock')
    expect(host.editor.getBlock('host')).toMatchObject({ type: 'heading', props: { level: 1 } })

    const elsewhere = document.createElement('button')
    document.body.appendChild(elsewhere)
    act(() => elsewhere.focus())
    await run('editor.heading2')
    expect(host.editor.getBlock('host')).toMatchObject({ type: 'heading', props: { level: 2 } })
    expect(source.editor.getBlock('source')?.type).toBe('codeBlock')

    act(() => source.editor.focus())
    await run('editor.body')
    expect(source.editor.getBlock('source')?.type).toBe('paragraph')
    act(() => host.editor.focus())
    await run('editor.heading3', 'keyboard')
    expect(host.editor.getBlock('host')).toMatchObject({ type: 'heading', props: { level: 3 } })
    expect(source.editor.getBlock('source')?.type).toBe('paragraph')

    act(() => source.editor.focus())
    rerender(targets(false))
    await run('editor.heading4')
    expect(host.editor.getBlock('host')).toMatchObject({ type: 'heading', props: { level: 4 } })
    expect(source.editor.getBlock('source')?.type).toBe('paragraph')
  })

  it('does not enable the only portal target until it receives focus, or after blur', async () => {
    const source = mountNote('source')
    render(
      <>
        <Owner />
        {inTab('tab-without-host-yet', <NoteTarget note={source} portal />)}
      </>
    )
    act(() => publishActiveContext({ activeTabId: 'tab-without-host-yet', activeGroupId: 'g' }))
    await expect(runCommand('editor.heading1', 'menu')).resolves.toBe('unavailable')
    expect(source.editor.getBlock('source')?.type).toBe('paragraph')

    act(() => source.editor.focus())
    await expect(runCommand('editor.heading1', 'menu')).resolves.toBe('ran')
    expect(source.editor.getBlock('source')).toMatchObject({ type: 'heading', props: { level: 1 } })

    await act(async () => source.editor.domElement?.blur())
    await expect(runCommand('editor.heading2', 'menu')).resolves.toBe('unavailable')
    expect(source.editor.getBlock('source')).toMatchObject({ type: 'heading', props: { level: 1 } })
  })

  it('is unavailable in a tab without an editor, and again once its editor unmounts', async () => {
    const editor = makeEditor()
    const { rerender } = render(
      <>
        <Owner />
        {inTab('tab-a', <Editor editor={editor} />)}
      </>
    )
    act(() => publishActiveContext({ activeTabId: 'tab-b', activeGroupId: 'g' }))
    await expect(runCommand('editor.bold', 'menu')).resolves.toBe('unavailable')

    act(() => publishActiveContext({ activeTabId: 'tab-a', activeGroupId: 'g' }))
    await expect(runCommand('editor.bold', 'menu')).resolves.toBe('ran')

    rerender(<Owner />)
    await expect(runCommand('editor.bold', 'menu')).resolves.toBe('unavailable')
  })
})

describe('undo and redo', () => {
  // oxlint-disable-next-line typescript/no-deprecated -- document.execCommand is the only way to trigger native undo/redo in inputs; no standard replacement
  const originalExecCommand = document.execCommand

  afterEach(() => {
    // oxlint-disable-next-line typescript/no-deprecated -- document.execCommand is the only way to trigger native undo/redo in inputs; no standard replacement
    document.execCommand = originalExecCommand
  })

  function renderEditor(editor: TestEditor): void {
    render(
      <>
        <Owner />
        {inTab('tab-a', <Editor editor={editor} />)}
      </>
    )
  }

  it('routes undo and redo to the editor history while focus is inside it', async () => {
    const editor = makeEditor()
    renderEditor(editor)
    editor.focusInside()

    await runCommand('editor.undo', 'menu')
    expect(editor.undo).toHaveBeenCalledTimes(1)
    await runCommand('editor.redo', 'menu')
    expect(editor.redo).toHaveBeenCalledTimes(1)
  })

  it('uses the innermost editor history when the outer DOM contains the focused portal', async () => {
    const host = makeEditor()
    const portal = makeEditor()
    host.domElement.append(portal.domElement)
    render(
      <>
        <Owner />
        {inTab(
          'nested-tab',
          <>
            <Editor editor={host} />
            <Editor editor={portal} />
          </>
        )}
      </>
    )
    act(() => portal.focusInside())
    await runCommand('editor.undo', 'menu')
    expect(portal.undo).toHaveBeenCalledTimes(1)
    expect(host.undo).not.toHaveBeenCalled()
  })

  it('leaves the editor history alone when focus is outside it', async () => {
    const editor = makeEditor()
    renderEditor(editor)
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()

    await runCommand('editor.undo', 'menu')
    expect(editor.undo).not.toHaveBeenCalled()
  })

  it('keeps native undo for focused inputs and textareas, with no editor mounted', async () => {
    const execCommand = vi.fn()
    // oxlint-disable-next-line typescript/no-deprecated -- document.execCommand is the only way to trigger native undo/redo in inputs; no standard replacement
    document.execCommand = execCommand
    render(<Owner />)

    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    await expect(runCommand('editor.undo', 'menu')).resolves.toBe('ran')
    expect(execCommand).toHaveBeenCalledWith('undo')

    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    textarea.focus()
    await runCommand('editor.redo', 'menu')
    expect(execCommand).toHaveBeenCalledWith('redo')
  })

  it('gives other contenteditable surfaces the native command', async () => {
    const editor = makeEditor()
    renderEditor(editor)
    const execCommand = vi.fn()
    // oxlint-disable-next-line typescript/no-deprecated -- document.execCommand is the only way to trigger native undo/redo in inputs; no standard replacement
    document.execCommand = execCommand

    const composer = document.createElement('div')
    composer.tabIndex = 0
    Object.defineProperty(composer, 'isContentEditable', { value: true })
    document.body.appendChild(composer)
    composer.focus()

    await runCommand('editor.undo', 'menu')
    expect(execCommand).toHaveBeenCalledWith('undo')
    expect(editor.undo).not.toHaveBeenCalled()
  })

  it('reports an editor that throws instead of crashing the menu', async () => {
    const editor = makeEditor()
    editor.undo.mockImplementation(() => {
      throw new Error('not ready')
    })
    renderEditor(editor)
    editor.focusInside()

    await expect(runCommand('editor.undo', 'menu')).resolves.toBe('failed')
    expect(mocks.logger.error).toHaveBeenCalled()
  })
})
