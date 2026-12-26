import { render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { describe, expect, it, vi } from 'vitest'
import { createRendererI18n } from '@memry/i18n/renderer'
import type { NoteWithProperties } from '@memry/contracts/folder-view-api'
import { FolderListView } from './folder-list-view'

vi.mock('@/hooks/use-tab-scroll-restore', () => ({
  useTabScrollRestore: () => undefined
}))

const untitled: NoteWithProperties = {
  id: 'blank',
  path: 'Work/blank.md',
  title: '',
  emoji: null,
  folder: 'Work',
  tags: [],
  created: '2026-01-01T00:00:00.000Z',
  modified: '2026-01-01T00:00:00.000Z',
  wordCount: 0,
  properties: {}
}

describe('FolderListView untitled fallback', () => {
  it('shows the untitled label in the active locale', async () => {
    const i18n = await createRendererI18n({ locale: 'tr' })
    render(
      <I18nextProvider i18n={i18n}>
        <FolderListView notes={[untitled]} tagMetaMap={new Map()} onNoteOpen={vi.fn()} />
      </I18nextProvider>
    )

    expect(screen.getByText('Başlıksız')).toBeTruthy()
    expect(screen.queryByText('Untitled')).toBeNull()
  })
})
