/**
 * Picking a note in the rail links it to the project, then pins it. Once the
 * link has landed the hub must refresh, even when the pin fails, or the note
 * that is now linked stays missing until something else refreshes the hub.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import type { ReactNode } from 'react'
import { createRendererI18n } from '@memry/i18n/renderer'
import type { LinkedNote } from '@/types'
import { RailOverview } from './rail-overview'

const mocks = vi.hoisted(() => ({
  linkProjectItem: vi.fn(),
  setProjectLinkPinned: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('@/services/tasks-service', () => ({
  tasksService: {
    linkProjectItem: (...args: unknown[]) => mocks.linkProjectItem(...args),
    setProjectLinkPinned: (...args: unknown[]) => mocks.setProjectLinkPinned(...args)
  }
}))

vi.mock('sonner', () => ({
  toast: { error: (...args: unknown[]) => mocks.toastError(...args) }
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))

vi.mock('@/components/tasks/projects/project-overview-note', () => ({
  ProjectOverviewNote: () => null
}))

// The picker's own search is out of scope: a button hands the rail one picked note.
const picked: LinkedNote = { id: 'note-1', title: 'Spec', type: 'note' }
vi.mock('@/components/filing/link-search', () => ({
  LinkSearch: ({ onLinkedNotesChange }: { onLinkedNotesChange: (notes: LinkedNote[]) => void }) => (
    <button type="button" onClick={() => onLinkedNotesChange([picked])}>
      pick note
    </button>
  )
}))

let i18nEn: I18nInstance

beforeAll(async () => {
  i18nEn = await createRendererI18n({ locale: 'en' })
})

beforeEach(() => {
  vi.clearAllMocks()
})

async function pickNote(onChanged: () => void): Promise<void> {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <I18nextProvider i18n={i18nEn}>{children}</I18nextProvider>
  )
  render(
    <RailOverview
      projectId="project-1"
      homeNoteId={null}
      onHomeNoteChange={vi.fn()}
      pinnedNotes={[]}
      onOpenNote={vi.fn()}
      onNoteIconChange={vi.fn()}
      onChanged={onChanged}
    />,
    { wrapper: Wrapper }
  )
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Add note' }))
  await user.click(screen.getByRole('button', { name: 'pick note' }))
}

describe('RailOverview note pick', () => {
  it('links then pins the picked note and refreshes once', async () => {
    mocks.linkProjectItem.mockResolvedValue({ success: true })
    mocks.setProjectLinkPinned.mockResolvedValue({ success: true })
    const onChanged = vi.fn()

    await pickNote(onChanged)

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(mocks.linkProjectItem).toHaveBeenCalledWith({
      projectId: 'project-1',
      itemType: 'note',
      itemId: 'note-1'
    })
    expect(mocks.setProjectLinkPinned).toHaveBeenCalledWith({
      projectId: 'project-1',
      itemId: 'note-1',
      pinned: true
    })
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('refreshes the hub when the link lands but the pin fails', async () => {
    mocks.linkProjectItem.mockResolvedValue({ success: true })
    mocks.setProjectLinkPinned.mockResolvedValue({ success: false, error: 'pin refused' })
    const onChanged = vi.fn()

    await pickNote(onChanged)

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1))
    expect(mocks.toastError).toHaveBeenCalledWith('pin refused')
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('does not refresh when the link itself fails', async () => {
    mocks.linkProjectItem.mockResolvedValue({ success: false, error: 'link refused' })
    const onChanged = vi.fn()

    await pickNote(onChanged)

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('link refused'))
    expect(mocks.setProjectLinkPinned).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
  })
})
