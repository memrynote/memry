import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  useCreateBlockNote: vi.fn(),
  taskPrefetchProvider: vi.fn(),
  openLink: vi.fn()
}))

vi.mock('@blocknote/react', () => ({
  useCreateBlockNote: (...args: unknown[]) => {
    mocks.useCreateBlockNote(...args)
    throw new Error('Idle CanvasNoteBody must not mount useCreateBlockNote')
  }
}))

vi.mock('@/components/note/content-area/task-block/task-prefetch-context', () => ({
  TaskPrefetchProvider: ({ children }: { children: React.ReactNode }) => {
    mocks.taskPrefetchProvider()
    return children
  }
}))

vi.mock('@/lib/external-link-guard', () => ({
  openLink: (href: string) => mocks.openLink(href)
}))

import { CanvasNoteBody } from './canvas-note-body'

describe('CanvasNoteBody', () => {
  it('renders an idle preview without mounting BlockNote or TaskPrefetchProvider', () => {
    const { container } = render(
      <CanvasNoteBody markdown={'# Hello\n\nParagraph text'} noteId="n1" />
    )

    expect(mocks.useCreateBlockNote).not.toHaveBeenCalled()
    expect(mocks.taskPrefetchProvider).not.toHaveBeenCalled()
    expect(container.querySelector('[data-canvas-note-preview]')).toHaveAttribute(
      'data-note-id',
      'n1'
    )
    expect(container.querySelector('h1')).toHaveTextContent('Hello')
    expect(screen.getByText('Paragraph text')).toBeInTheDocument()
  })

  it('shows a task line with formatted bold and wiki link without raw task marker text', () => {
    const { container } = render(
      <CanvasNoteBody markdown="- [ ] **Dune** [[Dune (2021)]] x {task:t1}" noteId="n1" />
    )

    const taskItem = container.querySelector('[data-preview-task="t1"]')
    expect(taskItem).not.toBeNull()
    expect(taskItem).toHaveAttribute('data-content-type', 'taskBlock')
    expect(taskItem).toHaveAttribute('data-checked', 'false')
    expect(taskItem?.querySelector('strong')).toHaveTextContent('Dune')
    expect(taskItem?.querySelector('[data-wiki-link="Dune (2021)"]')).toHaveTextContent(
      'Dune (2021)'
    )
    expect(taskItem?.textContent).not.toContain('{task:t1}')
  })

  it('renders a body written with Windows line endings as structured blocks', () => {
    const markdown = [
      '## Goals',
      '',
      '- Ship the editor',
      '1. First',
      '',
      '- [ ] Call Ada {task:t2}',
      '- [x] Done item {check}',
      '- [ ] Dropped item {canceled}',
      '',
      '```ts',
      'const x = 1',
      '```',
      ''
    ].join('\r\n')
    const { container } = render(<CanvasNoteBody markdown={markdown} noteId="n1" />)

    expect(container.querySelector('h2')).toHaveTextContent('Goals')
    expect(screen.getByText('Ship the editor')).toBeInTheDocument()
    expect(container.querySelector('ol li')).toHaveTextContent('First')
    expect(container.querySelector('[data-preview-task="t2"]')).toHaveTextContent('Call Ada')
    expect(container.textContent).not.toContain('{task:t2}')
    expect(container.textContent).not.toContain('{check}')
    expect(container.textContent).not.toContain('{canceled}')
    expect(container.querySelector('[data-canceled="true"]')).toHaveTextContent('Dropped item')
    expect(container.querySelector('pre code')).toHaveTextContent('const x = 1')
  })

  it('renders callouts, inline formatting, wiki aliases, tables, and safe links', () => {
    const markdown = [
      '> [!warning] Watch out',
      '> Keep **safe** *formatting* and `code`',
      '',
      'See [[Architecture#Sync|Sync Spec]] and [Docs](https://memrynote.com/docs)',
      '',
      '| Key | Value |',
      '| --- | --- |',
      '| Mode | Fast |',
      '',
      '<!-- align:center -->'
    ].join('\n')

    const { container } = render(<CanvasNoteBody markdown={markdown} noteId="n2" />)

    const callout = container.querySelector('[data-callout-type="warning"]')
    expect(callout).not.toBeNull()
    expect(callout?.textContent).toContain('Watch out')
    expect(callout?.querySelector('strong')).toHaveTextContent('safe')
    expect(callout?.querySelector('em')).toHaveTextContent('formatting')
    expect(callout?.querySelector('code')).toHaveTextContent('code')

    expect(container.querySelector('[data-wiki-link="Architecture#Sync"]')).toHaveTextContent(
      'Sync Spec'
    )

    const link = screen.getByRole('link', { name: 'Docs' })
    expect(link).toHaveAttribute('href', 'https://memrynote.com/docs')
    fireEvent.click(link)
    expect(mocks.openLink).toHaveBeenCalledWith('https://memrynote.com/docs')

    expect(container.querySelector('table')).not.toBeNull()
    expect(screen.getByText('Fast')).toBeInTheDocument()
    expect(container.textContent).not.toContain('align:center')
  })

  it('escapes raw HTML and blocks unsafe javascript: URLs (zero XSS)', () => {
    const hostile = [
      '<script>window.__xss = 1</script>',
      '<img src=x onerror="window.__xss = 2" />',
      '[Click me](javascript:alert(1))',
      '![Bad img](javascript:alert(2))',
      'Special chars: 1 < 2 & 3 > 2'
    ].join('\n\n')

    const { container } = render(<CanvasNoteBody markdown={hostile} noteId="xss-1" />)

    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull()
    expect(container.querySelector('[onerror]')).toBeNull()
    expect(screen.getByText('Click me')).toBeInTheDocument()
    expect(container.textContent).toContain('Special chars: 1 < 2 & 3 > 2')
    expect(container.textContent).toContain('<script>window.__xss = 1</script>')
  })

  it('renders loose task lists without duplicate checkbox prefixes and preserves nested child blocks', () => {
    const markdown = [
      '- [ ] Task A',
      '',
      '  Follow-up note under Task A',
      '',
      '- [x] Task B {task:t9}',
      '',
      '- [ ] Task C'
    ].join('\n')

    const { container } = render(<CanvasNoteBody markdown={markdown} noteId="loose-1" />)
    const items = container.querySelectorAll('li[data-checked]')
    expect(items).toHaveLength(3)
    expect(items[0]).not.toHaveAttribute('data-content-type')
    expect(items[0]?.textContent).not.toContain('[ ]')
    expect(items[0]?.textContent).toContain('Task A')
    expect(items[0]?.textContent).toContain('Follow-up note under Task A')
    expect(items[1]).toHaveAttribute('data-preview-task', 't9')
    expect(items[1]).toHaveAttribute('data-content-type', 'taskBlock')
    expect(items[1]).toHaveAttribute('data-checked', 'true')
    expect(items[1]?.textContent).not.toContain('[x]')
    expect(items[1]?.textContent).toContain('Task B')
    expect(items[2]).not.toHaveAttribute('data-content-type')
    expect(items[2]?.textContent).not.toContain('[ ]')
    expect(items[2]?.textContent).toContain('Task C')
  })

  it('renders bookmark/youtube embeds as link pills, wiki embeds without stray bang, decoded entities, trimmed/internal links, and capped tables', () => {
    mocks.openLink.mockClear()
    const manyRows = Array.from({ length: 55 }, (_, i) => `| Row ${i} | Val ${i} |`).join('\n')
    const markdown = [
      '![bookmark](https://example.com/article)',
      '',
      '![youtube](https://youtube.com/watch?v=dQw4w9WgXcQ)',
      '',
      'Image embed: ![[diagram.png]]',
      '',
      'Entities: Tom &amp; Jerry &mdash; &quot;hi&quot; &#39;ok&#39; &amp;lt;tag&amp;gt;',
      '',
      '[External]( https://memrynote.com/guide ) and [Internal](memry://note/n-99)',
      '',
      '| Name | Value |',
      '| --- | --- |',
      manyRows
    ].join('\n')

    const { container } = render(<CanvasNoteBody markdown={markdown} noteId="polish-1" />)

    // Bookmark and YouTube render as embed links, never broken <img> tags.
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('[data-preview-embed="bookmark"]')).toHaveAttribute(
      'href',
      'https://example.com/article'
    )
    expect(container.querySelector('[data-preview-embed="youtube"]')).toHaveAttribute(
      'href',
      'https://youtube.com/watch?v=dQw4w9WgXcQ'
    )

    // Wiki embed drops the leading `!`.
    expect(container.querySelector('[data-wiki-embed="diagram.png"]')).toHaveTextContent(
      'diagram.png'
    )
    expect(container.textContent).not.toContain('!diagram.png')

    // HTML entities decode in one pass without double-decoding `&amp;lt;`.
    expect(container.textContent).toContain('Tom & Jerry \u2014 "hi" \'ok\' &lt;tag&gt;')

    // External link href is trimmed; memry: link never routes to OS openLink.
    const ext = screen.getByRole('link', { name: 'External' })
    expect(ext).toHaveAttribute('href', 'https://memrynote.com/guide')
    fireEvent.click(ext)
    expect(mocks.openLink).toHaveBeenCalledWith('https://memrynote.com/guide')

    const internal = container.querySelector('[data-memry-link="memry://note/n-99"]')
    expect(internal).toHaveTextContent('Internal')
    fireEvent.click(internal!)
    expect(mocks.openLink).toHaveBeenCalledTimes(1)

    // Tables cap rendered rows at 40 plus 1 truncation indicator row.
    expect(container.querySelectorAll('tbody tr')).toHaveLength(41)
    expect(container.querySelector('[data-preview-table-truncated="true"]')).not.toBeNull()
  })
})
