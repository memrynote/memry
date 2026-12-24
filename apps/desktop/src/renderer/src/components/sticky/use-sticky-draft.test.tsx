import { commands } from '../../../../generated/bindings'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { StickyDraft } from '@memry/contracts/sticky-api'
import { STICKY_SETTINGS_DEFAULTS } from '@memry/contracts/settings-schemas'
import { useStickyDraft } from './use-sticky-draft'

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))

vi.mock('@/services/sticky-service', () => ({
  get stickyService() {
    return sticky
  }
}))

type SaveInput = { id?: string; content: string; kind: StickyDraft['kind'] }

function draft(overrides: Partial<StickyDraft> = {}): StickyDraft {
  return {
    id: 'draft-1',
    content: 'Buy oat milk',
    kind: 'note',
    createdAt: '2026-05-01T10:00:00.000Z',
    modifiedAt: '2026-05-01T10:00:00.000Z',
    ...overrides
  }
}

function stickyApi(session: { draftId: string | null }, drafts: StickyDraft[]) {
  return {
    getSession: vi.fn().mockResolvedValue(session),
    listDrafts: vi.fn().mockResolvedValue(drafts),
    saveDraft: vi.fn(async (input: SaveInput) =>
      draft({ id: input.id ?? 'draft-new', content: input.content, kind: input.kind })
    ),
    deleteDraft: vi.fn().mockResolvedValue(true),
    onFlushRequested: vi.fn(() => () => undefined),
    flushDone: vi.fn().mockResolvedValue(null),
    flushReady: vi.fn().mockResolvedValue(null)
  }
}

let sticky: ReturnType<typeof stickyApi>

/** Runs pending promise callbacks and the renders they cause. */
async function settle(): Promise<void> {
  await act(async () => {})
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms)
  })
}

async function renderDraft(
  session: { draftId: string | null } = { draftId: null },
  drafts: StickyDraft[] = []
) {
  sticky = stickyApi(session, drafts)
  vi.mocked(commands.settingsGetGroup).mockImplementation(async (group) =>
    group === 'sticky' ? { ...STICKY_SETTINGS_DEFAULTS } : null
  )
  const hook = renderHook(() => useStickyDraft())
  await settle()
  expect(hook.result.current.ready).toBe(true)
  return hook
}

describe('useStickyDraft', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('hands the id of a create still in flight to the next save, so one draft is created', async () => {
    const { result } = await renderDraft()
    let finishCreate: (saved: StickyDraft) => void = () => undefined
    sticky.saveDraft.mockImplementationOnce(
      () => new Promise<StickyDraft>((resolve) => (finishCreate = resolve))
    )

    act(() => result.current.setContent('Buy'))
    await advance(400)
    expect(sticky.saveDraft).toHaveBeenCalledTimes(1)
    expect(sticky.saveDraft.mock.calls[0][0]).toEqual({
      id: undefined,
      content: 'Buy',
      kind: 'note'
    })

    act(() => result.current.setContent('Buy oat milk'))
    await advance(400)
    expect(sticky.saveDraft).toHaveBeenCalledTimes(1)

    await act(async () => finishCreate(draft({ id: 'draft-created', content: 'Buy' })))
    await settle()

    expect(sticky.saveDraft).toHaveBeenCalledTimes(2)
    expect(sticky.saveDraft.mock.calls[1][0]).toEqual({
      id: 'draft-created',
      content: 'Buy oat milk',
      kind: 'note'
    })
    expect(result.current.draftId).toBe('draft-created')
    expect(result.current.saveStatus).toBe('saved')
  })

  it('writes once, with the last text, after typing pauses for 400 ms', async () => {
    const { result } = await renderDraft()

    for (const text of ['B', 'Bu', 'Buy', 'Buy ', 'Buy o']) {
      act(() => result.current.setContent(text))
      await advance(100)
    }
    await advance(299)
    expect(sticky.saveDraft).not.toHaveBeenCalled()

    await advance(1)
    expect(sticky.saveDraft).toHaveBeenCalledTimes(1)
    expect(sticky.saveDraft).toHaveBeenCalledWith({ id: undefined, content: 'Buy o', kind: 'note' })
  })

  it('shows a failed save and retries on the next keystroke without losing text', async () => {
    const { result } = await renderDraft()
    sticky.saveDraft.mockRejectedValueOnce(new Error('disk full'))

    act(() => result.current.setContent('Buy oat'))
    await advance(400)
    expect(result.current.saveStatus).toBe('failed')
    expect(result.current.draftId).toBeNull()

    act(() => result.current.setContent('Buy oat milk'))
    await advance(400)

    expect(sticky.saveDraft).toHaveBeenCalledTimes(2)
    expect(sticky.saveDraft.mock.calls[1][0]).toEqual({
      id: undefined,
      content: 'Buy oat milk',
      kind: 'note'
    })
    expect(result.current.saveStatus).toBe('saved')
    expect(result.current.draftId).toBe('draft-new')
  })

  it('a kind change on an emptied sticky neither saves nor delays deleting the draft', async () => {
    const { result } = await renderDraft({ draftId: 'draft-1' }, [draft()])
    expect(result.current.content).toBe('Buy oat milk')

    act(() => result.current.setContent(''))
    await advance(300)
    act(() => result.current.setKind('task'))
    await advance(100)

    expect(sticky.deleteDraft).toHaveBeenCalledTimes(1)
    expect(sticky.deleteDraft).toHaveBeenCalledWith('draft-1')
    expect(result.current.draftId).toBeNull()

    await advance(1000)
    expect(sticky.saveDraft).not.toHaveBeenCalled()
    expect(sticky.deleteDraft).toHaveBeenCalledTimes(1)
    expect(result.current.kind).toBe('task')
  })
})
