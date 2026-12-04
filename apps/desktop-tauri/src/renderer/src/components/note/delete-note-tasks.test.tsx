import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@tests/utils/render'
import type { NoteListItem } from '@/hooks/use-notes-query'
import { installPortedApi, type PortedApiHost } from '@/lib/ported-api'
import { commands } from '../../../../generated/bindings'
import { NoteTreeDeleteDialog } from '../note-tree-dialogs'

const note = { id: 'n1', path: 'Groceries.md', title: 'Groceries' } as NoteListItem
const host = window as unknown as PortedApiHost

// A release build without the not-ported shim: `window.api` is the ported domains alone, so a
// call that still went to `window.api.notes` would fail and the dialog would show no choice.
describe('the delete dialog without the not-ported shim', () => {
  let shimmed: unknown

  beforeEach(() => {
    shimmed = host.api
    const bare: PortedApiHost = {}
    installPortedApi(bare)
    host.api = bare.api
  })

  afterEach(() => {
    host.api = shimmed
    vi.restoreAllMocks()
  })

  it('offers the tasks the notes carry, read through notes_get_carried_tasks', async () => {
    const carried = vi
      .spyOn(commands, 'notesGetCarriedTasks')
      .mockResolvedValue({ taskIds: ['t1', 't2'] })
    const onConfirm = vi.fn()
    renderWithProviders(
      <NoteTreeDeleteDialog
        open
        onOpenChange={vi.fn()}
        notesToDelete={[note]}
        foldersToDelete={['Archive']}
        isDeleting={false}
        onConfirm={onConfirm}
      />
    )

    await userEvent.click(await screen.findByText('Also delete the 2 tasks inside'))
    await userEvent.click(screen.getByRole('button', { name: 'Delete 2' }))
    expect(onConfirm).toHaveBeenCalledWith(['t1', 't2'])
    expect(carried).toHaveBeenCalledWith({ noteIds: ['n1'], folderPaths: ['Archive'] })
  })
})
