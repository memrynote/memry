import { describe, expect, it } from 'vitest'

import type { OpenTargetTab } from '@/hooks/use-open-target'

import { MEMRY_TAB_DRAG_MIME, readTabDragData, setTabDragData } from './drag-mime'

// The two DataTransfer methods the helpers use, backed by a Map like a real
// drag's data store.
function fakeDataTransfer(entries: Record<string, string> = {}): DataTransfer {
  const store = new Map(Object.entries(entries))
  const transfer: Pick<DataTransfer, 'getData' | 'setData'> = {
    getData: (format) => store.get(format) ?? '',
    setData: (format, data) => {
      store.set(format, data)
    }
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the helpers under test only call getData and setData
  return transfer as DataTransfer
}

const noteTab: OpenTargetTab = {
  type: 'note',
  title: 'Ä — 日本語 📝',
  icon: 'file-text',
  path: 'C:\\vault\\Ä.md',
  entityId: 'note-1',
  isPinned: false,
  isModified: false,
  isPreview: false,
  isDeleted: false,
  viewState: { mode: 'source', expanded: ['a'] }
}

describe('readTabDragData', () => {
  it('round-trips a tab written by setTabDragData, extra fields included', () => {
    const transfer = fakeDataTransfer()
    setTabDragData(transfer, noteTab)
    expect(readTabDragData(transfer)).toEqual(noteTab)
  })

  it('returns null when the drag carries no tab payload', () => {
    expect(readTabDragData(fakeDataTransfer({ 'text/plain': 'hello' }))).toBeNull()
  })

  it.each([
    ['malformed JSON', '{"type":"note",'],
    ['JSON null', 'null'],
    ['an array', '["note","Title","/a.md"]'],
    ['a number', '42'],
    ['a string', '"note"'],
    ['an object without path', '{"type":"note","title":"T"}'],
    ['an object with a non-string title', '{"type":"note","title":7,"path":"/a.md"}'],
    ['an object without type', '{"title":"T","path":"/a.md"}']
  ])('returns null for %s', (_label, raw) => {
    const transfer = fakeDataTransfer({ [MEMRY_TAB_DRAG_MIME]: raw })
    expect(readTabDragData(transfer)).toBeNull()
  })
})
