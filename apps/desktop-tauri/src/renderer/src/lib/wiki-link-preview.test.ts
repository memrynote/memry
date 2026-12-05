import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WikiLinkPreview } from '@/services/notes-service'
import { previewWikiLinkTarget } from './wiki-link-preview'

const mocks = vi.hoisted(() => ({ previewByTitle: vi.fn() }))

vi.mock('@/services/notes-service', () => ({
  notesService: { previewByTitle: mocks.previewByTitle }
}))

function previewOf(title: string): WikiLinkPreview {
  return {
    id: `note-${title}`,
    title,
    emoji: null,
    snippet: '',
    tags: [],
    createdAt: '2026-05-10T00:00:00.000Z',
    matchedName: null,
    path: `${title}.md`,
    cover: null,
    description: null,
    bodyText: null
  }
}

// The vault: the titles previewByTitle finds.
function vaultWith(...titles: string[]): void {
  mocks.previewByTitle.mockImplementation(async (title: string) =>
    titles.includes(title) ? previewOf(title) : null
  )
}

beforeEach(() => {
  mocks.previewByTitle.mockReset()
})

describe('previewWikiLinkTarget', () => {
  // The regression the split fixed: [[Note#Heading]] looked up "Note#Heading",
  // found nothing, and the hover card showed no preview.
  it('previews the note half of a heading link', async () => {
    vaultWith('Note')

    await expect(previewWikiLinkTarget('Note#Heading')).resolves.toEqual(previewOf('Note'))
    expect(mocks.previewByTitle.mock.calls).toEqual([['Note']])
  })

  // '#' is legal in a filename, so a title like "C# tips" still previews itself.
  it('falls back to the raw target when the note half names no note', async () => {
    vaultWith('C# tips')

    await expect(previewWikiLinkTarget('C# tips')).resolves.toEqual(previewOf('C# tips'))
    expect(mocks.previewByTitle.mock.calls).toEqual([['C'], ['C# tips']])
  })

  it('returns null when neither the note half nor the raw target exists', async () => {
    vaultWith()

    await expect(previewWikiLinkTarget('Missing#Heading')).resolves.toBeNull()
    expect(mocks.previewByTitle.mock.calls).toEqual([['Missing'], ['Missing#Heading']])
  })

  it('looks up a plain title once', async () => {
    vaultWith('Note')

    await expect(previewWikiLinkTarget('Note')).resolves.toEqual(previewOf('Note'))
    expect(mocks.previewByTitle.mock.calls).toEqual([['Note']])
  })

  // A same-note heading link has no note half to look up.
  it('looks up only the raw target when the note half is empty', async () => {
    vaultWith()

    await expect(previewWikiLinkTarget('#Heading')).resolves.toBeNull()
    expect(mocks.previewByTitle.mock.calls).toEqual([['#Heading']])
  })

  it('splits a non-ASCII title at the heading', async () => {
    vaultWith('Çalışma')

    await expect(previewWikiLinkTarget('Çalışma#Özet')).resolves.toEqual(previewOf('Çalışma'))
    expect(mocks.previewByTitle.mock.calls).toEqual([['Çalışma']])
  })
})
