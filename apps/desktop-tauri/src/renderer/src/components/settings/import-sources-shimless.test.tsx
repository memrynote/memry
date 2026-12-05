import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import type * as Bindings from '../../../../generated/bindings'
import { installPortedApi, type PortedApiHost } from '@/lib/ported-api'
import { useImportRun } from '@/hooks/use-import-run'
import { onenoteService } from '@/services/import-sources-service'
import { AppleNotesFolderPanel } from './apple-notes-folder-panel'
import { AppleNotesPasswordField } from './apple-notes-password-field'
import { OneNoteImportPanel } from './onenote-import-panel'

// The import dialog's Apple Notes and OneNote panels and its preview run on the generated
// bindings alone: `window.api` holds only the ported domains, with no not-ported shim below
// them, and each command answers as `commands/import_sources.rs` and `import_preview` do:
// Apple Notes scans the picked library, OneNote reports itself not configured.
const commands = vi.hoisted(() => ({
  importAppleNotesFolders: vi.fn(),
  importAppleNotesCheckUnlock: vi.fn(),
  importOnenoteStatus: vi.fn(),
  importOnenoteConnect: vi.fn(),
  importOnenoteDisconnect: vi.fn(),
  importOnenoteNotebooks: vi.fn(),
  importPreview: vi.fn()
}))

vi.mock('../../../../generated/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof Bindings>()
  return { ...actual, commands: { ...actual.commands, ...commands } }
})

const NOT_FOUND =
  'Apple Notes database not found at /missing/NoteStore.sqlite. Open the Notes app once to ' +
  'create it, or select the \u201cgroup.com.apple.notes\u201d folder.'
const ONENOTE_NOT_CONFIGURED = 'OneNote import is not configured (missing ONENOTE_CLIENT_ID).'
const SOURCE = '/Users/k/Library/Group Containers/group.com.apple.notes'

/** A `CommandError` as the IPC rejects with it. */
const refusal = (code: string, message: string) => ({ kind: 'invalid', code, message })

describe('import dialog panels without the not-ported shim', () => {
  let i18n: I18nInstance

  beforeAll(async () => {
    i18n = await createRendererI18n({ locale: 'en' })
  })

  beforeEach(() => {
    const host: PortedApiHost = {}
    installPortedApi(host)
    ;(window as unknown as { api: unknown }).api = host.api
    commands.importOnenoteStatus.mockResolvedValue({
      configured: false,
      connected: false,
      account: null
    })
    commands.importOnenoteConnect.mockRejectedValue(
      refusal('onenote_not_configured', ONENOTE_NOT_CONFIGURED)
    )
    commands.importOnenoteNotebooks.mockRejectedValue(
      refusal('onenote_not_configured', ONENOTE_NOT_CONFIGURED)
    )
    commands.importOnenoteDisconnect.mockResolvedValue(null)
    commands.importAppleNotesFolders.mockResolvedValue({
      accounts: [
        {
          id: 'ACCT-UUID',
          name: 'iCloud',
          folders: [
            {
              id: 'WORK-UUID',
              title: 'Work',
              noteCount: 4,
              totalNoteCount: 5,
              children: [
                {
                  id: 'CLIENTS-UUID',
                  title: 'Clients',
                  noteCount: 1,
                  totalNoteCount: 1,
                  children: []
                }
              ]
            }
          ]
        }
      ],
      unfiledNoteCount: 1,
      lockedNoteCount: 2
    })
    commands.importAppleNotesCheckUnlock.mockResolvedValue({ unlocked: 1, total: 2 })
  })

  const inI18n = (node: React.ReactNode) =>
    render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>)

  it('OneNote opens not configured, and sign-in shows Electron’s sentence', async () => {
    const states: { ready: boolean }[] = []
    inI18n(<OneNoteImportPanel disabled={false} onStateChange={(state) => states.push(state)} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Microsoft' }))

    expect(await screen.findByText(ONENOTE_NOT_CONFIGURED)).toBeInTheDocument()
    expect(commands.importOnenoteStatus).toHaveBeenCalledTimes(1)
    expect(commands.importOnenoteConnect).toHaveBeenCalledTimes(1)
    expect(commands.importOnenoteNotebooks).not.toHaveBeenCalled()
    expect(states.every((state) => !state.ready)).toBe(true)
  })

  it('OneNote services answer in Electron’s envelopes', async () => {
    await expect(onenoteService.notebooks()).resolves.toEqual({
      success: false,
      error: ONENOTE_NOT_CONFIGURED
    })
    await expect(onenoteService.disconnect()).resolves.toEqual({ success: true })
  })

  it('Apple Notes shows the picked library’s folder tree', async () => {
    inI18n(<AppleNotesFolderPanel sourcePath={SOURCE} disabled={false} onStateChange={() => {}} />)

    expect(await screen.findByText('Work')).toBeInTheDocument()
    expect(screen.getByText('Clients')).toBeInTheDocument()
    expect(commands.importAppleNotesFolders).toHaveBeenCalledWith({ sourcePath: SOURCE })
  })

  it('Apple Notes shows the scan’s sentence when the library cannot be read', async () => {
    commands.importAppleNotesFolders.mockRejectedValue(
      refusal('apple_notes_read_failed', NOT_FOUND)
    )
    inI18n(<AppleNotesFolderPanel sourcePath={SOURCE} disabled={false} onStateChange={() => {}} />)

    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument()
  })

  it('the Notes password check reports how many locked notes it opens', async () => {
    const onPasswordChange = vi.fn()
    inI18n(
      <AppleNotesPasswordField
        sourcePath={SOURCE}
        lockedNoteCount={2}
        disabled={false}
        onPasswordChange={onPasswordChange}
      />
    )

    fireEvent.change(screen.getByLabelText('Notes password'), { target: { value: 'hunter2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Check' }))

    expect(await screen.findByText(/Unlocks 1 of 2 locked notes/)).toBeInTheDocument()
    expect(commands.importAppleNotesCheckUnlock).toHaveBeenCalledWith({
      sourcePath: SOURCE,
      password: 'hunter2'
    })
    expect(onPasswordChange).toHaveBeenCalledWith('hunter2')
  })

  it('a preview runs over import_preview and shows its groups', async () => {
    const preview = {
      groups: [{ label: 'books.csv', counts: [{ labelKey: 'import.stats.notes', value: 2 }] }]
    }
    commands.importPreview.mockResolvedValue(preview)
    const { result } = renderHook(() => useImportRun())

    await act(() => result.current.runPreview('csv', ['/picked/books.csv']))

    expect(result.current.preview).toEqual(preview)
    expect(result.current.error).toBeNull()
    expect(commands.importPreview).toHaveBeenCalledWith({
      importId: result.current.importId,
      importerId: 'csv',
      sourcePaths: ['/picked/books.csv'],
      options: null
    })
  })

  it('a refused preview shows the command’s sentence', async () => {
    commands.importPreview.mockRejectedValue(
      refusal('import_failed', 'Importer "markdown" has no preview')
    )
    const { result } = renderHook(() => useImportRun())

    await act(() => result.current.runPreview('markdown', ['/picked/note.md']))

    expect(result.current.preview).toBeNull()
    expect(result.current.error).toBe('Importer "markdown" has no preview')
  })
})
