import { describe, expect, it } from 'vitest'
import { BookmarkItemTypes, type BookmarkWithItem } from '@memry/contracts/bookmarks-api'
import { bookmarkIcon, bookmarkSidebarItem } from './bookmark-items'
import { Calendar, CheckSquare, File, FileText, Folder, Hash } from '@/lib/icons'

const UNTITLED = 'Untitled'

const bookmark = (overrides: Partial<BookmarkWithItem>): BookmarkWithItem => ({
  id: 'bm-1',
  itemType: BookmarkItemTypes.NOTE,
  itemId: 'item-1',
  position: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  itemTitle: 'Title',
  itemExists: true,
  ...overrides
})

describe('bookmarkSidebarItem', () => {
  it('opens a folder bookmark as a folder tab keyed by its encoded path, never as a note', () => {
    const item = bookmarkSidebarItem(
      bookmark({
        itemType: BookmarkItemTypes.FOLDER,
        itemId: 'Projects/Q&A',
        itemTitle: 'Q&A',
        itemMeta: { path: 'notes/Projects/Q&A/index.md' }
      }),
      UNTITLED
    )

    expect(item).toMatchObject({
      type: 'folder',
      path: '/folder/Projects%2FQ%26A',
      entityId: 'Projects/Q&A',
      title: 'Q&A'
    })
  })

  it('opens a tag bookmark as a tag tab at /tags/<name>', () => {
    const item = bookmarkSidebarItem(
      bookmark({ itemType: BookmarkItemTypes.TAG, itemId: 'reading', itemTitle: 'reading' }),
      UNTITLED
    )

    expect(item).toMatchObject({ type: 'tag', path: '/tags/reading', entityId: 'reading' })
  })

  it.each([
    [BookmarkItemTypes.NOTE, 'note'],
    [BookmarkItemTypes.JOURNAL, 'journal'],
    [BookmarkItemTypes.TASK, 'tasks']
  ] as const)('opens a %s bookmark at its resolved item path', (itemType, tabType) => {
    const item = bookmarkSidebarItem(
      bookmark({ itemType, itemId: 'id-7', itemMeta: { path: '/resolved/id-7', emoji: '📌' } }),
      UNTITLED
    )

    expect(item).toEqual({
      type: tabType,
      title: 'Title',
      emoji: '📌',
      path: '/resolved/id-7',
      entityId: 'id-7'
    })
  })

  it.each([BookmarkItemTypes.NOTE, BookmarkItemTypes.JOURNAL, BookmarkItemTypes.TASK])(
    'falls back to /<type>/<id> for a %s bookmark with no resolved path',
    (itemType) => {
      const withoutMeta = bookmarkSidebarItem(bookmark({ itemType, itemId: 'id-7' }), UNTITLED)
      const emptyPath = bookmarkSidebarItem(
        bookmark({ itemType, itemId: 'id-7', itemMeta: { path: '' } }),
        UNTITLED
      )

      expect(withoutMeta.path).toBe(`/${itemType}/id-7`)
      expect(emptyPath.path).toBe(`/${itemType}/id-7`)
    }
  )

  it('opens a bookmark of an unmapped type as a note tab', () => {
    const image = bookmarkSidebarItem(
      bookmark({ itemType: BookmarkItemTypes.IMAGE, itemId: 'img-1' }),
      UNTITLED
    )
    const unknown = bookmarkSidebarItem(
      bookmark({ itemType: 'from-a-newer-build', itemId: 'x-1' }),
      UNTITLED
    )

    expect(image).toMatchObject({ type: 'note', path: '/image/img-1' })
    expect(unknown).toMatchObject({ type: 'note', path: '/from-a-newer-build/x-1' })
  })

  it('shows the untitled label when the item has no title', () => {
    expect(bookmarkSidebarItem(bookmark({ itemTitle: null }), UNTITLED).title).toBe(UNTITLED)
    expect(bookmarkSidebarItem(bookmark({ itemTitle: '' }), UNTITLED).title).toBe(UNTITLED)
  })
})

describe('bookmarkIcon', () => {
  it('maps each known item type to its icon', () => {
    expect(bookmarkIcon(BookmarkItemTypes.NOTE)).toBe(FileText)
    expect(bookmarkIcon(BookmarkItemTypes.JOURNAL)).toBe(Calendar)
    expect(bookmarkIcon(BookmarkItemTypes.TASK)).toBe(CheckSquare)
    expect(bookmarkIcon(BookmarkItemTypes.FOLDER)).toBe(Folder)
    expect(bookmarkIcon(BookmarkItemTypes.TAG)).toBe(Hash)
  })

  it('falls back to the generic file icon for an unmapped type', () => {
    expect(bookmarkIcon(BookmarkItemTypes.PDF)).toBe(File)
    expect(bookmarkIcon('from-a-newer-build')).toBe(File)
  })
})
