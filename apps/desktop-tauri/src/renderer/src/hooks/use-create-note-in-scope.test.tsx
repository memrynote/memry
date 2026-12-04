import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { ViewScope } from '@memry/contracts/folder-view-api'
import { isNewNoteTitlePending } from '@/lib/new-note-title'
import { useCreateNoteInScope } from './use-create-note-in-scope'

const mocks = vi.hoisted(() => ({ create: vi.fn(), openPage: vi.fn() }))

vi.mock('@/hooks/use-notes-query', () => ({
  useNoteMutations: () => ({ createNote: { mutateAsync: mocks.create } })
}))
vi.mock('@/hooks/use-open-target', () => ({ useOpenPage: () => ({ openPage: mocks.openPage }) }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

async function runCreate(scope: ViewScope): Promise<void> {
  const { result } = renderHook(() => useCreateNoteInScope(scope))
  await act(() => result.current())
}

describe('useCreateNoteInScope', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.create.mockResolvedValue({ success: true, note: { id: 'note-1', title: 'New note' } })
  })

  it.each<[string, ViewScope, Record<string, unknown>]>([
    ['in the folder', { kind: 'folder', path: 'Projects' }, { folder: 'Projects' }],
    ['with the tag', { kind: 'tag', tag: 'reading' }, { tags: ['reading'] }]
  ])(
    'creates the note %s, opens it with its title ready for typing',
    async (_label, scope, placed) => {
      await runCreate(scope)

      expect(mocks.create).toHaveBeenCalledWith({ title: 'New note', ...placed })
      expect(isNewNoteTitlePending('note-1')).toBe(true)
      expect(mocks.openPage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'note', path: '/notes/note-1', entityId: 'note-1' })
      )
      expect(toast.error).not.toHaveBeenCalled()
    }
  )

  it('shows the error when the create answers with a failure, and opens nothing', async () => {
    mocks.create.mockResolvedValue({ success: false, error: 'Disk full', note: null })

    await runCreate({ kind: 'folder', path: 'Projects' })

    expect(toast.error).toHaveBeenCalledWith('Disk full')
    expect(mocks.openPage).not.toHaveBeenCalled()
  })

  it('shows "Failed to create note" when a failed create carries no message', async () => {
    mocks.create.mockResolvedValue({ success: false, note: null })

    await runCreate({ kind: 'tag', tag: 'reading' })

    expect(toast.error).toHaveBeenCalledWith('Failed to create note')
    expect(mocks.openPage).not.toHaveBeenCalled()
  })

  it('shows the error when the create throws', async () => {
    mocks.create.mockRejectedValue(new Error('Vault is locked'))

    await runCreate({ kind: 'folder', path: '' })

    expect(toast.error).toHaveBeenCalledWith('Vault is locked')
    expect(mocks.openPage).not.toHaveBeenCalled()
  })
})
