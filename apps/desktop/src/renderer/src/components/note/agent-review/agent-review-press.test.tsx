import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { AgentReviewSurface } from './agent-review-surface'
import type { AgentBodyReview } from './use-agent-body-review'

vi.mock('@memry/i18n/renderer', () => ({ useT: () => ({ t: (key: string) => key }) }))

// Both draw the note body on BlockNote; the bar under test does not depend on them.
vi.mock('./agent-diff-body', () => ({ AgentDiffBody: () => null }))
vi.mock('@/components/note/content-area', () => ({ ContentArea: () => null }))

// `submitting` stays false throughout, as when a decision settles (say a fast
// failure) before the bar re-renders disabled: nothing but the bar's own
// handlers stands between one press and a second decision.
function loadedReview(): AgentBodyReview {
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
    reject: vi.fn(async () => undefined)
  }
}

function barButton(key: 'accept' | 'reject'): HTMLElement {
  const region = screen.getByRole('region', { name: 'agentChat.inPageReview.barLabel' })
  return within(region).getByRole('button', { name: `agentChat.inPageReview.${key}` })
}

describe('AgentReviewSurface review bar press', () => {
  it.each(['accept', 'reject'] as const)('decides once per mouse press on %s', async (key) => {
    const user = userEvent.setup()
    const review = loadedReview()
    render(<AgentReviewSurface review={review} />)

    await user.click(barButton(key))

    expect(review[key]).toHaveBeenCalledTimes(1)
  })

  it.each(['accept', 'reject'] as const)('decides once per keyboard press on %s', async (key) => {
    const user = userEvent.setup()
    const review = loadedReview()
    render(<AgentReviewSurface review={review} />)

    barButton(key).focus()
    await user.keyboard('{Enter}')
    await user.keyboard(' ')

    expect(review[key]).toHaveBeenCalledTimes(2)
  })
})
