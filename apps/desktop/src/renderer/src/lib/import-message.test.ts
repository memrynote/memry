import { describe, it, expect, beforeAll } from 'vitest'
import { createRendererI18n } from '@memry/i18n/renderer'
import { formatImportMessage } from './import-message'

const statusCodes = [
  'status.scanningFiles',
  'status.scanningExport',
  'status.importingItem',
  'status.appleNotes.copyingDatabase',
  'status.bear.scanning',
  'status.csv.importing',
  'status.evernote.scanning',
  'status.html.scanning',
  'status.noteplan.scanning',
  'status.onenote.loadingNotebooks',
  'status.onenote.rateLimited',
  'status.onenote.downloadingAttachment',
  'status.raindrop.importing',
  'status.roam.reading',
  'status.ticktick.importing',
  'status.todoist.importing',
  'status.readwise.fetching'
]
describe('formatImportMessage — importer status lines', () => {
  beforeAll(async () => {
    // `createRendererI18n` uses `initReactI18next`, which registers the
    // instance globally — that is the instance `getI18n()` inside
    // `formatImportMessage` resolves to.
    await createRendererI18n({ locale: 'en' })
  })

  it.each(statusCodes)('resolves %s through the real English locale', (code) => {
    const text = formatImportMessage({
      code,
      message: '__MISSING__',
      params: { title: 'Meeting notes', name: 'report.pdf' }
    })
    expect(text).not.toBe('__MISSING__')
    expect(text.length).toBeGreaterThan(0)
    expect(text).not.toContain('import.status.')
    expect(text).not.toMatch(/\{\w+\}/)
  })

  it.each([
    ['status.importingItem', 'Importing Meeting notes'],
    ['status.onenote.downloadingAttachment', 'Downloading attachment report.pdf']
  ])('interpolates %s', (code, expected) => {
    expect(
      formatImportMessage({
        code,
        message: '__MISSING__',
        params: { title: 'Meeting notes', name: 'report.pdf' }
      })
    ).toBe(expected)
  })

  it('renders a plain-string status verbatim (payload from an older build)', () => {
    expect(formatImportMessage('Scanning files…')).toBe('Scanning files…')
    expect(formatImportMessage('')).toBe('')
  })

  it('falls back to the English message for a code this build does not know', () => {
    expect(formatImportMessage({ code: 'status.notAThing', message: 'Doing something…' })).toBe(
      'Doing something…'
    )
  })
})
