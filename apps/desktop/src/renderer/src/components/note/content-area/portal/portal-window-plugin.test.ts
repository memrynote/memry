/**
 * The portal window on a real BlockNote editor bound to a real Y.Doc: what is
 * shown (the v1 visibility rule), what the window reports, and what a local
 * edit may not delete or move out.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { TextSelection } from '@tiptap/pm/state'
import { ySyncPluginKey } from 'y-prosemirror'
import type { PortalOpen } from '@memry/shared/portal-block'

// pdf.js touches `DOMMatrix` at import time and jsdom has none.
vi.mock('react-pdf', () => ({
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } }
}))
vi.mock('@/lib/url-metadata', () => ({
  fetchLinkPreview: vi.fn().mockResolvedValue({ domain: '', title: '', favicon: '' })
}))

import { para, unmountTestEditors } from './portal-test-editor'
import { mountPortalWindow } from './portal-window-test-editor'
import {
  PORTAL_ANCESTOR_CLASS,
  PORTAL_BRANCH_CLASS,
  PORTAL_DEFAULT_HIDE_CLASS,
  PORTAL_HIDDEN_CLASS,
  PORTAL_VISIBLE_CLASS,
  computePortalWindow,
  getPortalWindowState,
  portalWindowKey,
  setPortalWindowSpec,
  type PortalWindowSpec
} from './portal-window-plugin'

afterEach(unmountTestEditors)

const blocksTarget = (
  blocks: string[],
  open: Record<string, PortalOpen> = {}
): PortalWindowSpec => ({ kind: 'blocks', note: 'src', blocks, open })

/**
 * Text of every block or ancestor content hidden by the window's CSS rules,
 * in document order. Mirrors `portal-window.css` for both polarities.
 */
function hiddenTexts(el: HTMLElement): string[] {
  const selector = el.classList.contains(PORTAL_DEFAULT_HIDE_CLASS)
    ? [
        `.${PORTAL_HIDDEN_CLASS}`,
        `:scope > .bn-block-group > .bn-block-outer:not(.${PORTAL_VISIBLE_CLASS}):not(.${PORTAL_ANCESTOR_CLASS})`,
        `:scope > .bn-block-group > .bn-block-column-list > .bn-block-column > .bn-block-outer:not(.${PORTAL_VISIBLE_CLASS}):not(.${PORTAL_ANCESTOR_CLASS})`,
        `:is(.${PORTAL_VISIBLE_CLASS}, .${PORTAL_BRANCH_CLASS}) > .bn-block > .bn-block-group > .bn-block-outer:not(.${PORTAL_VISIBLE_CLASS}):not(.${PORTAL_ANCESTOR_CLASS})`,
        `:is(.${PORTAL_VISIBLE_CLASS}, .${PORTAL_BRANCH_CLASS}) > .bn-block > .bn-block-group > .bn-block-column-list > .bn-block-column > .bn-block-outer:not(.${PORTAL_VISIBLE_CLASS}):not(.${PORTAL_ANCESTOR_CLASS})`
      ].join(', ')
    : `.${PORTAL_HIDDEN_CLASS}`
  return [...el.querySelectorAll(selector)].map((node) => node.textContent?.trim() ?? '')
}

const mount = (blocks: Parameters<typeof mountPortalWindow>[0], spec: PortalWindowSpec) => {
  const mounted = mountPortalWindow(blocks, spec)
  return { ...mounted, el: mounted.view.dom }
}

