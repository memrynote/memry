/**
 * A block copied from one note and pasted into another carries its attachment
 * ref as the source note wrote it (#7195). These run the adoption against real
 * vault folders: the ref the receiving note gets has to name a file that is on
 * disk in the receiving vault.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { adoptPastedAttachment } from './pasted-attachment'
import { toMemryFileUrl } from '../lib/paths'

const state = vi.hoisted(() => ({
  vaultPath: '',
  knownVaults: [] as string[],
  notes: [] as { id: string; path: string }[],
  saved: [] as { noteId: string; diskPath: string }[]
}))

vi.mock('./notes-io', () => ({ getVaultRoot: () => state.vaultPath }))
vi.mock('./status', async () => await import('./index'))
vi.mock('./index', () => ({ getStatus: () => ({ path: state.vaultPath, isOpen: true }) }))
vi.mock('../database', () => ({ getIndexDatabase: () => ({}) }))
vi.mock('@main/database/queries/notes', () => ({
  getNoteCacheById: (_db: unknown, id: string) => state.notes.find((note) => note.id === id)
}))
vi.mock('../store', () => ({
  getVaults: () => state.knownVaults.map((vaultPath) => ({ path: vaultPath }))
}))
// The sync hand-off: an attachment reaches other devices only through this event.
vi.mock('../notes/runtime-effects', () => ({
  emitNoteAttachmentSaved: (noteId: string, diskPath: string) =>
    state.saved.push({ noteId, diskPath })
}))

let root: string
let vaultA: string
let vaultB: string

function writeFile(vault: string, relative: string, body: string): void {
  const file = path.join(vault, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
}

/** Where a ref written in `notePath` points, as the receiving vault resolves it. */
function resolveRef(vault: string, notePath: string, ref: string): string {
  return path.join(vault, path.posix.dirname(notePath), ref)
}

const source = () => ({ vaultPath: vaultA, notePath: 'Sub/Source.md', noteId: 'src-note' })
const COPIED_REF = '../attachments/src-note/k3f9x2-photo.png'

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pasted-attachment-'))
  vaultA = path.join(root, 'vault-a')
  vaultB = path.join(root, 'vault-b')
  writeFile(vaultA, 'attachments/src-note/k3f9x2-photo.png', 'photo-bytes')
  fs.mkdirSync(vaultB, { recursive: true })
  state.knownVaults = [vaultA, vaultB]
  state.saved = []
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('adoptPastedAttachment, same vault', () => {
  beforeEach(() => {
    state.vaultPath = vaultA
    state.notes = [
      { id: 'root-note', path: 'Target.md' },
      { id: 'deep-note', path: 'Deep/Folder/Target.md' }
    ]
  })

  it('points the receiving note at the source file without copying it', async () => {
    const result = await adoptPastedAttachment({
      noteId: 'root-note',
      ref: COPIED_REF,
      source: source()
    })

    expect(result).toEqual({ ok: true, ref: 'attachments/src-note/k3f9x2-photo.png' })
    if (!result.ok) return
    expect(fs.readFileSync(resolveRef(vaultA, 'Target.md', result.ref), 'utf8')).toBe('photo-bytes')
    expect(fs.existsSync(path.join(vaultA, 'attachments', 'root-note'))).toBe(false)
    expect(state.saved).toEqual([])
  })

  it('rewrites the ref for a receiving note in another folder', async () => {
    const result = await adoptPastedAttachment({
      noteId: 'deep-note',
      ref: COPIED_REF,
      source: source()
    })

    expect(result).toEqual({ ok: true, ref: '../../attachments/src-note/k3f9x2-photo.png' })
    if (!result.ok) return
    expect(fs.readFileSync(resolveRef(vaultA, 'Deep/Folder/Target.md', result.ref), 'utf8')).toBe(
      'photo-bytes'
    )
  })

  it('keeps an absolute memry-file URL into this vault as it is', async () => {
    const ref = toMemryFileUrl(path.join(vaultA, 'attachments/src-note/k3f9x2-photo.png'))

    expect(await adoptPastedAttachment({ noteId: 'root-note', ref, source: source() })).toEqual({
      ok: true,
      ref
    })
  })
})

describe('adoptPastedAttachment, from another vault', () => {
  beforeEach(() => {
    state.vaultPath = vaultB
    state.notes = [{ id: 'dest-note', path: 'Deep/Folder/Target.md' }]
  })

  it('copies the file into the receiving note and queues it for sync', async () => {
    const result = await adoptPastedAttachment({
      noteId: 'dest-note',
      ref: COPIED_REF,
      source: source()
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    const copied = resolveRef(vaultB, 'Deep/Folder/Target.md', result.ref)
    expect(path.dirname(copied)).toBe(path.join(vaultB, 'attachments', 'dest-note'))
    expect(path.basename(copied)).toMatch(/^[\w-]{6}-photo\.png$/)
    expect(fs.readFileSync(copied, 'utf8')).toBe('photo-bytes')
    expect(state.saved).toEqual([{ noteId: 'dest-note', diskPath: copied }])
  })

  it('copies a legacy absolute memry-file URL from that vault too', async () => {
    const ref = toMemryFileUrl(path.join(vaultA, 'attachments/src-note/k3f9x2-photo.png'))
    const result = await adoptPastedAttachment({ noteId: 'dest-note', ref, source: source() })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(fs.readFileSync(resolveRef(vaultB, 'Deep/Folder/Target.md', result.ref), 'utf8')).toBe(
      'photo-bytes'
    )
  })

  it('reports a file that is gone from the source vault', async () => {
    fs.rmSync(path.join(vaultA, 'attachments'), { recursive: true })

    const result = await adoptPastedAttachment({
      noteId: 'dest-note',
      ref: COPIED_REF,
      source: source()
    })

    expect(result).toEqual({ ok: false, reason: 'source-missing' })
    expect(state.saved).toEqual([])
  })

  it('reads nothing from a folder that is not a known vault', async () => {
    state.knownVaults = [vaultB]

    const result = await adoptPastedAttachment({
      noteId: 'dest-note',
      ref: COPIED_REF,
      source: source()
    })

    expect(result).toEqual({ ok: false, reason: 'source-missing' })
    expect(fs.existsSync(path.join(vaultB, 'attachments'))).toBe(false)
  })

  it('refuses a ref that climbs out of the source vault', async () => {
    writeFile(root, 'secret.png', 'outside')

    const result = await adoptPastedAttachment({
      noteId: 'dest-note',
      ref: '../../../secret.png',
      source: source()
    })

    expect(result).toEqual({ ok: false, reason: 'source-missing' })
    expect(fs.existsSync(path.join(vaultB, 'attachments'))).toBe(false)
  })
})
