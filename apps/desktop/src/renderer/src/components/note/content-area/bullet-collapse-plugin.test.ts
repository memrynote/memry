import { afterEach, describe, expect, it } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import {
  BULLET_COLLAPSE_PLUGIN_KEY,
  BULLET_TOGGLE_CLASS,
  COLLAPSED_CHILDREN_CLASS,
  createBulletCollapsePlugin,
  findCollapsibleBlocks,
  findCollapsedHeadingSection,
  findCollapsedHeadingSections,
  toggleBulletCollapse
} from './bullet-collapse-plugin'

// Against a real mounted editor, for the same reason
// `list-type-conversion.integration.test.ts` is: the whole feature is a widget
// decoration plus a DOM event handler, and neither exists without a view. The
// default schema is enough — `bulletListItem` and `blockGroup` are BlockNote's
// own nodes, not Memry's.

const mounted: Array<{ editor: BlockNoteEditor; el: HTMLElement }> = []

afterEach(() => {
  for (const { editor, el } of mounted.splice(0)) {
    editor.unmount()
    el.remove()
  }
})

const LABELS = {
  expand: 'Expand nested items',
  collapse: 'Collapse nested items',
  expandSection: 'Expand section',
  collapseSection: 'Collapse section'
}

type Content = NonNullable<Parameters<typeof BlockNoteEditor.create>[0]>['initialContent']

function mountEditor(
  initialContent: Content = [
    {
      type: 'bulletListItem',
      content: 'Parent',
      children: [
        { type: 'bulletListItem', content: 'Child one' },
        { type: 'bulletListItem', content: 'Child two' }
      ]
    },
    { type: 'bulletListItem', content: 'Leaf' },
    { type: 'paragraph', content: 'Prose', children: [{ type: 'paragraph', content: 'Nested' }] }
  ]
): BlockNoteEditor {
  const editor = BlockNoteEditor.create({ initialContent })
  const el = document.createElement('div')
  document.body.appendChild(el)
  editor.mount(el)
  // oxlint-disable-next-line typescript/no-explicit-any
  ;(editor as any)._tiptapEditor.registerPlugin(createBulletCollapsePlugin(LABELS))
  mounted.push({ editor, el })
  return editor
}

function toggles(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>(`.${BULLET_TOGGLE_CLASS}`)]
}

function view(editor: BlockNoteEditor) {
  // oxlint-disable-next-line typescript/no-explicit-any
  return (editor as any)._tiptapEditor.view
}

function collapsedIds(editor: BlockNoteEditor): string[] {
  return [...(BULLET_COLLAPSE_PLUGIN_KEY.getState(view(editor).state)?.collapsed ?? [])]
}

function click(button: HTMLElement): void {
  button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
}

describe('findCollapsibleBlocks', () => {
  it('finds bullets with children and nothing else', () => {
    const editor = mountEditor()
    const found = findCollapsibleBlocks(view(editor).state.doc)

    // The nested paragraph has children too — only bullets fold.
    expect(found).toHaveLength(1)
    expect(found[0].id).toBe(editor.document[0].id)
  })
})

describe('bullet collapse plugin', () => {
  it('renders one chevron, on the bullet that has children', () => {
    const editor = mountEditor()
    const buttons = toggles(mounted[0].el)

    expect(buttons).toHaveLength(1)
    expect(buttons[0].getAttribute('data-block-id')).toBe(editor.document[0].id)
    expect(buttons[0].getAttribute('data-collapsed')).toBe('false')
    expect(buttons[0].getAttribute('aria-label')).toBe(LABELS.collapse)
  })

  it('hides the nested group on mousedown and shows it again on the next one', () => {
    const editor = mountEditor()
    const parentId = editor.document[0].id

    click(toggles(mounted[0].el)[0])
    expect(collapsedIds(editor)).toEqual([parentId])
    expect(mounted[0].el.querySelectorAll(`.${COLLAPSED_CHILDREN_CLASS}`)).toHaveLength(1)
    expect(toggles(mounted[0].el)[0].getAttribute('data-collapsed')).toBe('true')
    expect(toggles(mounted[0].el)[0].getAttribute('aria-label')).toBe(LABELS.expand)

    click(toggles(mounted[0].el)[0])
    expect(collapsedIds(editor)).toEqual([])
    expect(mounted[0].el.querySelectorAll(`.${COLLAPSED_CHILDREN_CLASS}`)).toHaveLength(0)
  })

  it('never writes the fold to the document', () => {
    const editor = mountEditor()
    const before = JSON.stringify(editor.document)

    click(toggles(mounted[0].el)[0])

    expect(JSON.stringify(editor.document)).toBe(before)
  })

  it('forgets a fold once the bullet has no children left', () => {
    const editor = mountEditor()
    const parentId = editor.document[0].id
    click(toggles(mounted[0].el)[0])
    expect(collapsedIds(editor)).toEqual([parentId])

    for (const child of editor.document[0].children) editor.removeBlocks([child])

    expect(collapsedIds(editor)).toEqual([])
    expect(toggles(mounted[0].el)).toHaveLength(0)
  })
})

