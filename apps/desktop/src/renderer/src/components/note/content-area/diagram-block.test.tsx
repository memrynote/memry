import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  mermaidParse: vi.fn(),
  mermaidRender: vi.fn(),
  initializeMermaid: vi.fn(),
  trimDiagramSVG: vi.fn((svg: string) => svg),
  withSVGFontFamily: vi.fn((svg: string) => svg),
  insertOrUpdateBlockForSlashMenu: vi.fn()
}))

vi.mock('mermaid', () => ({
  default: {
    parse: mocks.mermaidParse,
    render: mocks.mermaidRender
  }
}))

vi.mock('@blocknote/diagram-block', () => ({
  initializeMermaid: mocks.initializeMermaid,
  trimDiagramSVG: mocks.trimDiagramSVG,
  withSVGFontFamily: mocks.withSVGFontFamily
}))

vi.mock('@blocknote/core/extensions', () => ({
  insertOrUpdateBlockForSlashMenu: mocks.insertOrUpdateBlockForSlashMenu
}))

vi.mock('@blocknote/react', () => ({
  createReactBlockSpec: vi.fn((config, impl) => () => ({ config, implementation: impl })),
  PreviewPlaceholder: ({ text, error }: { text: string; error?: boolean }) => (
    <div data-testid={error ? 'diagram-error' : 'diagram-empty'}>{text}</div>
  ),
  SourceBlockWithPreview: ({
    preview,
    error,
    errorPreview,
    emptySourcePlaceholder,
    source,
    contentRef
  }: {
    preview?: React.ReactNode
    error?: string
    errorPreview: React.ReactNode
    emptySourcePlaceholder: React.ReactNode
    source: string
    contentRef: React.Ref<HTMLDivElement>
  }) => (
    <div data-testid="source-block-with-preview">
      <div ref={contentRef} data-testid="diagram-content-ref" />
      {!source ? emptySourcePlaceholder : error ? errorPreview : preview}
    </div>
  )
}))

import {
  LazyDiagramBlockView,
  getDiagramSlashMenuItems,
  resetDiagramLoaderForTests
} from './diagram-block'

function makeRenderProps(source: string) {
  return {
    block: {
      id: 'diag-1',
      type: 'diagram' as const,
      props: {},
      content: source ? [{ type: 'text' as const, text: source, styles: {} }] : [],
      children: []
    },
    editor: {
      domElement: document.body,
      dictionary: {},
      schema: { blockSchema: { diagram: {} } }
    },
    contentRef: vi.fn()
  } as unknown as Parameters<typeof LazyDiagramBlockView>[0]
}

describe('diagram-block (lazy mermaid renderer)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetDiagramLoaderForTests()
    mocks.mermaidParse.mockResolvedValue(true)
    mocks.mermaidRender.mockResolvedValue({
      svg: '<svg id="mermaid-preview-0"><g>flowchart</g></svg>'
    })
  })

  it('keeps contentRef mounted on frame 1 and lazily loads mermaid to render SVG', async () => {
    const props = makeRenderProps('graph TD\nA --> B')
    const { container } = render(<LazyDiagramBlockView {...props} />)

    // contentRef is attached synchronously before mermaid finishes loading.
    expect(screen.getByTestId('diagram-content-ref')).toBeInTheDocument()

    await waitFor(() => expect(container.querySelector('svg#mermaid-preview-0')).not.toBeNull())
    expect(mocks.initializeMermaid).toHaveBeenCalledTimes(1)
    expect(mocks.mermaidParse).toHaveBeenCalledWith('graph TD\nA --> B')
    expect(mocks.mermaidRender).toHaveBeenCalledTimes(1)
  })

  it('does not load mermaid when diagram source is empty', async () => {
    const props = makeRenderProps('   ')
    render(<LazyDiagramBlockView {...props} />)

    expect(screen.getByTestId('diagram-empty')).toHaveTextContent('Add a Mermaid diagram')
    await Promise.resolve()
    expect(mocks.initializeMermaid).not.toHaveBeenCalled()
    expect(mocks.mermaidParse).not.toHaveBeenCalled()
  })

  it('renders error preview cleanly when mermaid rejects invalid syntax', async () => {
    mocks.mermaidParse.mockRejectedValueOnce(new Error('Parse error on line 1'))
    const props = makeRenderProps('not valid mermaid')
    render(<LazyDiagramBlockView {...props} />)

    await waitFor(() =>
      expect(screen.getByTestId('diagram-error')).toHaveTextContent('Invalid diagram')
    )
  })

  it('exposes the Diagram slash menu item without importing mermaid', () => {
    const editor = {
      dictionary: {},
      schema: { blockSchema: { diagram: {} } }
    } as unknown as Parameters<typeof getDiagramSlashMenuItems>[0]

    const items = getDiagramSlashMenuItems(editor)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      title: 'Diagram',
      aliases: expect.arrayContaining(['mermaid', 'diagram', 'flowchart', 'chart', 'graph'])
    })

    items[0].onItemClick()
    expect(mocks.insertOrUpdateBlockForSlashMenu).toHaveBeenCalledWith(editor, {
      type: 'diagram',
      content: 'graph TD\n    A[Start] --> B[Stop]'
    })
  })
})