describe('portal window plugin', () => {
  it('shows a collapsed root alone and hides its children and the rest of the note', () => {
    const { el, view, resolved } = mount(
      [
        para('before'),
        para('Chloroplast ^chl7', [para('converts light'), para('stroma')]),
        para('after')
      ],
      blocksTarget(['chl7'])
    )

    expect(hiddenTexts(el)).toEqual(['before', 'converts light', 'stroma', 'after'])
    expect(getPortalWindowState(view)?.visible.map((b) => b.text)).toEqual(['Chloroplast'])
    expect(resolved.at(-1)).toEqual({ rootFound: true, rootText: 'Chloroplast' })
  })

  it('shows children by the open entry: hide-mode drops the listed, show-mode keeps only the listed', () => {
    const doc = [
      para('Root ^root1', [
        para('one ^one11'),
        para('two ^two22', [para('under two')]),
        para('three ^thr33')
      ])
    ]
    const hide = mount(doc, blocksTarget(['root1'], { root1: { mode: 'hide', ids: ['two22'] } }))
    expect(getPortalWindowState(hide.view)?.visible.map((b) => b.text)).toEqual([
      'Root',
      'one',
      'three'
    ])
    expect(hiddenTexts(hide.el)).toEqual(['two ^two22under two'])

    const show = mount(doc, blocksTarget(['root1'], { root1: { mode: 'show', ids: ['two22'] } }))
    expect(getPortalWindowState(show.view)?.visible.map((b) => b.text)).toEqual(['Root', 'two'])
  })

  it('reports hidden siblings and hidden children, and the path to the first root', () => {
    const { view } = mount(
      [
        para('Grandparent ^gra11', [
          para('Parent ^par22', [
            para('Root ^root1', [para('kid a ^kida1'), para('kid b ^kidb2')]),
            para('Sibling ^sib33')
          ])
        ])
      ],
      blocksTarget(['root1'], { root1: { mode: 'show', ids: ['kida1'] } })
    )
    const state = getPortalWindowState(view)!

    expect(state.visible.map((b) => b.text)).toEqual(['Root', 'kid a'])
    expect(state.hiddenSiblings.map((b) => b.text)).toEqual(['Sibling'])
    const rootId = state.visible[0].blockId
    expect(state.hiddenChildren[rootId].map((b) => b.text)).toEqual(['kid b'])
    expect(state.ancestors.map((b) => b.text)).toEqual(['Grandparent', 'Parent'])
    expect(state.visible[0]).toMatchObject({ anchor: 'root1', depth: 2 })
  })

  it('keeps the ancestors of a nested root as passages, without their own text', () => {
    const { el } = mount(
      [para('Parent', [para('Target ^tgt11', [para('child')])]), para('Elsewhere')],
      blocksTarget(['tgt11'])
    )

    expect(el.querySelector(`.${PORTAL_ANCESTOR_CLASS}`)).not.toBeNull()
    expect(hiddenTexts(el)).toEqual(['Parent', 'child', 'Elsewhere'])
    expect(el.querySelector(`.${PORTAL_ANCESTOR_CLASS} .bn-block-group`)?.textContent).toContain(
      'Target'
    )
  })

  it('shows several roots in document order', () => {
    const { view } = mount(
      [para('a ^aaa11'), para('skipped'), para('b ^bbb22')],
      blocksTarget(['bbb22', 'aaa11'])
    )

    expect(getPortalWindowState(view)?.visible.map((b) => b.text)).toEqual(['a', 'b'])
  })

  it('shows a whole note and reports no root', () => {
    const { el, resolved } = mount([para('one'), para('two ^two22')], {
      kind: 'note',
      note: 'src',
      hide: []
    })

    expect(hiddenTexts(el)).toEqual([])
    expect(resolved.at(-1)).toEqual({ rootFound: null, rootText: 'one' })
  })

  it('hides a denied block with its subtree and lists the outermost as hidden', () => {
    const { el, view } = mount(
      [
        para('one ^one111', [para('child')]),
        para('two ^two222', [para('kid ^kid111')]),
        para('end')
      ],
      { kind: 'note', note: 'src', hide: ['two222', 'kid111', 'nope11'] }
    )
    const state = getPortalWindowState(view)!

    expect(hiddenTexts(el)).toHaveLength(1)
    expect(hiddenTexts(el)[0]).toContain('kid')
    expect(state.visible.map((b) => b.text)).toEqual(['one', 'child', 'end'])
    expect(state.hiddenSiblings.map((b) => b.text)).toEqual(['two'])
    expect(state.hiddenChildren).toEqual({})
  })

  it('gives a hidden nested block of a note portal its source ancestors, outermost first', () => {
    const { view } = mount(
      [para('Unit ^unit11', [para('DNA', [para('helix ^hel111')])]), para('end')],
      { kind: 'note', note: 'src', hide: ['hel111'] }
    )
    const [hidden] = getPortalWindowState(view)!.hiddenSiblings

    expect(hidden.text).toBe('helix')
    expect(hidden.ancestorTexts).toEqual(['Unit', 'DNA'])
  })

  it('reports a missing anchor and shows nothing', () => {
    const { el, resolved } = mount([para('a'), para('b')], blocksTarget(['gone1']))

    expect(resolved.at(-1)).toEqual({ rootFound: false, rootText: null })
    expect(hiddenTexts(el)).toEqual(['a', 'b'])
  })

  it('follows a new target', () => {
    const { el, view } = mount([para('one ^one11'), para('two ^two22')], blocksTarget(['one11']))
    expect(hiddenTexts(el)).toEqual(['two ^two22'])

    setPortalWindowSpec(view, blocksTarget(['one11', 'two22']))

    expect(hiddenTexts(el)).toEqual([])
  })

  it('refuses a local edit that deletes a hidden block whole, and allows visible edits', () => {
    const { editor, view } = mount(
      [para('keep ^kee11'), para('secret'), para('also keep ^kee22')],
      blocksTarget(['kee11', 'kee22'])
    )
    const span = portalWindowKey.getState(view.state)!.protectedSpans[0]

    view.dispatch(view.state.tr.delete(span.from, span.to))
    expect(editor.document).toHaveLength(3)

    editor.updateBlock(editor.document[0], { content: 'edited ^kee11' })
    expect(JSON.stringify(editor.document[0].content)).toContain('edited')
  })

  it('refuses a join with hidden content and a lift out of the window', () => {
    const { editor, view } = mount(
      [para('hidden before'), para('Root ^root1', [para('kid ^kid11')])],
      blocksTarget(['root1'], { root1: { mode: 'hide', ids: [] } })
    )
    const before = editor.document.map((b) => b.id)

    // Join "Root" into the hidden block above it.
    let rootStart = -1
    view.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.textContent.startsWith('Root')) rootStart = pos
    })
    view.dispatch(view.state.tr.delete(rootStart - 2, rootStart + 1))
    expect(editor.document.map((b) => b.id)).toEqual(before)

    // Lift the child out of the root: it would land among the hidden siblings.
    editor.setTextCursorPosition(editor.document[1].children[0], 'start')
    editor.unnestBlock()
    expect(editor.document[1].children).toHaveLength(1)
  })

  it('narrows Select All to the blocks the window shows', () => {
    const { view } = mount(
      [para('outside'), para('Root ^root1', [para('inside')])],
      blocksTarget(['root1'], { root1: { mode: 'hide', ids: [] } })
    )

    view.dom.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })
    )

    const { from, to } = view.state.selection
    expect(view.state.selection).toBeInstanceOf(TextSelection)
    expect(view.state.doc.textBetween(from, to, '|')).toBe('Root ^root1|inside')
  })

  it('uses inverted-polarity decorations when hidden blocks outnumber visible blocks, and hide-mode otherwise', () => {
    const { el, view } = mount(
      [
        para('h1'),
        para('h2'),
        para('Root ^root1', [
          { type: 'bulletListItem', content: 'shown bullet ^bul11' },
          { type: 'checkListItem', content: 'hidden task' }
        ]),
        para('h3'),
        para('h4')
      ],
      blocksTarget(['root1'], { root1: { mode: 'show', ids: ['bul11'] } })
    )

    const state = getPortalWindowState(view)!
    expect(state.defaultHide).toBe(true)
    expect(el.classList.contains(PORTAL_DEFAULT_HIDE_CLASS)).toBe(true)
    // Only the 2 visible blocks are decorated (no per-hidden-block decorations).
    expect(state.decorations.find()).toHaveLength(2)
    expect(hiddenTexts(el)).toEqual(['h1', 'h2', 'hidden task', 'h3', 'h4'])

    // Whole-note portal with 0 hidden blocks stays on hide-mode with 0 decorations.
    const whole = mount([para('a'), para('b'), para('c')], { kind: 'note', note: 'src', hide: [] })
    expect(getPortalWindowState(whole.view)?.defaultHide).toBe(false)
    expect(whole.el.classList.contains(PORTAL_DEFAULT_HIDE_CLASS)).toBe(false)
    expect(getPortalWindowState(whole.view)?.decorations.find()).toHaveLength(0)
  })

  it('isolates inverted-polarity CSS from a nested portal in hide-mode', () => {
    const outer = mount(
      [para('outer hidden 1'), para('Outer Root ^out11'), para('outer hidden 2')],
      blocksTarget(['out11'])
    )
    expect(outer.el.classList.contains(PORTAL_DEFAULT_HIDE_CLASS)).toBe(true)

    // Simulate a nested whole-note portal (hide-mode, no .portal-window-visible)
    // mounted inside the outer portal's visible block content.
    const nestedHost = outer.el.querySelector(`.${PORTAL_VISIBLE_CLASS} .bn-block-content`)!
    const nestedPortal = document.createElement('div')
    nestedPortal.className = 'portal-window'
    nestedPortal.innerHTML =
      '<div class="bn-editor ProseMirror"><div class="bn-block-group">' +
      '<div class="bn-block-outer"><div class="bn-block"><div class="bn-block-content">Nested visible</div></div></div>' +
      '</div></div>'
    nestedHost.appendChild(nestedPortal)

    expect(hiddenTexts(outer.el)).toEqual(['outer hidden 1', 'outer hidden 2'])
  })

  it('keeps exact state, span, Select-All, and guard parity across fast-path typing and deletion', () => {
    const spec = blocksTarget(['root1'], {
      root1: { mode: 'show', ids: ['kid11'] }
    })
    const { editor, view } = mount(
      [
        para('before hidden'),
        para('Ancestor', [
          para('Root ^root1', [para('kid ^kid11'), para('hidden kid')]),
          para('hidden sibling')
        ]),
        para('after hidden')
      ],
      spec
    )

    // Type inside Root and then inside kid, plus backspace and an inline mark,
    // exercising the single-block fast path and deferred span shifts.
    const insertAtBlock = (prefix: string, text: string): void => {
      let targetPos = -1
      view.state.doc.descendants((node, pos) => {
        if (node.isTextblock && node.textContent.startsWith(prefix)) {
          targetPos = pos + 1 + prefix.length
        }
      })
      view.dispatch(view.state.tr.insertText(text, targetPos))
    }

    insertAtBlock('Root', ' updated')
    insertAtBlock('kid', ' typed!')
    // Backspace 1 char ('!') inside kid
    let bangPos = -1
    view.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.textContent.includes('typed!')) {
        bangPos = pos + 1 + node.textContent.indexOf('!')
      }
    })
    view.dispatch(view.state.tr.delete(bangPos, bangPos + 1))

    // Apply bold mark inside kid (AddMarkStep, delta === 0).
    const boldMark = view.state.schema.marks.bold
    if (boldMark) {
      view.dispatch(view.state.tr.addMark(bangPos - 5, bangPos, boldMark.create()))
    }

    const live = getPortalWindowState(view)!
    const fresh = computePortalWindow(view.state.doc, spec, live.created)

    expect(live.defaultHide).toBe(fresh.defaultHide)
    expect(live.rootFound).toBe(fresh.rootFound)
    expect(live.rootText).toBe(fresh.rootText)
    expect(live.visible).toEqual(fresh.visible)
    expect(live.hiddenSiblings).toEqual(fresh.hiddenSiblings)
    expect(live.hiddenChildren).toEqual(fresh.hiddenChildren)
    expect(live.ancestors).toEqual(fresh.ancestors)
    expect(live.protectedSpans).toEqual(fresh.protectedSpans)
    expect(live.hiddenSpans).toEqual(fresh.hiddenSpans)

    // Protected-block deletion guard still blocks deleting shifted hidden blocks.
    const lastProtected = live.protectedSpans.at(-1)!
    const countBefore = editor.document.length
    view.dispatch(view.state.tr.delete(lastProtected.from, lastProtected.to))
    expect(editor.document).toHaveLength(countBefore)

    // Drop guard still blocks inserting strictly inside a shifted hidden span.
    const lastHidden = live.hiddenSpans.at(-1)!
    const textBefore = view.state.doc.textContent
    view.dispatch(view.state.tr.insertText('drop', lastHidden.from + 2))
    expect(view.state.doc.textContent).toBe(textBefore)

    // Select All still selects strictly the visible blocks after span shifts.
    view.dom.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true })
    )
    const { from, to } = view.state.selection
    expect(view.state.doc.textBetween(from, to, '|')).toBe('Root updated ^root1|kid typed ^kid11')
  })

  it('exits the fast path and re-resolves when a visible block loses its anchor', () => {
    const spec = blocksTarget(['root1'])
    const { view } = mount([para('before'), para('Root ^root1'), para('after')], spec)

    let anchorStart = -1
    let anchorEnd = -1
    view.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.textContent.includes('^root1')) {
        anchorStart = pos + 1 + node.textContent.indexOf(' ^root1')
        anchorEnd = pos + 1 + node.textContent.length
      }
    })
    // Delete the anchor as a remote sync edit (a local edit would be repaired by
    // anchor-visibility-plugin) and verify the window exits the fast path.
    view.dispatch(
      view.state.tr.delete(anchorStart, anchorEnd).setMeta(ySyncPluginKey, { isChangeOrigin: true })
    )

    const state = getPortalWindowState(view)!
    expect(state.rootFound).toBe(false)
    expect(state.visible).toEqual([])
  })

  it('hides non-visible blocks inside multi-column layouts in defaultHide mode', () => {
    const { el, view } = mount(
      [
        para('before hidden'),
        {
          type: 'columnList',
          children: [
            { type: 'column', children: [para('col left hidden'), para('col left shown ^col11')] },
            { type: 'column', children: [para('col right hidden')] }
          ]
        } as never,
        para('after hidden')
      ],
      blocksTarget(['col11'])
    )

    const state = getPortalWindowState(view)!
    expect(state.defaultHide).toBe(true)
    expect(state.visible.map((b) => b.text)).toEqual(['col left shown'])
    expect(hiddenTexts(el)).toEqual([
      'before hidden',
      'col left hidden',
      'col right hidden',
      'after hidden'
    ])
  })

  it('updates ancestorTexts on hiddenChildren of visible descendants in 3-level blocks portals', () => {
    const spec = blocksTarget(['root11'], {
      root11: { mode: 'show', ids: ['mid111'] },
      mid111: { mode: 'show', ids: ['kid111'] }
    })
    const { view } = mount(
      [
        para('top hidden'),
        para('Root ^root11', [
          para('Mid ^mid111', [para('Kid1 ^kid111'), para('Hidden Grandkid')]),
          para('Hidden Mid Sibling')
        ]),
        para('tail hidden')
      ],
      spec
    )

    // Edit Root's text on the fast path; every descendant and hidden grandchild
    // under Mid must update its `ancestorTexts[0]` to match a fresh recompute.
    let rootInsertPos = -1
    view.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.textContent.startsWith('Root')) {
        rootInsertPos = pos + 1 + 'Root'.length
      }
    })
    view.dispatch(view.state.tr.insertText(' Renamed', rootInsertPos))

    const live = getPortalWindowState(view)!
    const fresh = computePortalWindow(view.state.doc, spec, live.created)
    const midId = live.visible.find((b) => b.anchor === 'mid111')!.blockId

    expect(live.hiddenChildren[midId]?.[0]?.ancestorTexts).toEqual(['Root Renamed', 'Mid'])
    expect(live.visible).toEqual(fresh.visible)
    expect(live.hiddenChildren).toEqual(fresh.hiddenChildren)
    expect(live.hiddenSiblings).toEqual(fresh.hiddenSiblings)
    expect(live.protectedSpans).toEqual(fresh.protectedSpans)
    expect(live.hiddenSpans).toEqual(fresh.hiddenSpans)
  })
})