// The issue's own example (#3198): H1, text, H2, text, H1.
function mountSections(): BlockNoteEditor {
  return mountEditor([
    { type: 'heading', props: { level: 1 }, content: 'One' },
    { type: 'paragraph', content: 'Text one' },
    { type: 'heading', props: { level: 2 }, content: 'Two' },
    { type: 'paragraph', content: 'Text two' },
    { type: 'heading', props: { level: 1 }, content: 'Three' }
  ])
}

function visibleText(el: HTMLElement): string[] {
  return [...el.querySelectorAll<HTMLElement>('.bn-block-outer')]
    .filter((outer) => !outer.closest(`.${COLLAPSED_CHILDREN_CLASS}`))
    .map((outer) => outer.querySelector('.bn-inline-content')?.textContent ?? '')
}

describe('heading section fold', () => {
  it('folds everything up to the next heading of the same level', () => {
    const editor = mountSections()
    const el = mounted[0].el
    const [h1, , h2] = editor.document

    // H1 and H2 have sections; the trailing H1 has none.
    expect(toggles(el).map((b) => b.getAttribute('data-block-id'))).toEqual([h1.id, h2.id])
    expect(toggles(el)[0].getAttribute('aria-label')).toBe(LABELS.collapseSection)

    click(toggles(el)[0])
    expect(visibleText(el)).toEqual(['One', 'Three'])
    expect(toggles(el)[0].getAttribute('aria-label')).toBe(LABELS.expandSection)

    click(toggles(el)[0])
    expect(visibleText(el)).toEqual(['One', 'Text one', 'Two', 'Text two', 'Three'])
  })

  it('folds a lower heading without touching the higher one after it', () => {
    const editor = mountSections()
    const el = mounted[0].el

    click(
      el.querySelector<HTMLElement>(
        `[data-block-id="${editor.document[2].id}"].${BULLET_TOGGLE_CLASS}`
      )!
    )

    expect(visibleText(el)).toEqual(['One', 'Text one', 'Two', 'Three'])
  })

  it('never writes the fold to the document', () => {
    const editor = mountSections()
    const before = JSON.stringify(editor.document)

    click(toggles(mounted[0].el)[0])

    expect(JSON.stringify(editor.document)).toBe(before)
  })

  it('moves the caret out of a section it hides', () => {
    const editor = mountSections()
    const [h1, text] = editor.document
    editor.setTextCursorPosition(text.id, 'end')

    click(toggles(mounted[0].el)[0])

    expect(editor.getTextCursorPosition().block.id).toBe(h1.id)
  })

  it('skips toggleable headings, which fold through their own prop', () => {
    mountEditor([
      { type: 'heading', props: { level: 1, isToggleable: true }, content: 'Toggle' },
      { type: 'paragraph', content: 'After' }
    ])

    expect(toggles(mounted[0].el)).toHaveLength(0)
  })

  it('computes collapsed heading sections in document order across nested h1..h6, consecutive same-level, toggleable, and EOF headings', () => {
    const editor = mountEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'H1' },
      { id: 'p1', type: 'paragraph', content: 'P1' },
      { id: 'h2-empty', type: 'heading', props: { level: 2 }, content: 'H2 empty' },
      { id: 'h2-body', type: 'heading', props: { level: 2 }, content: 'H2 body' },
      { id: 'h3', type: 'heading', props: { level: 3 }, content: 'H3' },
      { id: 'p3', type: 'paragraph', content: 'P3' },
      {
        id: 'h2-toggle',
        type: 'heading',
        props: { level: 2, isToggleable: true },
        content: 'H2 toggle'
      },
      { id: 'p4', type: 'paragraph', content: 'P4' },
      {
        id: 'h1-nested-only',
        type: 'heading',
        props: { level: 1 },
        content: 'H1 nested only',
        children: [{ id: 'nested-p', type: 'paragraph', content: 'Inside H1' }]
      },
      { id: 'h1-eof-empty', type: 'heading', props: { level: 1 }, content: 'H1 EOF empty' }
    ])
    const pmView = view(editor)

    for (const id of ['h1', 'h2-empty', 'h2-body', 'h3', 'h1-nested-only', 'h1-eof-empty']) {
      toggleBulletCollapse(pmView, id)
    }

    const sections = findCollapsedHeadingSections(pmView.state)
    expect(sections.map((s) => s.id)).toEqual(['h1', 'h2-body', 'h3', 'h1-nested-only'])

    // Verify exact parity with the reference full-scan findCollapsibleBlocks.
    const collapsed = BULLET_COLLAPSE_PLUGIN_KEY.getState(pmView.state)!.collapsed
    const expected = findCollapsibleBlocks(pmView.state.doc)
      .filter((b) => b.kind === 'heading' && b.level !== undefined && collapsed.has(b.id))
      .map((b) => ({
        id: b.id,
        from: b.from,
        togglePos: b.togglePos,
        headingTo: b.blockTo,
        to: b.sectionTo,
        level: b.level!
      }))
    expect(sections).toEqual(expected)

    // h2-body and h3 both stop right before the toggleable H2 heading.
    expect(sections[1].to).toBe(sections[2].to)
    // h1 stops at h1-nested-only; h1-nested-only has own nested children only so to === headingTo.
    expect(sections[0].to).toBe(sections[3].from)
    expect(sections[3].to).toBe(sections[3].headingTo)

    for (const section of sections) {
      expect(findCollapsedHeadingSection(pmView.state, section.id)).toEqual(section)
    }
    expect(findCollapsedHeadingSection(pmView.state, 'h2-empty')).toBeNull()
    expect(findCollapsedHeadingSection(pmView.state, 'h1-eof-empty')).toBeNull()
    expect(findCollapsedHeadingSection(pmView.state, 'does-not-exist')).toBeNull()
  })

  it('toggles nested bullets, nested collapsed headings, and missing IDs while keeping decorations exact', () => {
    const editor = mountEditor([
      { id: 'h1', type: 'heading', props: { level: 1 }, content: 'Outer' },
      { id: 'p1', type: 'paragraph', content: 'Intro' },
      { id: 'h2', type: 'heading', props: { level: 2 }, content: 'Inner' },
      { id: 'p2', type: 'paragraph', content: 'Inner body' },
      {
        id: 'b-outer',
        type: 'bulletListItem',
        content: 'Outer bullet',
        children: [
          {
            id: 'b-inner',
            type: 'bulletListItem',
            content: 'Inner bullet',
            children: [{ id: 'b-leaf', type: 'bulletListItem', content: 'Leaf bullet' }]
          }
        ]
      }
    ])
    const pmView = view(editor)
    const el = mounted[0].el

    // Collapse inner H2, then outer H1, then expand outer H1 — inner H2 must stay hidden.
    toggleBulletCollapse(pmView, 'h2')
    toggleBulletCollapse(pmView, 'h1')
    expect(visibleText(el)).toEqual(['Outer'])

    toggleBulletCollapse(pmView, 'h1')
    expect(visibleText(el)).toEqual(['Outer', 'Intro', 'Inner'])

    // Put caret inside nested bullet leaf and collapse its parent bullet — caret escapes to parent.
    editor.setTextCursorPosition('b-leaf', 'end')
    toggleBulletCollapse(pmView, 'b-inner')
    expect(editor.getTextCursorPosition().block.id).toBe('b-inner')
    expect(collapsedIds(editor).toSorted()).toEqual(['b-inner', 'h2'])

    // Toggling an unknown ID does not corrupt existing decorations.
    const beforeDecos = BULLET_COLLAPSE_PLUGIN_KEY.getState(pmView.state)!.decorations.find().length
    expect(toggleBulletCollapse(pmView, 'missing-block-id')).toBe(true)
    expect(BULLET_COLLAPSE_PLUGIN_KEY.getState(pmView.state)!.decorations.find().length).toBe(
      beforeDecos
    )
  })
})
