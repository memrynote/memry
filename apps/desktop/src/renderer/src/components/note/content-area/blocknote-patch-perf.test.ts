import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BlockNoteEditor, getBlockFromPos } from '@blocknote/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { editorSchema, type EditorSchema } from './editor-schema'

// pdf.js and Mermaid need browser APIs jsdom lacks; editorSchema imports them transitively.
vi.mock('react-pdf', () => ({
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } }
}))
vi.mock('mermaid', () => ({
  default: {
    initialize: () => undefined,
    parse: () => Promise.resolve(true),
    render: () => Promise.resolve({ svg: '<svg/>' })
  }
}))

const mountedEditors: Array<{ editor: EditorSchema['BlockNoteEditor']; host: HTMLElement }> = []

function mountEditor(initialContent: EditorSchema['PartialBlock'][]) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const editor = BlockNoteEditor.create({
    schema: editorSchema,
    initialContent
  })
  editor.mount(host)
  mountedEditors.push({ editor, host })
  return { editor, host }
}

afterEach(() => {
  while (mountedEditors.length > 0) {
    const entry = mountedEditors.pop()!
    try {
      entry.editor.unmount()
    } catch {
      // Ignore jsdom teardown noise
    }
    entry.host.remove()
  }
})

describe('@blocknote/core patch: O(1) addNodeView, BlockContainer data-* attrs, and fast uniqueID$', () => {
  it('stamps data-block-* attributes on .bn-block-outer and .bn-block for all block types and updates them on live edits', () => {
    const { editor, host } = mountEditor([
      { id: 'p-empty', type: 'paragraph', content: '' },
      {
        id: 'p-colored',
        type: 'paragraph',
        props: { textColor: 'red', backgroundColor: 'yellow' },
        content: 'Colored'
      },
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Title' },
      { id: 'h3', type: 'heading', props: { level: 3 }, content: 'Sub' },
      {
        id: 'bullet-parent',
        type: 'bulletListItem',
        content: 'Parent',
        children: [{ id: 'bullet-child', type: 'bulletListItem', content: 'Child' }]
      },
      { id: 'num-1', type: 'numberedListItem', content: 'One' },
      { id: 'chk-1', type: 'checkListItem', props: { checked: false }, content: 'Todo' },
      { id: 'q-1', type: 'quote', content: 'Quote' },
      {
        id: 'code-1',
        type: 'codeBlock',
        props: { language: 'typescript' },
        content: 'const x = 1'
      },
      { id: 'div-1', type: 'divider' },
      {
        id: 'tbl-1',
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [{ cells: ['A', 'B'] }]
        }
      },
      {
        id: 'callout-1',
        type: 'callout',
        props: { type: 'warning', fold: 'open' },
        content: 'Heads up',
        children: [{ id: 'callout-child', type: 'paragraph', content: 'Nested' }]
      },
      {
        id: 'toggle-1',
        type: 'toggleListItem',
        content: 'Toggle section',
        children: [{ id: 'toggle-child', type: 'paragraph', content: 'Inside toggle' }]
      }
    ])

    const outer = (id: string) =>
      host.querySelector<HTMLElement>(`.bn-block-outer[data-id="${id}"]`)!
    const inner = (id: string) => host.querySelector<HTMLElement>(`.bn-block[data-id="${id}"]`)!

    expect(outer('p-empty').getAttribute('data-block-type')).toBe('paragraph')
    expect(inner('p-empty').getAttribute('data-block-empty')).toBe('true')
    expect(outer('p-empty').hasAttribute('data-has-children')).toBe(false)

    expect(inner('p-colored').getAttribute('data-block-empty')).toBeNull()
    expect(inner('p-colored').getAttribute('data-block-text-color')).toBe('red')
    expect(inner('p-colored').getAttribute('data-block-bg-color')).toBe('yellow')

    expect(outer('h1').getAttribute('data-block-type')).toBe('heading')
    expect(outer('h1').getAttribute('data-block-level')).toBe('1')
    expect(inner('h1').getAttribute('data-block-level')).toBe('1')

    expect(outer('h3').getAttribute('data-block-type')).toBe('heading')
    expect(outer('h3').getAttribute('data-block-level')).toBe('3')

    expect(outer('bullet-parent').getAttribute('data-block-type')).toBe('bulletListItem')
    expect(outer('bullet-parent').getAttribute('data-has-children')).toBe('true')
    expect(inner('bullet-parent').getAttribute('data-has-children')).toBe('true')
    expect(outer('bullet-child').hasAttribute('data-has-children')).toBe(false)

    expect(outer('num-1').getAttribute('data-block-type')).toBe('numberedListItem')
    expect(outer('chk-1').getAttribute('data-block-type')).toBe('checkListItem')
    expect(inner('chk-1').querySelector('.bn-checklist-checkbox')).not.toBeNull()

    expect(outer('q-1').getAttribute('data-block-type')).toBe('quote')
    expect(outer('code-1').getAttribute('data-block-type')).toBe('codeBlock')
    expect(outer('code-1').getAttribute('data-block-language')).toBe('typescript')
    expect(outer('div-1').getAttribute('data-block-type')).toBe('divider')
    expect(outer('tbl-1').getAttribute('data-block-type')).toBe('table')

    expect(inner('callout-1').getAttribute('data-block-type')).toBe('callout')
    expect(inner('callout-1').getAttribute('data-block-callout-type')).toBe('warning')
    expect(inner('callout-1').getAttribute('data-block-callout-fold')).toBe('open')
    expect(inner('callout-1').getAttribute('data-has-children')).toBe('true')

    expect(inner('toggle-1').getAttribute('data-block-type')).toBe('toggleListItem')
    expect(inner('toggle-1').getAttribute('data-block-toggle')).toBe('true')
    expect(inner('p-empty').hasAttribute('data-block-toggle')).toBe(false)

    // Live edits must update BlockContainer attributes in-place via NodeView.update
    editor.updateBlock('p-empty', { content: 'Now filled' })
    expect(inner('p-empty').hasAttribute('data-block-empty')).toBe(false)

    editor.updateBlock('p-empty', { type: 'heading', props: { level: 2 } })
    expect(outer('p-empty').getAttribute('data-block-type')).toBe('heading')
    expect(outer('p-empty').getAttribute('data-block-level')).toBe('2')

    editor.updateBlock('h3', { props: { level: 5 } })
    expect(outer('h3').getAttribute('data-block-level')).toBe('5')

    editor.updateBlock('callout-1', { props: { type: 'error', fold: 'closed' } })
    expect(inner('callout-1').getAttribute('data-block-callout-type')).toBe('error')
    expect(inner('callout-1').getAttribute('data-block-callout-fold')).toBe('closed')

    editor.updateBlock('p-colored', { props: { textColor: 'default', backgroundColor: 'blue' } })
    expect(inner('p-colored').hasAttribute('data-block-text-color')).toBe(false)
    expect(inner('p-colored').getAttribute('data-block-bg-color')).toBe('blue')

    // Checkbox click must lazily resolve block.id and toggle checked state
    const checkbox = inner('chk-1').querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(checkbox.checked).toBe(false)
    checkbox.checked = true
    checkbox.dispatchEvent(new Event('change', { bubbles: true }))
    expect((editor.getBlock('chk-1') as { props: { checked: boolean } }).props.checked).toBe(true)
  })

  it('avoids O(N^2) doc.resolve() calls in addNodeView when mounting 200 blocks and still resolves nested blocks accurately', () => {
    const blocks: EditorSchema['PartialBlock'][] = Array.from({ length: 200 }, (_, i) =>
      i % 10 === 0
        ? {
            id: `h-${i}`,
            type: 'heading',
            props: { level: (((i / 10) % 6) + 1) as 1 | 2 | 3 | 4 | 5 | 6 },
            content: `Heading ${i}`
          }
        : i % 5 === 0
          ? {
              id: `b-${i}`,
              type: 'bulletListItem',
              content: `Bullet ${i}`,
              children: [{ id: `bc-${i}`, type: 'paragraph', content: `Child ${i}` }]
            }
          : { id: `p-${i}`, type: 'paragraph', content: `Paragraph ${i}` }
    )

    const host = document.createElement('div')
    document.body.appendChild(host)
    const editor = BlockNoteEditor.create({ schema: editorSchema, initialContent: blocks })
    const docProto = Object.getPrototypeOf(editor.prosemirrorState.doc) as ProseMirrorNode
    const resolveSpy = vi.spyOn(docProto, 'resolve')

    try {
      editor.mount(host)
      mountedEditors.push({ editor, host })

      // Without the lazy addNodeView patch, mounting 220 blocks called doc.resolve() >= 220 times.
      expect(host.querySelectorAll('.bn-block-outer').length).toBe(220)
      expect(resolveSpy.mock.calls.length).toBeLessThan(30)

      // Verify getBlockFromPos returns the exact same block for both top-level and nested blocks.
      const doc = editor.prosemirrorState.doc
      const positions: Array<{ pos: number; id: string }> = []
      doc.descendants((node, pos) => {
        if (node.type.name === 'blockContainer') {
          positions.push({ pos: pos + 1, id: node.attrs.id as string })
        }
        return true
      })
      expect(positions).toHaveLength(220)
      for (const { pos, id } of positions) {
        const resolved = getBlockFromPos(() => pos, doc)
        expect(resolved.id).toBe(id)
      }
    } finally {
      resolveSpy.mockRestore()
    }
  })

  it('uniqueID$ preserves unique IDs on fast path, fills missing IDs, and deduplicates colliding IDs including nested blocks', () => {
    const { editor } = mountEditor([
      { id: 'orig-1', type: 'paragraph', content: 'First' },
      {
        id: 'orig-2',
        type: 'bulletListItem',
        content: 'Second',
        children: [{ id: 'orig-2-child', type: 'paragraph', content: 'Nested' }]
      }
    ])

    // 1. Inserting blocks with distinct valid IDs preserves every ID verbatim.
    editor.insertBlocks(
      [
        { id: 'unique-a', type: 'paragraph', content: 'A' },
        { id: 'unique-b', type: 'paragraph', content: 'B' }
      ],
      'orig-2',
      'after'
    )
    expect(editor.document.map((b) => b.id)).toEqual(['orig-1', 'orig-2', 'unique-a', 'unique-b'])

    // 2. Inserting blocks with missing (null) IDs via raw ProseMirror transaction assigns fresh unique IDs.
    const view = editor.prosemirrorView
    const { schema } = view.state
    const missingIdBlock = schema.nodes.blockContainer.create({ id: null }, [
      schema.nodes.paragraph.create(null, schema.text('No ID')),
      schema.nodes.blockGroup.create(null, [
        schema.nodes.blockContainer.create({ id: null }, [
          schema.nodes.paragraph.create(null, schema.text('Nested No ID'))
        ])
      ])
    ])
    const insertPos = view.state.doc.content.size - 1
    view.dispatch(view.state.tr.insert(insertPos, missingIdBlock))

    const allIdsAfterNull: unknown[] = []
    view.state.doc.descendants((node) => {
      if (node.type.name === 'blockContainer') {
        allIdsAfterNull.push(node.attrs.id)
      }
      return true
    })
    expect(allIdsAfterNull.length).toBeGreaterThanOrEqual(7)
    expect(allIdsAfterNull.every((id) => typeof id === 'string' && id.length > 0)).toBe(true)
    expect(new Set(allIdsAfterNull).size).toBe(allIdsAfterNull.length)

    // 3. Inserting colliding duplicate IDs within a changed range (simulating paste/duplicate/CRDT merge)
    //    regenerates colliding IDs on newly inserted blocks while keeping original blocks intact.
    const dupBlocks = [
      schema.nodes.blockContainer.create({ id: 'dup-id' }, [
        schema.nodes.paragraph.create(null, schema.text('Dup 1')),
        schema.nodes.blockGroup.create(null, [
          schema.nodes.blockContainer.create({ id: 'dup-nested' }, [
            schema.nodes.paragraph.create(null, schema.text('Nested Dup 1'))
          ])
        ])
      ]),
      schema.nodes.blockContainer.create({ id: 'dup-id' }, [
        schema.nodes.paragraph.create(null, schema.text('Dup 2')),
        schema.nodes.blockGroup.create(null, [
          schema.nodes.blockContainer.create({ id: 'dup-nested' }, [
            schema.nodes.paragraph.create(null, schema.text('Nested Dup 2'))
          ])
        ])
      ])
    ]
    view.dispatch(view.state.tr.insert(view.state.doc.content.size - 1, dupBlocks))

    const allIdsAfterDup: string[] = []
    view.state.doc.descendants((node) => {
      if (node.type.name === 'blockContainer') {
        allIdsAfterDup.push(node.attrs.id as string)
      }
      return true
    })
    expect(allIdsAfterDup[0]).toBe('orig-1')
    expect(allIdsAfterDup).toContain('orig-2-child')
    expect(new Set(allIdsAfterDup).size).toBe(allIdsAfterDup.length)
  })

  it('replaces hot editor :has() selectors in base.css, editor-rtl.css, portal-block.css, and @blocknote/core style.css', () => {
    const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
    const rendererAssets = resolve(__dirname, '../../../assets')
    const baseCss = stripComments(readFileSync(resolve(rendererAssets, 'base.css'), 'utf8'))
    const rtlCss = stripComments(readFileSync(resolve(rendererAssets, 'editor-rtl.css'), 'utf8'))
    const portalCss = stripComments(
      readFileSync(resolve(__dirname, 'portal/portal-block.css'), 'utf8')
    )
    const bnCoreCss = stripComments(
      readFileSync(
        resolve(__dirname, '../../../../../../../../node_modules/@blocknote/core/dist/style.css'),
        'utf8'
      )
    )

    const bnShadcnCss = stripComments(
      readFileSync(
        resolve(__dirname, '../../../../../../../../node_modules/@blocknote/shadcn/dist/style.css'),
        'utf8'
      )
    )

    expect(baseCss).not.toMatch(/\.bn-block-outer[^{}]*:has\(/)
    expect(baseCss).not.toMatch(/\.bn-block\b[^{}]*:has\(/)
    expect(baseCss).not.toMatch(/\.bn-inline-content[^{}]*:has\(/)
    expect(baseCss).not.toMatch(/codeBlock'\] > div:has\(/)
    expect(rtlCss).not.toMatch(/:has\(/)
    expect(portalCss).not.toMatch(/:has\(/)
    for (const css of [bnCoreCss, bnShadcnCss]) {
      expect(css).not.toMatch(
        /\.bn-block:has\(>\.bn-block-content\[data-(?:text|background)-color=/
      )
      expect(css).not.toMatch(/checkListItem\]>div:has\(>input\)/)
      expect(css).not.toMatch(/\.bn-block-content:has\(\.ProseMirror-trailingBreak:only-child\)/)
      expect(css).not.toMatch(/\.bn-block:not\(:has\(\.bn-toggle-wrapper\)\)/)
    }

    // Direct-child combinators prevent a non-toggle ancestor from drawing an indent
    // guide line on a nested toggleListItem's children.
    expect(bnShadcnCss).toContain(
      '.bn-block-group .bn-block:not([data-block-toggle=true])>.bn-block-group>.bn-block-outer:not([data-prev-depth-changed]):before'
    )

    // Portal content-visibility reset (0,5,0) must outrank main-editor auto rules (0,4,0 via :where()).
    expect(baseCss).toMatch(
      /\.bn-block-outer:where\(\[data-block-type='table'\]:not\(\[data-has-children\]\)\)\s*\{[^}]*content-visibility:\s*auto/
    )
    expect(baseCss).toMatch(
      /\.bn-block-outer:where\(\s*\[data-block-type='codeBlock'\]:not\(\[data-block-language='memry-view'\]\):not\(\s*\[data-block-language='memry-portal'\]\s*\):not\(\[data-has-children\]\)\s*\)\s*\{[^}]*content-visibility:\s*auto/
    )
    expect(baseCss).toMatch(
      /:root \.portal-window \.bn-editor > \.bn-block-group > \.bn-block-outer\s*\{[^}]*content-visibility:\s*visible/
    )

    // Verify DOM selector matching for a top-level table and codeBlock inside a .portal-window.
    const portal = document.createElement('div')
    portal.className = 'portal-window'
    portal.innerHTML = `
      <div class="bn-editor">
        <div class="bn-block-group">
          <div class="bn-block-outer" data-block-type="table"></div>
          <div class="bn-block-outer" data-block-type="codeBlock" data-block-language="typescript"></div>
        </div>
      </div>
    `
    const portalTable = portal.querySelector('[data-block-type="table"]')!
    const portalCode = portal.querySelector('[data-block-type="codeBlock"]')!
    const portalResetSelector = '.portal-window .bn-editor > .bn-block-group > .bn-block-outer'
    expect(portalTable.matches(portalResetSelector)).toBe(true)
    expect(portalCode.matches(portalResetSelector)).toBe(true)
  })
})
