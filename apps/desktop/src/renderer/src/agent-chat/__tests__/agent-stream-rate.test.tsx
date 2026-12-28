import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AgentEvent, Conversation, Message } from '@memry/contracts/ipc-agent'

// #3545 Performance: "2000 deltas in a turn produce at most 125 renderer updates
// per second per window". The deltas reach the provider over this window's
// stream channel, one per token as main sends them, and the provider commits
// them once per animation frame. Time is a simulated display clock: deltas
// arrive evenly over the turn and frames fire at the display's refresh rate.

// A stable `t`: the provider's bootstrap effect depends on it.
const t = (key: string) => key

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t })
}))

const service = vi.hoisted(() => ({ current: null as unknown }))

vi.mock('@/services/agent-service', () => ({
  get agentService() {
    return service.current
  }
}))

import { AgentProvider, useAgentActions, useAgentMessages, useAgentMeta } from '../agent-context'

const DELTAS = 2000
const TURN_MS = 2000
const BUDGET_PER_SECOND = 125
const WINDOW_MS = 16

const conversation: Conversation = {
  id: 'conversation-1',
  vaultId: 'vault-1',
  title: 'Planning',
  backend: 'claude_cli',
  backendModel: null,
  trustList: [],
  pinned: false,
  vectorClock: {},
  fieldClocks: {},
  createdAt: 100,
  updatedAt: 100,
  deletedAt: null,
  lastSyncedAt: null
}

const message: Message = {
  id: 'message-1',
  conversationId: conversation.id,
  role: 'assistant',
  content: { role: 'assistant', data: { text: '' } },
  toolCallId: null,
  attachments: [],
  status: 'streaming',
  vectorClock: {},
  createdAt: 100,
  updatedAt: 100,
  deletedAt: null
}

function wrapper({ children }: { children: ReactNode }) {
  return <AgentProvider>{children}</AgentProvider>
}

describe('agent stream update rate', () => {
  let frames: Array<() => void>
  let setStreamTarget: ReturnType<typeof vi.fn>

  beforeEach(() => {
    frames = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(() => callback(0))
      return frames.length
    })
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => {
      frames[handle - 1] = () => {}
    })
    setStreamTarget = vi.fn().mockResolvedValue({ ok: true })
    service.current = {
      listConversations: vi.fn().mockResolvedValue([conversation]),
      loadConversation: vi.fn(async () => ({ conversation, messages: [structuredClone(message)] })),
      getBackendStatuses: vi.fn().mockResolvedValue({}),
      getDisclosureState: vi.fn().mockResolvedValue({ accepted: true }),
      getWindowId: vi.fn().mockResolvedValue({ windowId: 'window-1' }),
      setStreamTarget,
      onEvent: vi.fn(() => () => {}),
      onConversationsChanged: vi.fn(() => () => {})
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  async function mountStreamingConversation() {
    const renders = { count: 0 }
    const { result } = renderHook(
      () => {
        renders.count += 1
        return {
          actions: useAgentActions(),
          meta: useAgentMeta(),
          messagesByConversation: useAgentMessages()
        }
      },
      { wrapper }
    )
    await waitFor(() => expect(result.current.meta.sourceWindowId).toBe('window-1'))
    await act(async () => {
      await result.current.actions.loadConversation(conversation.id)
    })
    await waitFor(() =>
      expect(setStreamTarget).toHaveBeenLastCalledWith(
        { conversationId: conversation.id },
        expect.any(Function)
      )
    )
    const onStream = setStreamTarget.mock.lastCall?.[1] as (event: AgentEvent) => void
    return { renders, result, onStream }
  }

  // Plays `arrivals` (stream events at their ms of turn time) against a display of `hz` and
  // returns the streamed text and the commits per second of turn time.
  async function play(hz: number, arrivals: Array<{ at: number; text: string }>) {
    const { renders, result, onStream } = await mountStreamingConversation()
    const frameMs = 1000 / hz
    const perSecond: number[] = []
    // Counts the commits `run` makes in the second that `at` (ms) falls in.
    const timed = (at: number, run: () => void): void => {
      const before = renders.count
      act(run)
      const second = Math.floor(at / 1000)
      perSecond[second] = (perSecond[second] ?? 0) + renders.count - before
    }
    let next = 0

    for (let frame = 1; next < arrivals.length || frames.length > 0; frame++) {
      const frameAt = frame * frameMs
      // One act per event, so a provider that dispatched per event would render per event
      // instead of being batched by the test.
      while (next < arrivals.length && arrivals[next].at < frameAt) {
        const event: AgentEvent = {
          kind: 'assistant_text_delta',
          conversationId: conversation.id,
          messageId: message.id,
          text: arrivals[next].text
        }
        timed(arrivals[next].at, () => onStream(event))
        next += 1
      }
      // A frame counts in the second its interval starts in.
      timed((frame - 1) * frameMs, () => {
        for (const run of frames.splice(0, frames.length)) run()
      })
    }

    const streamed = result.current.messagesByConversation[conversation.id]?.find(
      (candidate) => candidate.id === message.id
    )
    const text = streamed?.content.role === 'assistant' ? streamed.content.data.text : null
    return { text, perSecond }
  }

  function expectWithinBudget(perSecond: number[]): void {
    expect(perSecond).toHaveLength(TURN_MS / 1000)
    for (const updates of perSecond) {
      expect(updates).toBeGreaterThan(0)
      expect(updates).toBeLessThanOrEqual(BUDGET_PER_SECOND)
    }
  }

  const tokens = Array.from({ length: DELTAS }, (_, index) => `t${index} `)
  const deltaMs = TURN_MS / DELTAS

  it.each([60, 120])(
    'commits %i Hz worth of updates at most, within the budget, without dropping a token',
    async (hz) => {
      const perToken = tokens.map((text, index) => ({ at: index * deltaMs, text }))
      const { text, perSecond } = await play(hz, perToken)
      // A boolean, so a mismatch does not print 2000 tokens twice.
      expect(text === tokens.join('')).toBe(true)
      expectWithinBudget(perSecond)
    }
  )

  // Main coalesces a turn's deltas into at most one event per 16 ms window
  // (`crates/memry-desktop/src/agent/chat/coalesce.rs`), so a display faster than
  // 125 Hz still hears at most 63 events a second and commits at most once per event.
  it.each([60, 120, 144, 240])(
    'stays within the budget at %i Hz on the deltas main coalesces per 16 ms',
    async (hz) => {
      const coalesced: Array<{ at: number; text: string }> = []
      for (const [index, token] of tokens.entries()) {
        // The first delta goes out at once, later ones at the close of their 16 ms window,
        // and the turn's end sends the last window with the last delta.
        const window = Math.ceil((index * deltaMs) / WINDOW_MS) * WINDOW_MS
        const at = Math.min(window, (DELTAS - 1) * deltaMs)
        const last = coalesced.at(-1)
        if (last?.at === at) last.text += token
        else coalesced.push({ at, text: token })
      }
      const { text, perSecond } = await play(hz, coalesced)
      expect(text === tokens.join('')).toBe(true)
      expectWithinBudget(perSecond)
    }
  )
})
