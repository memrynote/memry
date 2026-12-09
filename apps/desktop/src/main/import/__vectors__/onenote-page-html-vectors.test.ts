/**
 * OneNote page string-pass and tree vectors (Step 32, #3549): runs `splitPageContent`,
 * `preparePageHtml`, `extractDataImages`, `extensionForMime` and `mapTree`
 * (`@memry/importers/onenote`) over fixed inputs and records what they return. The Rust port
 * (`crates/memry-desktop/src/import/onenote/{multipart,page_html,map_tree}.rs`) replays the file
 * in `crates/memry-desktop/tests/importer_onenote_page_html.rs`.
 *
 * `MEMRY_WRITE_VECTORS=1` rewrites the committed file; without it the test fails when it
 * differs. The vectors freeze when the TypeScript is deleted: fix the Rust, not the vector.
 */
import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it } from 'vitest'
import {
  extensionForMime,
  extractDataImages,
  mapTree,
  preparePageHtml,
  splitPageContent
} from '@memry/importers/onenote'
import type { OneNoteNotebook, OneNotePage, OneNoteSection } from '@memry/importers/onenote'

const ROOT = path.resolve(__dirname, '../../../../../..')
const VECTOR_FILE = path.join(
  ROOT,
  'packages/contracts/test-vectors/importers/onenote-page-html.json'
)

const MULTIPART = [
  '<html><body><p>plain</p></body></html>',
  '--b1\r\nContent-Type: text/html\r\n\r\n<html><body><p>Hi</p></body></html>\r\n--b1\r\nContent-Type: application/inkml+xml\r\n\r\n<inkml:ink></inkml:ink>\r\n--b1--',
  '--b2\nContent-Type: text/html; charset=utf-8\n\n<p>only html</p>\n--b2--\n',
  '--b3\nContent-Type: image/png\n\nxxx\n--b3--',
  '--b4\nContent-Type: application/inkml+xml\n\n<ink/>\n--b4--',
  '--b5\nX-Other: 1\ncontent-type: TEXT/HTML\n\n<p>a</p>\n\n<p>b</p>\n--b5\n--b5--',
  '--b6\nContent-Type: text/html\n<p>no blank line</p>\n--b6--',
  '--b7\nContent-Type: text/html\n\n<p>first</p>\n--b7\nContent-Type: text/html\n\n<p>second</p>\n--b7--',
  '--\nContent-Type: text/html\n\n<p>bare</p>',
  '  --b8\nContent-Type: text/html\n\n<p>indented</p>',
  '',
  '--b9',
  '--b10\r\nContent-Type:text/html\r\n\r\n<p>x</p>--b10--'
]

const PREPARE = [
  '<object data-attachment="a.pdf" data="x"/><p>after</p>',
  '<IFRAME src="v"/><p>after</p>',
  '<object a="1" b=2 />',
  '<object data="<x"/>',
  '<p></p><p> </p><p>&nbsp;</p><p><br/></p><p><br></p><p>keep</p>',
  '<p data-tag="to-do"></p><p style="x"> &nbsp; <BR /> </p>',
  '<P></P><pre></p><param x></p>',
  '<p>\n  \n</p>',
  '<div>\n  \n\t\n</div>',
  '<p>a</p>\n \t \n<p>b</p>',
  '<p>\u00a0</p><p>\ufeff</p><p>\u2003</p>',
  '<p data-tagx="1"></p><p xdata-tag="1"></p><p data-tag ="1"></p><p class="a-data-tag=">  </p>'
]

const EXTRACT = [
  '<img src="data:image/png;base64,AAAA" alt="x">',
  '<img alt="y" src=\'data:image/JPEG;base64, BBBB \' width="5"><img src="data:image/svg+xml;base64,CC">',
  '<IMG SRC="data:image/x-emf;base64,DD"/>',
  '<img src="https://example.com/a.png"><img src="data:text/plain;base64,EE">',
  '<img data-src="data:image/png;base64,FF">',
  '<img src="data:image/png;base64,">',
  '<img src="data:image/png;base64,GG\'>"><p>x</p>',
  '<imgx src="data:image/png;base64,HH">'
]

const MIMES = [
  'image/png',
  'image/jpeg',
  'image/JPEG',
  'image/svg+xml',
  'image/x-emf',
  'image/x-wmf',
  'image/tiff',
  'image',
  'image/',
  '',
  'application/x-x-thing',
  'a/b/c'
]

