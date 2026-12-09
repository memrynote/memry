/**
 * The synthetic Apple Notes library of the importer vectors: `NoteStore.sqlite` with the tables
 * and columns the importer reads, gzip(protobuf) note bodies encoded with the package's own
 * descriptor, a table attachment's mergeable data, media files, and one note locked the way
 * current macOS locks it. `importer-vectors.test.ts` writes it under `MEMRY_WRITE_VECTORS=1`;
 * the committed copy is what both importers read.
 */

import crypto from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import zlib from 'zlib'
import Database from 'better-sqlite3'
import { Root } from 'protobufjs'
import { vi } from 'vitest'
import {
  ANFontWeight,
  ANStyleType,
  DOCUMENT_TYPE,
  MERGEABLE_DATA_TYPE,
  descriptor
} from '@memry/importers/apple-notes'
import { lockNoteEnvelope } from '../apple-notes/locked-note-fixture'

/** The Notes password of the locked note. */
export const APPLE_NOTES_PASSWORD = 'correct horse'

const OBJ = '\uFFFC'
const ROOT = Root.fromJSON(descriptor)

interface Run {
  text: string
  style?: {
    styleType?: number
    indentAmount?: number
    checklist?: { done: number }
    blockquote?: number
  }
  fontWeight?: number
  strikethrough?: number
  link?: string
  /** An inline attachment: the run's text is the object-replacement character. */
  attachment?: [id: string, uti: string]
}

/** gzip(protobuf) of a note document; run lengths are UTF-16 units, as Apple stores them. */
function noteBody(runs: Run[]): Buffer {
  const Document = ROOT.lookupType(DOCUMENT_TYPE)
  const text = runs.map((r) => r.text).join('')
  const attributeRun = runs.map((r) => ({
    length: r.text.length,
    ...(r.style ? { paragraphStyle: r.style } : {}),
    ...(r.fontWeight ? { fontWeight: r.fontWeight } : {}),
    ...(r.strikethrough ? { strikethrough: r.strikethrough } : {}),
    ...(r.link ? { link: r.link } : {}),
    ...(r.attachment
      ? { attachmentInfo: { attachmentIdentifier: r.attachment[0], typeUti: r.attachment[1] } }
      : {})
  }))
  const payload = { version: 1, note: { noteText: text, attributeRun } }
  return zlib.gzipSync(Buffer.from(Document.encode(Document.fromObject(payload)).finish()))
}

const line = (text: string, style?: Run['style']): Run => ({ text: `${text}\n`, style })
const attach = (id: string, uti: string): Run => ({ text: OBJ, attachment: [id, uti] })

/**
 * gzip of a table's mergeable data in Apple's layout: every row and column reference names an
 * NSUUID wrapper, two ordered sets fix the order, and cells are column uuid -> row uuid -> note.
 */
function tableData(cells: string[][]): Buffer {
  const rowCount = cells.length
  const columnCount = Math.max(...cells.map((row) => row.length))
  const uuids = Array.from(
    { length: rowCount + columnCount },
    (_, i) => new Uint8Array([i + 1, ...Array<number>(15).fill(0)])
  )
  const objects: Record<string, unknown>[] = []
  const push = (object: Record<string, unknown>): number => objects.push(object) - 1
  const root = push({})
  const uuidObject = (uuidIndex: number): number =>
    push({
      customMap: { type: 0, mapEntry: [{ key: 4, value: { unsignedIntegerValue: uuidIndex } }] }
    })
  const orderedSet = (indices: number[]): number =>
    push({
      orderedSet: {
        ordering: {
          array: { attachment: indices.map((i, index) => ({ index, uuid: uuids[i] })) },
          contents: {
            element: indices.map((i) => ({
              key: { objectIndex: uuidObject(i) },
              value: { objectIndex: uuidObject(i) }
            }))
          }
        }
      }
    })
  const rows = Array.from({ length: rowCount }, (_, i) => i)
  const columns = Array.from({ length: columnCount }, (_, i) => rowCount + i)
  const rowsIndex = orderedSet(rows)
  const columnsIndex = orderedSet(columns)
  const columnElements = columns.map((column, c) => ({
    key: { objectIndex: uuidObject(column) },
    value: {
      objectIndex: push({
        dictionary: {
          element: rows.map((row, r) => {
            const text = cells[r][c] ?? ''
            return {
              key: { objectIndex: uuidObject(row) },
              value: {
                objectIndex: push({
                  note: { noteText: text, attributeRun: [{ length: text.length }] }
                })
              }
            }
          })
        }
      })
    }
  }))
  const cellsIndex = push({ dictionary: { element: columnElements } })
  objects[root] = {
    customMap: {
      type: 1,
      mapEntry: [
        { key: 1, value: { objectIndex: rowsIndex } },
        { key: 2, value: { objectIndex: columnsIndex } },
        { key: 3, value: { objectIndex: cellsIndex } }
      ]
    }
  }
  const Proto = ROOT.lookupType(MERGEABLE_DATA_TYPE)
  const bytes = Proto.encode(
    Proto.fromObject({
      mergableDataObject: {
        version: 1,
        mergeableDataObjectData: {
          mergeableDataObjectEntry: objects,
          mergeableDataObjectKeyItem: [
            'identity',
            'crRows',
            'crColumns',
            'cellColumns',
            'UUIDIndex'
          ],
          mergeableDataObjectTypeItem: ['com.apple.CRDT.NSUUID', 'com.apple.notes.ICTable'],
          mergeableDataObjectUuidItem: uuids
        }
      }
    })
  ).finish()
  return zlib.gzipSync(Buffer.from(bytes))
}

