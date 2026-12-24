import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { AgentReviewSurface } from './agent-review-surface'
import type { AgentBodyReview } from './use-agent-body-review'

vi.mock('@memry/i18n/renderer', () => ({ useT: () => ({ t: (key: string) => key }) }))

// Both draw the note body on BlockNote; the bar under test does not depend on them.
vi.mock('./agent-diff-body', () => ({ AgentDiffBody: () => null }))
vi.mock('@/components/note/content-area', () => ({ ContentArea: () => null }))

function reviewWith(state: Partial<AgentBodyReview>): AgentBodyReview {
  return {
    pending: {
      kind: 'tool_call_pending_approval',
      conversationId: 'conversation-1',
      toolCallId: 'gate-1',
      name: 'vault_update_note',
      args: { id: 'note-1', mode: 'append', content_markdown: 'Added' },
      requiresDiff: true,
      previewKind: 'body',
      canAlwaysAllow: true,
      reviewTarget: { kind: 'note', id: 'note-1' }
    },
    title: 'Weekly plan',
    current: 'Old',
    candidate: 'Old\nAdded',
    draft: null,
    mode: 'diff',
    draftEpoch: 0,
    baseChanged: false,
    error: null,
    submitting: false,
    changeCount: 1,
    flushDraftRef: { current: null },
    startEdit: vi.fn(),
    showDiff: vi.fn(),
    setDraft: vi.fn(),
    restartFromLatest: vi.fn(),
    keepDraft: vi.fn(),
    accept: vi.fn(async () => undefined),
    reject: vi.fn(async () => undefined),
    ...state
  }
}

function bar(): {
  accept: HTMLElement
  edit: HTMLElement
  reject: HTMLElement
} {
  const region = screen.getByRole('region', { name: 'agentChat.inPageReview.barLabel' })
  const button = (key: string): HTMLElement =>
    within(region).getByRole('button', { name: `agentChat.inPageReview.${key}` })
  return { accept: button('accept'), edit: button('edit'), reject: button('reject') }
}

describe('AgentReviewSurface review bar', () => {
  it('settles a loaded preview from Accept or Reject', async () => {
    const user = userEvent.setup()
    const review = reviewWith({})
    render(<AgentReviewSurface review={review} />)

    const { accept, edit, reject } = bar()
    expect(accept).toBeEnabled()
    expect(edit).toBeEnabled()
    expect(reject).toBeEnabled()

    await user.click(accept)
    expect(review.accept).toHaveBeenCalled()
    await user.click(reject)
    expect(review.reject).toHaveBeenCalled()
  })

  it('offers no decision while one is in flight', () => {
    render(<AgentReviewSurface review={reviewWith({ submitting: true })} />)

    const { accept, edit, reject } = bar()
    expect(accept).toBeDisabled()
    expect(edit).toBeDisabled()
    expect(reject).toBeDisabled()
  })

  it('offers only Reject while the first preview loads', () => {
    render(<AgentReviewSurface review={reviewWith({ current: null, candidate: null })} />)

    const { accept, edit, reject } = bar()
    expect(accept).toBeDisabled()
    expect(edit).toBeDisabled()
    expect(reject).toBeEnabled()
  })

  // Pins Tauri's gate `submitting || !loaded`. Electron
  // (apps/desktop/.../agent-review-surface.tsx:193, `!loaded && !review.error`)
  // enables Accept here and approves a write the user never saw (#6288).
  it('offers only Reject when the first preview fails', async () => {
    const user = userEvent.setup()
    const review = reviewWith({ current: null, candidate: null, error: 'Note not found: note-1' })
    render(<AgentReviewSurface review={review} />)

    const { accept, edit, reject } = bar()
    expect(accept).toBeDisabled()
    expect(edit).toBeDisabled()
    expect(reject).toBeEnabled()
    expect(screen.getAllByText('Note not found: note-1').length).toBeGreaterThan(0)

    await user.click(reject)
    expect(review.reject).toHaveBeenCalled()
    expect(review.accept).not.toHaveBeenCalled()
  })
})