const NOTEBOOKS: OneNoteNotebook[] = [
  { id: 'nb1', displayName: 'Work' },
  { id: 'nb2', displayName: '  ../Secret:Plans?  ' },
  { id: 'nb3', displayName: '...' }
]

const TREES: {
  name: string
  notebooks: OneNoteNotebook[]
  sections: OneNoteSection[]
  pages: OneNotePage[]
}[] = [
  {
    name: 'flat',
    notebooks: NOTEBOOKS,
    sections: [
      { id: 's1', displayName: 'Meetings', notebookId: 'nb1' },
      { id: 's2', displayName: 'Ideas', notebookId: 'nb2', groupPath: ['Group A', 'Sub/Group'] },
      { id: 's3', displayName: 'Empty', notebookId: 'nb1' },
      { id: 's4', displayName: 'Orphan', notebookId: 'missing' }
    ],
    pages: [
      {
        id: 'p1',
        title: 'Kickoff',
        sectionId: 's1',
        createdDateTime: '2026-01-01T10:00:00Z',
        lastModifiedDateTime: '2026-01-02T10:00:00Z'
      },
      { id: 'p2', title: '   ', sectionId: 's1' },
      { id: 'p3', title: 'Idea', sectionId: 's2', createdDateTime: '' },
      { id: 'p4', title: 'Lost', sectionId: 's4' },
      { id: 'p5', title: 'Nowhere', sectionId: 'none' }
    ]
  },
  {
    name: 'subpages',
    notebooks: [{ id: 'nb', displayName: 'NB' }],
    sections: [{ id: 's', displayName: 'Sec', notebookId: 'nb' }],
    pages: [
      { id: 'a', title: 'Parent', sectionId: 's', level: 0 },
      { id: 'b', title: 'Child', sectionId: 's', level: 1 },
      { id: 'c', title: 'Grand child', sectionId: 's', level: 2 },
      { id: 'd', title: 'Child 2', sectionId: 's', level: 1 },
      { id: 'e', title: 'Top', sectionId: 's' },
      { id: 'f', title: 'Deep jump', sectionId: 's', level: 2 },
      { id: 'g', title: 'a/b', sectionId: 's', level: 0 },
      { id: 'h', title: '.hidden', sectionId: 's', level: 1 },
      { id: 'i', title: 'Last', sectionId: 's', level: 1 }
    ]
  },
  {
    name: 'interleaved',
    notebooks: [
      { id: 'n1', displayName: 'One' },
      { id: 'n1', displayName: 'Dup' }
    ],
    sections: [
      { id: 'x', displayName: 'X', notebookId: 'n1', groupPath: ['', '  ', '..'] },
      { id: 'y', displayName: 'Y\tZ', notebookId: 'n1' },
      { id: 'x', displayName: 'X again', notebookId: 'n1' }
    ],
    pages: [
      { id: '1', title: 'x1', sectionId: 'x', level: 1 },
      { id: '2', title: 'y1', sectionId: 'y' },
      { id: '3', title: 'x2', sectionId: 'x', level: 2 },
      { id: '4', title: 'x3', sectionId: 'x', level: 0 }
    ]
  },
  { name: 'empty', notebooks: [], sections: [], pages: [] }
]

function buildVectors() {
  return {
    multipart: MULTIPART.map((input) => ({ input, output: splitPageContent(input) })),
    prepare: PREPARE.map((input) => ({ input, output: preparePageHtml(input).html })),
    extractImages: EXTRACT.map((input) => ({ input, output: extractDataImages(input) })),
    extensionForMime: MIMES.map((input) => ({ input, output: extensionForMime(input) })),
    mapTree: TREES.map((tree) => ({
      ...tree,
      output: mapTree(tree.notebooks, tree.sections, tree.pages)
    }))
  }
}

describe('OneNote page string pass and tree vectors', () => {
  it('match the committed file', () => {
    const json = `${JSON.stringify(buildVectors(), null, 2)}\n`
    if (process.env.MEMRY_WRITE_VECTORS === '1') {
      fs.mkdirSync(path.dirname(VECTOR_FILE), { recursive: true })
      fs.writeFileSync(VECTOR_FILE, json)
    }
    expect(fs.readFileSync(VECTOR_FILE, 'utf8')).toBe(json)
  })
})