/** A 1x1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)

/** Writes the library into `dir` (the picked `group.com.apple.notes` folder). */
export function writeAppleNotesLibrary(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true })
  const media = (parts: string[], bytes: Buffer): void => {
    const file = path.join(dir, ...parts)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bytes)
  }
  media(['Accounts', 'ACCT-ICLOUD', 'Media', 'MEDIA-IMG', 'GEN1', 'Pasted Graphic.png'], PNG)
  media(
    ['Accounts', 'ACCT-ICLOUD', 'Media', 'MEDIA-PDF', 'GEN1', 'report.pdf'],
    Buffer.from('%PDF-1.4\n%%EOF\n')
  )
  media(['Accounts', 'ACCT-ICLOUD', 'Media', 'MEDIA-EXE', 'GEN1', 'run.exe'], Buffer.from('MZ'))
  // The other account's image sits only in the flat `Media` folder.
  media(['Media', 'MEDIA-FLAT', 'GEN2', 'flat.png'], PNG)

  const db = new Database(path.join(dir, 'NoteStore.sqlite'))
  db.exec(`
    CREATE TABLE z_primarykey (Z_ENT INTEGER, Z_NAME TEXT);
    CREATE TABLE ziccloudsyncingobject (
      z_pk INTEGER PRIMARY KEY, z_ent INTEGER, zname TEXT, zidentifier TEXT, ztitle TEXT,
      ztitle1 TEXT, ztitle2 TEXT, zfolder INTEGER, zparent INTEGER, zfoldertype INTEGER,
      zowner INTEGER, zmedia INTEGER, zfilename TEXT, zgeneration1 TEXT, ztypeuti TEXT,
      zurlstring TEXT, zmergeabledata1 BLOB, zmergeabledata BLOB, znote INTEGER,
      zcreationdate1 REAL, zmodificationdate1 REAL, zispasswordprotected INTEGER,
      zcryptosalt BLOB, zcryptoiterationcount INTEGER, zcryptowrappedkey BLOB
    );
    CREATE TABLE zicnotedata (
      z_pk INTEGER PRIMARY KEY, znote INTEGER, zdata BLOB,
      zcryptoinitializationvector BLOB, zcryptotag BLOB
    );
  `)
  const key = db.prepare('INSERT INTO z_primarykey (Z_ENT, Z_NAME) VALUES (?, ?)')
  for (const [ent, name] of [
    [1, 'ICAccount'],
    [2, 'ICFolder'],
    [3, 'ICNote'],
    [4, 'ICMedia'],
    [5, 'ICAttachment']
  ] as const) {
    key.run(ent, name)
  }
  const row = (values: Record<string, unknown>): void => {
    const columns = Object.keys(values)
    db.prepare(
      `INSERT INTO ziccloudsyncingobject (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
    ).run(...Object.values(values))
  }
  const insertData = db.prepare(
    'INSERT INTO zicnotedata (znote, zdata, zcryptoinitializationvector, zcryptotag) VALUES (?, ?, ?, ?)'
  )

  // Two accounts, so every path names its account.
  row({ z_pk: 10, z_ent: 1, zname: 'iCloud', zidentifier: 'ACCT-ICLOUD' })
  row({ z_pk: 11, z_ent: 1, zname: 'On My Mac', zidentifier: 'ACCT-LOCAL' })
  const folder = (
    pk: number,
    title: string,
    id: string,
    owner: number,
    parent: number | null,
    type = 0
  ): void =>
    row({
      z_pk: pk,
      z_ent: 2,
      ztitle2: title,
      zidentifier: id,
      zowner: owner,
      zparent: parent,
      zfoldertype: type
    })
  folder(20, 'Notes', 'DefaultFolder-CloudKit', 10, null)
  folder(21, 'Work', 'FOLDER-WORK', 10, null)
  folder(22, 'Clients / 2026', 'FOLDER-CLIENTS', 10, 21)
  folder(23, 'Recently Deleted', 'TrashFolder-CloudKit', 10, null, 1)
  folder(24, 'Smart', 'FOLDER-SMART', 10, null, 3)
  folder(25, 'Home', 'FOLDER-HOME', 11, null)
  folder(26, 'Old', 'FOLDER-OLD', 10, 23)
  folder(27, 'Notes', 'FOLDER-WORK-NOTES', 10, 21)

  const note = (
    pk: number,
    title: string,
    folderPk: number | null,
    body: Buffer | null,
    created: number | null = 700000000 + pk,
    modified: number | null = 700100000.5 + pk
  ): void => {
    row({
      z_pk: pk,
      z_ent: 3,
      ztitle1: title,
      zfolder: folderPk,
      zcreationdate1: created,
      zmodificationdate1: modified,
      zispasswordprotected: 0
    })
    insertData.run(pk, body, null, null)
  }

  note(
    30,
    'Formatted',
    21,
    noteBody([
      line('Formatted', { styleType: ANStyleType.Title }),
      line('Section', { styleType: ANStyleType.Heading }),
      line('Sub', { styleType: ANStyleType.Subheading }),
      { text: 'plain ' },
      { text: 'bold', fontWeight: ANFontWeight.Bold },
      { text: ' ' },
      { text: 'italic', fontWeight: ANFontWeight.Italic },
      { text: ' ' },
      { text: 'both', fontWeight: ANFontWeight.BoldItalic },
      { text: ' ' },
      { text: 'gone', strikethrough: 1 },
      { text: ' ' },
      { text: 'site', link: 'https://example.com/a' },
      { text: ' caf\u00e9 \u{1F600}\n' },
      line('dot', { styleType: ANStyleType.DottedList }),
      line('dash', { styleType: ANStyleType.DashedList, indentAmount: 1 }),
      line('first', { styleType: ANStyleType.NumberedList }),
      line('second', { styleType: ANStyleType.NumberedList }),
      line('done', { styleType: ANStyleType.Checkbox, checklist: { done: 1 } }),
      line('todo', { styleType: ANStyleType.Checkbox, checklist: { done: 0 } }),
      line('quoted', { blockquote: 1 }),
      { text: 'let x = 1\nlet y = 2\n', style: { styleType: ANStyleType.Monospaced } },
      { text: 'tag ' },
      attach('ATT-HASHTAG', 'com.apple.notes.inlinetextattachment.hashtag'),
      { text: ' and ' },
      attach('ATT-SCAN', 'com.apple.notes.gallery'),
      { text: '\n' },
      line('last')
    ])
  )

  note(
    31,
    'Attachments',
    22,
    noteBody([
      line('Attachments', { styleType: ANStyleType.Title }),
      { text: 'image: ' },
      attach('ATT-IMG', 'public.png'),
      { text: '\n' },
      attach('ATT-URL', 'public.url'),
      { text: '\n' },
      attach('ATT-URL-BARE', 'public.url'),
      { text: '\n' },
      attach('ATT-TABLE', 'com.apple.notes.table'),
      { text: '\n' },
      attach('ATT-PDF', 'com.adobe.pdf'),
      { text: '\n' },
      attach('ATT-MISSING', 'public.jpeg'),
      attach('ATT-NOFILE', 'public.jpeg'),
      attach('ATT-GONE', 'public.jpeg'),
      attach('ATT-EXE', 'public.data'),
      { text: '\n' },
      attach('ATT-BADTABLE', 'com.apple.notes.table'),
      { text: '\nagain ' },
      attach('ATT-IMG', 'public.png'),
      { text: '\n' }
    ])
  )
  row({
    z_pk: 40,
    z_ent: 4,
    zidentifier: 'MEDIA-IMG',
    zfilename: 'Pasted Graphic.png',
    zgeneration1: 'GEN1'
  })
  row({
    z_pk: 41,
    z_ent: 4,
    zidentifier: 'MEDIA-PDF',
    zfilename: 'report.pdf',
    zgeneration1: 'GEN1'
  })
  row({
    z_pk: 42,
    z_ent: 4,
    zidentifier: 'MEDIA-GONE',
    zfilename: 'gone.jpeg',
    zgeneration1: 'GEN1'
  })
  row({ z_pk: 43, z_ent: 4, zidentifier: 'MEDIA-EXE', zfilename: 'run.exe', zgeneration1: 'GEN1' })
  row({
    z_pk: 44,
    z_ent: 4,
    zidentifier: 'MEDIA-FLAT',
    zfilename: 'flat.png',
    zgeneration1: 'GEN2'
  })
  const attachment = (
    pk: number,
    id: string,
    uti: string,
    extra: Record<string, unknown> = {}
  ): void => row({ z_pk: pk, z_ent: 5, zidentifier: id, ztypeuti: uti, ...extra })
  attachment(50, 'ATT-IMG', 'public.png', { zmedia: 40, znote: 31 })
  attachment(51, 'ATT-URL', 'public.url', {
    ztitle: '  Example  ',
    zurlstring: 'https://example.com/card',
    znote: 31
  })
  attachment(52, 'ATT-URL-BARE', 'public.url', {
    ztitle: '',
    zurlstring: 'https://example.com/bare',
    znote: 31
  })
  attachment(53, 'ATT-TABLE', 'com.apple.notes.table', {
    ztitle: 'Grid',
    zmergeabledata1: tableData([
      ['Name', 'Qty'],
      ['a | b', '2'],
      ['line\nbreak', '']
    ]),
    znote: 31
  })
  attachment(54, 'ATT-PDF', 'com.adobe.pdf', { zmedia: 41, znote: 31 })
  attachment(55, 'ATT-NOFILE', 'public.jpeg', { ztitle: 'No file', znote: 31 })
  attachment(56, 'ATT-GONE', 'public.jpeg', { zmedia: 42, znote: 31 })
  attachment(57, 'ATT-EXE', 'public.data', { zmedia: 43, znote: 31 })
  attachment(58, 'ATT-BADTABLE', 'com.apple.notes.table', { ztitle: 'Broken grid', znote: 31 })
  attachment(59, 'ATT-FLAT', 'public.png', { zmedia: 44, znote: 35 })

  note(32, 'Unfiled', null, noteBody([line('Unfiled'), line('loose text')]))
  note(33, 'Trashed', 23, noteBody([line('Trashed')]))
  note(34, 'Smart note', 24, noteBody([line('Smart note')]))
  note(
    35,
    'Home',
    25,
    noteBody([line('Home'), attach('ATT-FLAT', 'public.png'), { text: '\n' }]),
    700000035,
    null
  )
  note(36, 'Empty', 20, null, null, null)
  note(37, 'Under trash', 26, noteBody([line('Under trash')]))
  note(38, 'Work notes', 27, noteBody([line('Work notes')]))

  // Current macOS: ZDATA is the archived envelope, the legacy columns hold unusable values.
  // The bytes come from a counter instead of the system's randomness, so a rewrite is stable.
  let counter = 0
  const random = (size: number): Buffer => Buffer.alloc(size, ++counter)
  const spy = vi.spyOn(crypto, 'randomBytes').mockImplementation(random)
  try {
    const locked = lockNoteEnvelope(
      APPLE_NOTES_PASSWORD,
      noteBody([
        line('Locked', { styleType: ANStyleType.Title }),
        line('secret text'),
        attach('ATT-IMG', 'public.png'),
        { text: '\n' }
      ])
    )
    row({
      z_pk: 39,
      z_ent: 3,
      ztitle1: 'Locked',
      zfolder: 21,
      zcreationdate1: 700000039,
      zmodificationdate1: 700100039,
      zispasswordprotected: 1,
      zcryptosalt: random(16),
      zcryptoiterationcount: 0,
      zcryptowrappedkey: random(16)
    })
    insertData.run(39, locked, random(16), random(16))
  } finally {
    spy.mockRestore()
  }
  db.close()
}
