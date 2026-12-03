/**
 * #1959: `replaceNoteBodyInCrdt` must refresh the same side channels the
 * initial markdown seed does — link-reference definitions/usages (#1909) and
 * CriticMarkup marks — not just the fragment's blocks. Runs the real
 * `blocknote-converter` (only `crdt-provider` is stubbed) so the assertions
 * exercise the actual parse/write path an external edit goes through.
 */

import { describe, it, expect, vi } from 'vitest'
import * as Y from 'yjs'
import { CRDT_FRAGMENT_NAME } from '@memry/contracts/ipc-crdt'
import { readLinkReferencesFromYDoc } from '@memry/shared/link-references'
import { readCriticMarkupMarksFromYDoc } from '@memry/shared'
import { writeMarkdownSourceToYDoc } from '@memry/shared/markdown-source'
import { markdownToYFragment, yDocToMarkdown } from './blocknote-converter'

const getDoc = vi.fn()

vi.mock('../sync/crdt-provider', () => ({
  getCrdtProvider: () => ({ getDoc }),
  ORIGIN_LOCAL: 'local'
}))

import { replaceDocBody, replaceNoteBodyInCrdt } from './crdt-feed'

async function seed(markdown: string): Promise<Y.Doc> {
  const doc = new Y.Doc()
  const ok = await markdownToYFragment(markdown, doc.getXmlFragment(CRDT_FRAGMENT_NAME))
  expect(ok, 'markdown reached the shared doc').toBe(true)
  return doc
}

describe('replaceNoteBodyInCrdt seed-parity (#1959)', () => {
  it('replaces a stale link-reference definition on an external edit', async () => {
    const doc = await seed('See [a][d].\n\n[d]: https://one.example')
    getDoc.mockReturnValue(doc)

    const ok = await replaceNoteBodyInCrdt('n1', 'See [a][d].\n\n[d]: https://two.example')
    expect(ok).toBe(true)

    const refs = readLinkReferencesFromYDoc(doc)
    expect(refs.definitions).toHaveLength(1)
    expect(refs.definitions[0]).toMatchObject({ label: 'd', destination: 'https://two.example' })

    // Clearing the raw-source record forces write-back through the same
    // canonical (fragment + side-channel array) path an edited region takes,
    // which is exactly where the stale array used to leak back out.
    writeMarkdownSourceToYDoc(doc, null)
    const writtenBack = await yDocToMarkdown(doc)
    expect(writtenBack).toContain('https://two.example')
    expect(writtenBack).not.toContain('https://one.example')
  })

  it('keeps task lines byte-identical through an external edit', async () => {
    const doc = await seed('- [ ] Dune {task:t1}')
    getDoc.mockReturnValue(doc)

    const body = '- [ ] **Dune** [[Dune (2021)]] x {task:t1}\n  - [ ] see `code` {task:t2}'
    const ok = await replaceNoteBodyInCrdt('n1', body)
    expect(ok).toBe(true)

    const task = doc.getXmlFragment(CRDT_FRAGMENT_NAME).toJSON()
    expect(task).toContain('title="**Dune** [[Dune (2021)]] x"')
    expect(task).toContain('title="see `code`"')

    writeMarkdownSourceToYDoc(doc, null)
    expect((await yDocToMarkdown(doc))?.trimEnd()).toBe(body)
  })

  it('does not give a task the text of a hidden copy of its line', async () => {
    const doc = await seed('- [ ] Dune {task:t1}')
    getDoc.mockReturnValue(doc)

    const body = '<!--\n- [ ] OLD COMMENT {task:t1}\n-->\n\n- [ ] **new** {task:t1}'
    const ok = await replaceNoteBodyInCrdt('n1', body)
    expect(ok).toBe(true)

    const task = doc.getXmlFragment(CRDT_FRAGMENT_NAME).toJSON()
    expect(task).toContain('title="**new**"')
    expect(task).not.toContain('title="OLD COMMENT"')
  })

  it('strips CriticMarkup and refreshes the marks array on an external edit', async () => {
    const doc = await seed('Hello {++brave++} world.')
    expect(readCriticMarkupMarksFromYDoc(doc)).toHaveLength(1)

    getDoc.mockReturnValue(doc)
    const ok = await replaceNoteBodyInCrdt('n1', 'Hello plain world.')
    expect(ok).toBe(true)

    // The new body has no CriticMarkup, so the stale mark must not survive.
    expect(readCriticMarkupMarksFromYDoc(doc)).toHaveLength(0)

    writeMarkdownSourceToYDoc(doc, null)
    const writtenBack = await yDocToMarkdown(doc)
    expect(writtenBack).toContain('Hello plain world.')
    expect(writtenBack).not.toContain('{++')
  })

  it("empties a body to the editor's empty document, which writes back as the empty body", async () => {
    const doc = await seed('# Heading\n\nSome text')
    getDoc.mockReturnValue(doc)

    expect(await replaceNoteBodyInCrdt('n1', '')).toBe(true)

    const fragment = doc.getXmlFragment(CRDT_FRAGMENT_NAME)
    const containers = fragment
      .toArray()
      .flatMap((group) => (group instanceof Y.XmlElement ? group.toArray() : []))
    expect(containers).toHaveLength(1)
    const block = containers[0] as Y.XmlElement
    expect(block.getAttribute('id')).toMatch(/\S/)
    expect((block.firstChild as Y.XmlElement).nodeName).toBe('paragraph')
    // The empty file's body, so the write-back has nothing to write.
    expect(await yDocToMarkdown(doc)).toBe('')
  })

  it('an external edit that adds a wiki link reaches the doc as a node (#6673)', async () => {
    const doc = await seed('# Plan\n\n- [[A]]')
    getDoc.mockReturnValue(doc)

    const body = '# Plan\n\n- [[A]]\n\nSee [[B]] next.'
    expect(await replaceNoteBodyInCrdt('n1', body)).toBe(true)

    const json = doc.getXmlFragment(CRDT_FRAGMENT_NAME).toJSON()
    expect(json).toMatch(/<wikilink [^>]*target="A"/)
    expect(json).toMatch(/<wikilink [^>]*target="B"/)
    expect(json).not.toContain('[[')
    expect(await yDocToMarkdown(doc)).toBe(body)
  })

  it('leaves a body typed into after the caller read it', async () => {
    const doc = await seed('')
    const fragment = doc.getXmlFragment(CRDT_FRAGMENT_NAME)
    const seen = fragment.toJSON()
    await markdownToYFragment('Typed meanwhile', fragment)

    expect(await replaceDocBody(doc, 'n1', '## Agenda', undefined, seen)).toBe(false)
    expect(await yDocToMarkdown(doc)).toContain('Typed meanwhile')
    expect(await yDocToMarkdown(doc)).not.toContain('Agenda')
  })
})
