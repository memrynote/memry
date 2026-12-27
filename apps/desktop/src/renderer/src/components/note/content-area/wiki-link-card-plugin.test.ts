import { Schema } from '@tiptap/pm/model'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import { describe, expect, it } from 'vitest'
import {
  CARD_BLOCK_ATTRIBUTE,
  createWikiLinkCardPlugin,
  SOLE_LINK_ATTRIBUTE
} from './wiki-link-card-plugin'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', toDOM: () => ['p', 0] },
    heading: { group: 'block', content: 'inline*', toDOM: () => ['h1', 0] },
    wikiLink: {
      group: 'inline',
      inline: true,
      atom: true,
      attrs: { target: { default: '' }, size: { default: 'none' }, preview: { default: false } },
      toDOM: () => ['span']
    },
    text: { group: 'inline' }
  }
})

function decorated(...blocks: ProseMirrorNode[]) {
  const plugin = createWikiLinkCardPlugin()
  const state = EditorState.create({ doc: schema.node('doc', null, blocks), plugins: [plugin] })
  const set = plugin.getState(state)!
  return set.find().map((decoration) => ({
    from: decoration.from,
    attrs: (decoration as unknown as { type: { attrs: Record<string, string> } }).type.attrs
  }))
}

const link = (attrs: Record<string, unknown>) =>
  schema.node('wikiLink', { target: 'Dune', ...attrs })
const paragraph = (...children: ProseMirrorNode[]) => schema.node('paragraph', null, children)

describe('createWikiLinkCardPlugin', () => {
  it('marks a link alone in its paragraph that asks for a row or a card', () => {
    expect(decorated(paragraph(link({ size: 'small' })))).toEqual([
      { from: 0, attrs: { [CARD_BLOCK_ATTRIBUTE]: 'small' } },
      { from: 1, attrs: { [SOLE_LINK_ATTRIBUTE]: 'small' } }
    ])
    const medium = decorated(paragraph(link({ size: 'medium' })))
    expect(medium).toEqual([
      { from: 0, attrs: { [CARD_BLOCK_ATTRIBUTE]: 'medium' } },
      { from: 1, attrs: { [SOLE_LINK_ATTRIBUTE]: 'medium' } }
    ])
  })

  it('marks a chip that shows a preview', () => {
    expect(decorated(paragraph(link({ preview: true })))[0].attrs[SOLE_LINK_ATTRIBUTE]).toBe('none')
  })

  it('leaves a link with the default settings undecorated', () => {
    expect(decorated(paragraph(link({})))).toEqual([])
  })

  it('leaves a link inside running text a chip, whatever its settings', () => {
    expect(
      decorated(
        paragraph(schema.text('See '), link({ size: 'medium', preview: true })),
        paragraph(link({ size: 'small' }), schema.text(' later'))
      )
    ).toEqual([])
  })

  it('leaves a link outside a paragraph a chip', () => {
    expect(decorated(schema.node('heading', null, [link({ size: 'small' })]))).toEqual([])
  })

  it('decorates each such link in a document of several', () => {
    const marked = decorated(
      paragraph(link({ size: 'small' })),
      paragraph(schema.text('plain')),
      paragraph(link({ size: 'medium' }))
    )

    expect(
      marked.filter((m) => SOLE_LINK_ATTRIBUTE in m.attrs).map((m) => m.attrs[SOLE_LINK_ATTRIBUTE])
    ).toEqual(['small', 'medium'])
    expect(
      marked
        .filter((m) => CARD_BLOCK_ATTRIBUTE in m.attrs)
        .map((m) => m.attrs[CARD_BLOCK_ATTRIBUTE])
    ).toEqual(['small', 'medium'])
  })
})
