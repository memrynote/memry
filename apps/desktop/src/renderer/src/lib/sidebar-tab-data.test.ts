import { describe, expect, it } from 'vitest'
import { canvasTabData, folderTabData, noteTabData } from './sidebar-tab-data'

// The renderer project's setup-dom initialises the real English i18n singleton,
// so the journal title below is the shipped string, not a mocked key.

const closedFlags = { isPinned: false, isModified: false, isPreview: false, isDeleted: false }

describe('noteTabData', () => {
  it('opens a journal entry as its day in the Journal, whatever its file type', () => {
    const tab = noteTabData({
      id: 'j-1',
      path: 'journal/2024-03-05.md',
      emoji: '📓',
      fileType: 'markdown',
      journalDate: '2024-03-05'
    })

    expect(tab).toEqual({
      type: 'journal',
      title: 'Journal',
      icon: 'book-open',
      path: '/journal',
      ...closedFlags,
      viewState: { date: '2024-03-05' }
    })
  })

  it('opens a markdown note in the note editor with its emoji', () => {
    const tab = noteTabData({
      id: 'n-1',
      path: 'Work/Plans.v2.md',
      emoji: '🚀',
      fileType: 'markdown'
    })

    expect(tab).toEqual({
      type: 'note',
      title: 'Plans.v2',
      icon: 'file-text',
      emoji: '🚀',
      path: '/notes/n-1',
      entityId: 'n-1',
      ...closedFlags
    })
  })

  it.each([undefined, null])('treats a missing file type (%s) as markdown', (fileType) => {
    const tab = noteTabData({ id: 'n-2', path: 'Inbox/Idea.md', emoji: '💡', fileType })

    expect(tab.type).toBe('note')
    expect(tab.path).toBe('/notes/n-2')
    expect(tab.icon).toBe('file-text')
    expect(tab.emoji).toBe('💡')
  })

  it.each([
    ['pdf', 'file-pdf'],
    ['image', 'file-image'],
    ['audio', 'file-audio'],
    ['video', 'file-video']
  ])(
    'opens file type %s in the file viewer, not the note editor, without an emoji',
    (fileType, icon) => {
      const tab = noteTabData({
        id: 'f-1',
        path: 'Attachments/Report.final.pdf',
        emoji: '📎',
        fileType
      })

      expect(tab).toEqual({
        type: 'file',
        title: 'Report.final',
        icon,
        emoji: undefined,
        path: '/file/f-1',
        entityId: 'f-1',
        ...closedFlags
      })
    }
  )

  it('routes an unknown file type to the file viewer', () => {
    const tab = noteTabData({ id: 'f-2', path: 'Docs/sheet.xlsx', emoji: '📊', fileType: 'xlsx' })

    expect(tab.type).toBe('file')
    expect(tab.path).toBe('/file/f-2')
    expect(tab.emoji).toBeUndefined()
  })
})

describe('folderTabData', () => {
  it('encodes the folder path into the route and titles it by its last segment', () => {
    const tab = folderTabData('Work/Q1 plans & ideas#1', '📁')

    expect(tab).toEqual({
      type: 'folder',
      title: 'Q1 plans & ideas#1',
      icon: 'folder',
      emoji: '📁',
      path: '/folder/Work%2FQ1%20plans%20%26%20ideas%231',
      entityId: 'Work/Q1 plans & ideas#1',
      ...closedFlags
    })
  })

  it.each([undefined, null])('leaves the emoji unset when the folder has no icon (%s)', (icon) => {
    expect(folderTabData('Archive', icon).emoji).toBeUndefined()
  })

  it('falls back to "Folder" when the path has no last segment', () => {
    expect(folderTabData('').title).toBe('Folder')
  })
})

describe('canvasTabData', () => {
  it('opens the canvas by id under its own title', () => {
    expect(canvasTabData({ id: 'c-1', title: 'Roadmap' }, 'Untitled')).toEqual({
      type: 'canvas',
      title: 'Roadmap',
      icon: 'pen-tool',
      path: '/canvas/c-1',
      entityId: 'c-1',
      ...closedFlags
    })
  })

  it.each([undefined, null, ''])('falls back to the untitled label for title %j', (title) => {
    expect(canvasTabData({ id: 'c-2', title }, 'Untitled canvas').title).toBe('Untitled canvas')
  })
})
