/**
 * A note an older build wrote is read the way that build read it, on a device that
 * has no record of the note.
 *
 * A run that ends in a backslash was written with the backslash in front of the
 * tag that closes the run: `<span style="color:red">C:\</span> tail`. Before a tag
 * the editor handles, an older build read a backslash as itself, so the tag
 * closed the run. This build reads `\<` before a tag as the escape the writer
 * spells text that holds a tag with, and a seed with no record of the note (a new
 * device, a re-index) kept the tag as text and let the colour run on. The rows are
 * the bytes origin/main (6c4905d8a7) writes for such a run, and for a run that
 * hand-written HTML makes with a closing tag the same way.
 *
 * The escape still holds for a tag the author wrote as text: a closing tag that
 * closes no open run, and one that closes a `<span>` the text itself opened.
 */
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import type { Block } from '@blocknote/core'
import { CRDT_FRAGMENT_NAME } from '@memry/contracts/ipc-crdt'
import {
  markdownToYFragment,
  yDocToCanonicalMarkdown,
  yFragmentToBlocks
} from './blocknote-converter'

interface Run {
  type: string
  text?: string
  styles?: Record<string, unknown>
  href?: string
  content?: Run[]
}

async function seed(markdown: string): Promise<Y.Doc> {
  const doc = new Y.Doc()
  expect(await markdownToYFragment(markdown, doc.getXmlFragment(CRDT_FRAGMENT_NAME))).toBe(true)
  return doc
}

const MARKS: Record<string, string> = {
  bold: 'b',
  italic: 'i',
  strike: 's',
  underline: 'u',
  code: 'code'
}

/** A run's text with its marks: `color:red+u`, `bg:yellow`, `link:x`, or `` for none. */
function marksOf(run: Run, link?: string): [string, string] {
  const styles = run.styles ?? {}
  const marks = [
    typeof styles.textColor === 'string' ? `color:${styles.textColor}` : '',
    typeof styles.backgroundColor === 'string' ? `bg:${styles.backgroundColor}` : '',
    ...Object.keys(MARKS).map((name) => (styles[name] ? MARKS[name] : '')),
    link ? `link:${link}` : ''
  ]
  return [run.text ?? '', marks.filter(Boolean).join('+')]
}

async function runsOf(markdown: string): Promise<Array<[string, string]>> {
  const doc = await seed(markdown)
  const blocks = (await yFragmentToBlocks(doc.getXmlFragment(CRDT_FRAGMENT_NAME))) as Block[]
  return blocks
    .flatMap((block) => (Array.isArray(block.content) ? (block.content as Run[]) : []))
    .flatMap((run) =>
      run.type === 'link'
        ? (run.content ?? []).map((inner) => marksOf(inner, run.href))
        : [marksOf(run)]
    )
}

describe('a run ending in a backslash, as origin/main wrote it', () => {
  it.each([
    [
      'red, 1 backslash',
      String.raw`<span style="color:red">C:\</span> tail`,
      [
        ['C:\\', 'color:red'],
        [' tail', '']
      ]
    ],
    [
      'red, 1 backslash, no tail',
      String.raw`<span style="color:red">C:\</span>`,
      [['C:\\', 'color:red']]
    ],
    [
      'red, 2 backslash',
      String.raw`<span style="color:red">C:\\\</span> tail`,
      [
        ['C:\\\\', 'color:red'],
        [' tail', '']
      ]
    ],
    [
      'red, 2 backslash, no tail',
      String.raw`<span style="color:red">C:\\\</span>`,
      [['C:\\\\', 'color:red']]
    ],
    [
      'red, 3 backslash',
      String.raw`<span style="color:red">C:\\\\\</span> tail`,
      [
        ['C:\\\\\\', 'color:red'],
        [' tail', '']
      ]
    ],
    [
      'red, 3 backslash, no tail',
      String.raw`<span style="color:red">C:\\\\\</span>`,
      [['C:\\\\\\', 'color:red']]
    ],
    [
      'underline, 1 backslash',
      String.raw`<span style="text-decoration:underline">C:\</span> tail`,
      [
        ['C:\\', 'u'],
        [' tail', '']
      ]
    ],
    [
      'underline, 1 backslash, no tail',
      String.raw`<span style="text-decoration:underline">C:\</span>`,
      [['C:\\', 'u']]
    ],
    [
      'underline, 2 backslash',
      String.raw`<span style="text-decoration:underline">C:\\\</span> tail`,
      [
        ['C:\\\\', 'u'],
        [' tail', '']
      ]
    ],
    [
      'underline, 2 backslash, no tail',
      String.raw`<span style="text-decoration:underline">C:\\\</span>`,
      [['C:\\\\', 'u']]
    ],
    [
      'underline, 3 backslash',
      String.raw`<span style="text-decoration:underline">C:\\\\\</span> tail`,
      [
        ['C:\\\\\\', 'u'],
        [' tail', '']
      ]
    ],
    [
      'underline, 3 backslash, no tail',
      String.raw`<span style="text-decoration:underline">C:\\\\\</span>`,
      [['C:\\\\\\', 'u']]
    ],
    [
      'red+underline, 1 backslash',
      String.raw`<span style="color:red"><span style="text-decoration:underline">C:\</span></span> tail`,
      [
        ['C:\\', 'color:red+u'],
        [' tail', '']
      ]
    ],
    [
      'red+underline, 1 backslash, no tail',
      String.raw`<span style="color:red"><span style="text-decoration:underline">C:\</span></span>`,
      [['C:\\', 'color:red+u']]
    ],
    [
      'red+underline, 2 backslash',
      String.raw`<span style="color:red"><span style="text-decoration:underline">C:\\\</span></span> tail`,
      [
        ['C:\\\\', 'color:red+u'],
        [' tail', '']
      ]
    ],
    [
      'red+underline, 2 backslash, no tail',
      String.raw`<span style="color:red"><span style="text-decoration:underline">C:\\\</span></span>`,
      [['C:\\\\', 'color:red+u']]
    ],
    [
      'red+underline, 3 backslash',
      String.raw`<span style="color:red"><span style="text-decoration:underline">C:\\\\\</span></span> tail`,
      [
        ['C:\\\\\\', 'color:red+u'],
        [' tail', '']
      ]
    ],
    [
      'red+underline, 3 backslash, no tail',
      String.raw`<span style="color:red"><span style="text-decoration:underline">C:\\\\\</span></span>`,
      [['C:\\\\\\', 'color:red+u']]
    ],
    [
      'bg, 1 backslash',
      String.raw`<span style="background-color:yellow">C:\</span> tail`,
      [
        ['C:\\', 'bg:yellow'],
        [' tail', '']
      ]
    ],
    [
      'bg, 1 backslash, no tail',
      String.raw`<span style="background-color:yellow">C:\</span>`,
      [['C:\\', 'bg:yellow']]
    ],
    [
      'bg, 2 backslash',
      String.raw`<span style="background-color:yellow">C:\\\</span> tail`,
      [
        ['C:\\\\', 'bg:yellow'],
        [' tail', '']
      ]
    ],
    [
      'bg, 2 backslash, no tail',
      String.raw`<span style="background-color:yellow">C:\\\</span>`,
      [['C:\\\\', 'bg:yellow']]
    ],
    [
      'bg, 3 backslash',
      String.raw`<span style="background-color:yellow">C:\\\\\</span> tail`,
      [
        ['C:\\\\\\', 'bg:yellow'],
        [' tail', '']
      ]
    ],
    [
      'bg, 3 backslash, no tail',
      String.raw`<span style="background-color:yellow">C:\\\\\</span>`,
      [['C:\\\\\\', 'bg:yellow']]
    ],
    [
      'two runs of a colour',
      String.raw`<span style="color:red">C:\</span> mid <span style="color:red">D:\</span> tail`,
      [
        ['C:\\', 'color:red'],
        [' mid ', ''],
        ['D:\\', 'color:red'],
        [' tail', '']
      ]
    ],
    [
      'two runs of an underline',
      String.raw`<span style="text-decoration:underline">C:\</span> mid <span style="text-decoration:underline">D:\</span> tail`,
      [
        ['C:\\', 'u'],
        [' mid ', ''],
        ['D:\\', 'u'],
        [' tail', '']
      ]
    ]
  ])('reads %s with the run closed where the file closes it', async (_name, markdown, runs) => {
    expect(await runsOf(markdown)).toEqual(runs)
  })

  it('writes the run in the bytes it has now, which read back the same', async () => {
    const markdown = String.raw`<span style="color:red">C:\</span> tail`
    const written = (await yDocToCanonicalMarkdown(await seed(markdown))) ?? ''
    expect(await runsOf(written)).toEqual([
      ['C:\\', 'color:red'],
      [' tail', '']
    ])
  })
})

describe('a closing tag after a backslash in HTML a person wrote', () => {
  it.each([
    ['<u>', String.raw`<u>C:\</u> tail`, 'u'],
    ['<b>', String.raw`<b>C:\</b> tail`, 'b'],
    ['<strong>', String.raw`<strong>C:\</strong> tail`, 'b'],
    ['<i>', String.raw`<i>C:\</i> tail`, 'i'],
    ['<em>', String.raw`<em>C:\</em> tail`, 'i'],
    ['<s>', String.raw`<s>C:\</s> tail`, 's'],
    ['<del>', String.raw`<del>C:\</del> tail`, 's'],
    ['<code>', String.raw`<code>C:\</code> tail`, 'code'],
    ['<a href>', String.raw`<a href="x">C:\</a> tail`, 'link:x']
  ])('closes the run of %s and keeps the backslash', async (_name, markdown, mark) => {
    expect(await runsOf(markdown)).toEqual([
      ['C:\\', mark],
      [' tail', '']
    ])
  })

  it('closes the run after three backslashes, which is two and one', async () => {
    expect(await runsOf(String.raw`<u>C:\\\</u> tail`)).toEqual([
      ['C:\\\\', 'u'],
      [' tail', '']
    ])
  })

  it('leaves a closing tag that closes nothing as the text it is', async () => {
    expect(await runsOf(String.raw`x \</b> y`)).toEqual([['x </b> y', '']])
  })
})

describe('a closing span tag the text itself spells', () => {
  it('stays text where a span the text opened is open', async () => {
    expect(await runsOf(String.raw`<span style="color:red">a \<span>b\</span> c</span> d`)).toEqual(
      [
        ['a <span>b</span> c', 'color:red'],
        [' d', '']
      ]
    )
  })

  it('stays text in a block that the open run is not in', async () => {
    expect(await runsOf('<span style="color:red">a\n\nC:\\</span> t')).toEqual([
      ['a', 'color:red'],
      ['C:</span> t', '']
    ])
  })
})
