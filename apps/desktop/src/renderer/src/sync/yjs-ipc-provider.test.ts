import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'

/**
 * A fake editor host behind the `crdt_*` commands, as `commands/editor.rs` answers them: the
 * open is framed (header length, JSON header, state, state vector) and binds the channel it was
 * given; an edit is the raw body with `{ noteId }` in the metadata. `refuse` makes the next edits
 * fail with a `CommandError` code.
 */
interface TestChannel {
  onmessage: (data: ArrayBuffer) => void
}

const host = vi.hoisted(() => ({
  doc: null as unknown as Y.Doc,
  channels: [] as TestChannel[],
  opens: [] as Array<Record<string, unknown>>,
  sent: [] as Array<{ command: string; update: Uint8Array; meta: unknown }>,
  closes: [] as string[],
  needsSeed: false,
  readOnly: null as string | null,
  refuse: null as string | null,
  /** How many more edits `refuse` refuses; null refuses every one. */
  refuseTimes: null as number | null,
  /** Edits wait on this before they land, so a test can hold one in flight. */
  gate: null as Promise<void> | null,
  openGate: null as Promise<void> | null,
  closeGate: null as Promise<void> | null,
  /** What reached the host, in order: `open` when an open is answered, `close` when one is sent. */
  calls: [] as string[],
  resetListeners: new Set<(event: { payload: null }) => void>(),
  readyListeners: new Set<(event: { payload: { vaultPath: string } }) => void>(),
  locksListeners: new Set<(event: { payload: { notes: string[]; folders: string[] } }) => void>()
}))

function frame(header: unknown, ...parts: Uint8Array[]): ArrayBuffer {
  const json = new TextEncoder().encode(JSON.stringify(header))
  const total = 4 + json.length + parts.reduce((sum, part) => sum + part.length, 0)
  const bytes = new Uint8Array(total)
  new DataView(bytes.buffer).setUint32(0, json.length, false)
  bytes.set(json, 4)
  let offset = 4 + json.length
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes.buffer
}

vi.mock('@tauri-apps/api/core', async () => {
  const Yjs = await import('yjs')
  return {
    Channel: class {
      constructor(public onmessage: (data: ArrayBuffer) => void = () => {}) {}
    },
    invoke: vi.fn(async (command: string, args: unknown, options?: { headers: never }) => {
      if (command === 'crdt_open_doc') {
        const input = args as Record<string, unknown>
        host.opens.push(input)
        host.channels.push(input.onUpdate as TestChannel)
        await host.openGate
        host.calls.push('open')
        const state = Yjs.encodeStateAsUpdate(host.doc)
        return frame(
          { needsSeed: host.needsSeed, stateLength: state.length, readOnly: host.readOnly },
          state,
          Yjs.encodeStateVector(host.doc)
        )
      }
      await host.gate
      const meta = JSON.parse(options?.headers['x-memry-meta'] ?? 'null') as unknown
      const update = args as Uint8Array
      host.sent.push({ command, update, meta })
      if (host.refuse && host.refuseTimes !== 0) {
        if (host.refuseTimes !== null) host.refuseTimes -= 1
        // oxlint-disable-next-line typescript/only-throw-error -- Tauri rejects a command with its serialized `CommandError`, a plain object
        throw { kind: 'invalid', code: host.refuse, message: host.refuse }
      }
      Yjs.applyUpdate(host.doc, update, 'window')
      host.calls.push('apply')
      return new ArrayBuffer(0)
    })
  }
})

vi.mock('../../../generated/bindings', () => ({
  commands: {
    crdtCloseDoc: async (noteId: string) => {
      host.calls.push('close')
      await host.closeGate
      host.closes.push(noteId)
      return null
    },
    crdtTypingSent: async (barrier: number) => {
      host.calls.push(`typing-sent ${barrier}`)
      return null
    }
  },
  // A fresh event object per read: each provider gets its own listener here, as it did before
  // subscribeToEvent shared one per event object (#7595). The tests drop the host's listeners
  // between tests, and a provider an earlier test left would otherwise hold the shared one.
  events: {
    get crdtProviderResetEvent() {
      return {
        listen: async (handler: (event: { payload: null }) => void) => {
          host.resetListeners.add(handler)
          return () => host.resetListeners.delete(handler)
        }
      }
    },
    get crdtProviderReadyEvent() {
      return {
        listen: async (handler: (event: { payload: { vaultPath: string } }) => void) => {
          host.readyListeners.add(handler)
          return () => host.readyListeners.delete(handler)
        }
      }
    },
    get vaultLocksChangedEvent() {
      return {
        listen: async (
          handler: (event: { payload: { notes: string[]; folders: string[] } }) => void
        ) => {
          host.locksListeners.add(handler)
          return () => host.locksListeners.delete(handler)
        }
      }
    }
  }
}))

const toast = vi.hoisted(() => ({ error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

const warn = vi.hoisted(() => vi.fn())
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() })
}))

import { flushAllPendingSaves, hasPendingSaves } from '@/lib/save-registry'
import { typingHoldOf } from './typing-hold'
import { DocNeedsSeedError, YjsIpcProvider } from './yjs-ipc-provider'

const NOTE = 'note-1'

async function settle(cycles = 30): Promise<void> {
  for (let i = 0; i < cycles; i += 1) await Promise.resolve()
}

function text(doc: Y.Doc): string {
  return doc.getText('t').toJSON()
}

function type(doc: Y.Doc, value: string): void {
  doc.getText('t').insert(doc.getText('t').length, value)
}

/** Another window's edit of the host document, as the host's channel frame carries it. */
function otherWindowFrame(value: string, origin = 0): ArrayBuffer {
  const before = Y.encodeStateVector(host.doc)
  type(host.doc, value)
  const update = Y.encodeStateAsUpdate(host.doc, before)
  const bytes = new Uint8Array(update.length + 1)
  bytes[0] = origin
  bytes.set(update, 1)
  return bytes.buffer
}

const lastChannel = (): TestChannel => host.channels[host.channels.length - 1]

const reset = (): void => host.resetListeners.forEach((listen) => listen({ payload: null }))
const ready = (vaultPath = '/vault'): void =>
  host.readyListeners.forEach((listen) => listen({ payload: { vaultPath } }))

/** The docs of the tests' providers; a hold one leaves on would hold up later flushes. */
const connectedDocs: Y.Doc[] = []

async function connected(config: Partial<ConstructorParameters<typeof YjsIpcProvider>[0]> = {}) {
  const doc = new Y.Doc()
  connectedDocs.push(doc)
  const provider = new YjsIpcProvider({ noteId: NOTE, doc, ...config })
  await provider.connect()
  return { doc, provider }
}

beforeEach(() => {
  host.doc = new Y.Doc()
  type(host.doc, 'stored')
  host.channels = []
  host.opens = []
  host.sent = []
  host.closes = []
  host.needsSeed = false
  host.readOnly = null
  host.refuse = null
  host.refuseTimes = null
  host.gate = null
  host.openGate = null
  host.closeGate = null
  host.calls = []
  host.resetListeners.clear()
  host.readyListeners.clear()
  host.locksListeners.clear()
})

function locksChanged(notes: string[], folders: string[] = []): void {
  for (const listener of host.locksListeners) listener({ payload: { notes, folders } })
}

afterEach(() => {
  for (const doc of connectedDocs.splice(0)) typingHoldOf(doc).release()
  vi.useRealTimers()
  vi.clearAllMocks()
})

/** Holds every edit the host gets until the returned function lets them land. */
function holdEdits(): () => void {
  let open!: () => void
  host.gate = new Promise((resolve) => (open = resolve))
  return open
}

describe('YjsIpcProvider.connect', () => {
  it('opens the note on a channel, takes its state and sends nothing it already has', async () => {
    const { doc, provider } = await connected({ vaultPath: '/vault' })

    expect(host.opens).toEqual([
      expect.objectContaining({ noteId: NOTE, vaultPath: '/vault', onUpdate: lastChannel() })
    ])
    expect(text(doc)).toBe('stored')
    expect(host.sent).toEqual([])
    expect(provider.isSynced).toBe(true)
    expect(provider.readOnly).toBeNull()
  })

  it('sends what the window held beyond the host as sync step 2', async () => {
    const doc = new Y.Doc()
    type(doc, 'offline ')
    const provider = new YjsIpcProvider({ noteId: NOTE, doc })
    await provider.connect()

    expect(host.sent.map((sent) => sent.command)).toEqual(['crdt_sync_step_2'])
    expect(host.sent[0].meta).toEqual({ noteId: NOTE })
    expect(text(host.doc)).toBe(text(doc))
  })

  it('refuses to bind a document the host did not seed, so the editor keeps the file', async () => {
    host.doc = new Y.Doc()
    host.needsSeed = true
    const provider = new YjsIpcProvider({ noteId: NOTE, doc: new Y.Doc() })

    await expect(provider.connect()).rejects.toBeInstanceOf(DocNeedsSeedError)
  })
})

describe('YjsIpcProvider updates', () => {
  it('applies a frame of any origin as remote and never sends it back', async () => {
    const { doc } = await connected()

    lastChannel().onmessage(otherWindowFrame(' from side', 0))
    lastChannel().onmessage(otherWindowFrame(' from disk', 2))
    await settle()

    expect(text(doc)).toBe('stored from side from disk')
    expect(host.sent).toEqual([])
  })

  it("applies an outside edit's frame as the hold's feed, so the editors keep their selection", async () => {
    const { doc } = await connected()
    const fed: boolean[] = []
    doc.on('update', () => fed.push(typingHoldOf(doc).feedingEdit))

    lastChannel().onmessage(otherWindowFrame(' from side', 0))
    lastChannel().onmessage(otherWindowFrame(' from disk', 2))
    await settle()

    expect(fed).toEqual([false, true])
    expect(typingHoldOf(doc).feedingEdit).toBe(false)
  })

  it('sends local edits in order, one request at a time, merging those typed meanwhile', async () => {
    const { doc } = await connected()
    let open!: () => void
    host.gate = new Promise((resolve) => (open = resolve))

    type(doc, ' a')
    await settle()
    type(doc, 'b')
    type(doc, 'c')
    await settle()
    expect(host.sent).toHaveLength(0)
    open()
    await settle()

    expect(host.sent.map((sent) => sent.command)).toEqual([
      'crdt_apply_update',
      'crdt_apply_update'
    ])
    expect(text(host.doc)).toBe('stored abc')
  })

  it('drops frames of an earlier channel once the note reopened on a new one', async () => {
    const { doc } = await connected()
    const first = lastChannel()
    reset()
    ready()
    await settle()
    expect(host.channels).toHaveLength(2)

    first.onmessage(otherWindowFrame(' stale'))
    await settle()
    expect(text(doc)).toBe('stored')
  })
})

describe('YjsIpcProvider typing barrier', () => {
  const BARRIER = 5
  const RELEASE = 6
  /** A barrier's frame, as `editor/typing.rs` sends it. */
  function barrierFrame(kind: number, barrier: number): ArrayBuffer {
    const bytes = new Uint8Array(5)
    bytes[0] = kind
    new DataView(bytes.buffer).setUint32(1, barrier, true)
    return bytes.buffer
  }
  const answered = (): string[] => host.calls.filter((call) => call.startsWith('typing-sent'))

  it('sends its queued typing at a barrier, then holds new typing and answers', async () => {
    const { doc } = await connected()
    const release = holdEdits()
    type(doc, ' typed')
    await settle()
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    await settle()
    expect(typingHoldOf(doc).held).toBe(true)
    expect(answered()).toEqual([])

    release()
    await settle()
    expect(host.calls).toEqual(['open', 'apply', 'typing-sent 7'])
    expect(text(host.doc)).toBe('stored typed')
  })

  it('lets typing go at the release of its barrier, and not at an earlier one', async () => {
    const { doc } = await connected()
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    await settle()

    lastChannel().onmessage(barrierFrame(RELEASE, 6))
    expect(typingHoldOf(doc).held).toBe(true)
    lastChannel().onmessage(barrierFrame(RELEASE, 7))
    expect(typingHoldOf(doc).held).toBe(false)
  })

  it("lets typing go as the outside edit's frame applies, so the editor may answer it", async () => {
    const { doc } = await connected()
    const hold = typingHoldOf(doc)
    let heldAsItApplied: boolean | null = null
    doc.on('update', () => (heldAsItApplied ??= hold.held))
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    await settle()

    lastChannel().onmessage(otherWindowFrame(' from side', 0))
    expect(hold.held).toBe(true)
    heldAsItApplied = null
    lastChannel().onmessage(otherWindowFrame(' from disk', 2))
    expect(heldAsItApplied).toBe(false)
  })

  it("lets typing go by itself when no release comes, 2 s after the host's wait at the latest", async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    // The host may wait 1.5 s for another window before it takes the rows and applies the edit.
    await vi.advanceTimersByTimeAsync(1500 + 1999)
    expect(typingHoldOf(doc).held).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(typingHoldOf(doc).held).toBe(false)
  })

  it('answers no barrier of a binding that a rebind replaced while a composition ran', async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    const hold = typingHoldOf(doc)
    hold.compositionStarted()
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    reset()
    ready()
    await vi.advanceTimersByTimeAsync(0)
    expect(host.channels).toHaveLength(2)

    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(100)
    expect(hold.held).toBe(false)
    expect(answered()).toEqual([])
  })

  it('answers no barrier of a binding that a rebind replaced while its typing was sent', async () => {
    const { doc } = await connected()
    const release = holdEdits()
    type(doc, ' typed')
    await settle()
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    await settle()
    reset()
    ready()
    await settle()
    expect(host.channels).toHaveLength(2)

    release()
    await settle()
    expect(text(host.doc)).toBe('stored typed')
    expect(answered()).toEqual([])
  })

  it('answers a barrier that arrives mid-composition once the composition ended', async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    const hold = typingHoldOf(doc)
    hold.compositionStarted()
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    await vi.advanceTimersByTimeAsync(1000)
    expect(hold.held).toBe(false)
    expect(answered()).toEqual([])

    // ProseMirror commits the composition's last text 20 ms after it ended.
    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(20)
    type(doc, ' composed')
    await vi.advanceTimersByTimeAsync(100)
    expect(hold.held).toBe(true)
    expect(host.calls).toEqual(['open', 'apply', 'typing-sent 7'])
  })

  it.each([
    ['edit and release', ['edit', 'release']],
    ['edit', ['edit']],
    ['release', ['release']]
  ])('holds nothing for a barrier whose %s came before its answer', async (_, frames) => {
    const { doc } = await connected()
    // A Tauri channel hands frames that arrive out of order over in one task.
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    for (const sent of frames) {
      lastChannel().onmessage(
        sent === 'edit' ? otherWindowFrame(' from disk', 2) : barrierFrame(RELEASE, 7)
      )
    }
    await settle()

    expect(typingHoldOf(doc).held).toBe(false)
    expect(answered()).toEqual(['typing-sent 7'])
  })

  it('holds nothing once a composition ends after its edit and release came', async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    const hold = typingHoldOf(doc)
    hold.compositionStarted()
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    await vi.advanceTimersByTimeAsync(1440)
    lastChannel().onmessage(otherWindowFrame(' from disk', 2))
    lastChannel().onmessage(barrierFrame(RELEASE, 7))

    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(55)
    expect(hold.held).toBe(false)
    expect(answered()).toEqual(['typing-sent 7'])
  })

  it('lets typing go by itself 3.5 s after the barrier came, however long a composition delayed the hold', async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    const hold = typingHoldOf(doc)
    hold.compositionStarted()
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    await vi.advanceTimersByTimeAsync(1400)
    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(100)
    expect(hold.held).toBe(true)

    await vi.advanceTimersByTimeAsync(1999)
    expect(hold.held).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(hold.held).toBe(false)
  })

  it("leaves a composition that outlasts the host's wait alone", async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    const hold = typingHoldOf(doc)
    hold.compositionStarted()
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    await vi.advanceTimersByTimeAsync(1500)
    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(100)

    expect(hold.held).toBe(false)
    expect(answered()).toEqual([])
  })

  it('pauses outbound preedit updates while composing and sends once settled', async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    const hold = typingHoldOf(doc)
    hold.compositionStarted()

    type(doc, ' にほん')
    await vi.advanceTimersByTimeAsync(200)
    expect(host.sent).toEqual([])
    expect(text(host.doc)).toBe('stored')

    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(20)
    doc.getText('t').delete(text(doc).length - 3, 3)
    type(doc, '日本')
    await vi.advanceTimersByTimeAsync(29)
    expect(host.sent).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(host.sent).toHaveLength(1)
    expect(text(host.doc)).toBe('stored 日本')
  })

  it('defers incoming frames while composing and applies them in order once settled', async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    const hold = typingHoldOf(doc)
    const fed: boolean[] = []
    doc.on('update', () => fed.push(hold.feedingEdit))
    hold.compositionStarted()

    lastChannel().onmessage(otherWindowFrame(' [other]', 0))
    lastChannel().onmessage(otherWindowFrame(' [disk]', 2))
    await vi.advanceTimersByTimeAsync(500)
    expect(text(doc)).toBe('stored')

    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(49)
    expect(text(doc)).toBe('stored')

    await vi.advanceTimersByTimeAsync(1)
    expect(text(doc)).toBe('stored [other] [disk]')
    expect(fed).toEqual([true, true])
    expect(hold.feedingEdit).toBe(false)
  })

  it('applies non-external deferred frames without setting feedingEdit', async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    const hold = typingHoldOf(doc)
    const fed: boolean[] = []
    doc.on('update', () => fed.push(hold.feedingEdit))
    hold.compositionStarted()

    lastChannel().onmessage(otherWindowFrame(' [win2]', 0))
    lastChannel().onmessage(otherWindowFrame(' [sync]', 1))
    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(50)

    expect(text(doc)).toBe('stored [win2] [sync]')
    expect(fed).toEqual([false, false])
  })

  it('pauses queued preedit even after an earlier in-flight send finishes mid-composition', async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    const hold = typingHoldOf(doc)
    const release = holdEdits()

    type(doc, ' pre')
    await settle()
    hold.compositionStarted()
    type(doc, ' にほん')
    release()
    await settle()

    expect(host.sent).toHaveLength(1)
    expect(text(host.doc)).toBe('stored pre')

    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(50)
    await settle()
    expect(host.sent).toHaveLength(2)
    expect(text(host.doc)).toBe('stored pre にほん')
  })

  it('keeps RELEASE behind deferred updates and keeps frames deferred across back-to-back compositions', async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    const hold = typingHoldOf(doc)
    const order: string[] = []
    hold.hold(7, 10_000)
    hold.onRelease(() => order.push(`release:${text(doc)}`))
    hold.compositionStarted()

    lastChannel().onmessage(otherWindowFrame(' [other]', 0))
    lastChannel().onmessage(barrierFrame(RELEASE, 7))
    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(20)
    hold.compositionStarted()
    await vi.advanceTimersByTimeAsync(100)
    expect(hold.held).toBe(true)
    expect(text(doc)).toBe('stored')
    expect(order).toEqual([])

    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(50)
    expect(hold.held).toBe(false)
    expect(order).toEqual(['release:stored [other]'])
  })

  it('applies PURGED immediately mid-composition and drops deferred frames', async () => {
    vi.useFakeTimers()
    const { doc, provider } = await connected()
    typingHoldOf(doc).compositionStarted()
    lastChannel().onmessage(otherWindowFrame(' [disk]', 2))
    lastChannel().onmessage(new Uint8Array([4]).buffer)
    expect(provider.readOnly).toBe('purged')

    typingHoldOf(doc).compositionEnded()
    await vi.advanceTimersByTimeAsync(50)
    expect(text(doc)).toBe('stored')
  })

  it('drops deferred frames on vault reset while composing', async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    typingHoldOf(doc).compositionStarted()
    lastChannel().onmessage(otherWindowFrame(' [old-vault]', 0))
    reset()

    typingHoldOf(doc).compositionEnded()
    await vi.advanceTimersByTimeAsync(50)
    expect(text(doc)).toBe('stored')
  })

  it('drops deferred frames on detach and flushes queued edits without deadlocking mid-composition', async () => {
    vi.useFakeTimers()
    const { doc, provider } = await connected()
    typingHoldOf(doc).compositionStarted()
    lastChannel().onmessage(otherWindowFrame(' [late]', 2))
    type(doc, ' saved-on-close')

    provider.destroy()
    await vi.advanceTimersByTimeAsync(50)
    await settle(60)
    expect(text(doc)).toBe('stored saved-on-close')
    expect(text(host.doc)).toContain('saved-on-close')
    expect(host.closes).toContain(NOTE)
  })

  it('keeps a note closed mid-hold bound until the edit applied and the held typing was sent', async () => {
    const { doc, provider } = await connected()
    const hold = typingHoldOf(doc)
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    await settle()
    // What an editor that closed during the hold does at its end (`typing-hold-plugin.ts`).
    hold.onRelease(() => type(doc, ' held'))
    provider.destroy()
    let detached = false
    void provider.detached.then(() => (detached = true))
    await settle()
    expect(hold.held).toBe(true)
    expect(detached).toBe(false)
    expect(host.calls).toEqual(['open', 'typing-sent 7'])

    lastChannel().onmessage(otherWindowFrame(' from disk', 2))
    await settle(60)
    expect(hold.held).toBe(false)
    expect(detached).toBe(true)
    expect(text(host.doc)).toBe('stored from disk held')
    expect(host.calls).toEqual(['open', 'typing-sent 7', 'apply', 'close'])

    type(doc, ' late')
    lastChannel().onmessage(otherWindowFrame(' later', 2))
    await settle()
    expect(host.sent).toHaveLength(1)
    expect(text(doc)).toBe('stored from disk held late')
  })

  it('closes a note closed mid-hold once the hold runs out, its held typing sent', async () => {
    vi.useFakeTimers()
    const { doc, provider } = await connected()
    const hold = typingHoldOf(doc)
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    await vi.advanceTimersByTimeAsync(0)
    hold.onRelease(() => type(doc, ' held'))
    provider.destroy()

    await vi.advanceTimersByTimeAsync(3499)
    expect(host.calls).toEqual(['open', 'typing-sent 7'])
    await vi.advanceTimersByTimeAsync(1)
    expect(text(host.doc)).toBe('stored held')
    expect(host.calls).toEqual(['open', 'typing-sent 7', 'apply', 'close'])
  })

  it('makes a flush of every pending save wait for the hold, so a quit sends the held typing', async () => {
    const { doc } = await connected()
    const hold = typingHoldOf(doc)
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    await settle()
    // What a live editor does at the release: it replays the typing it refused.
    hold.onRelease(() => type(doc, ' held'))
    let flushed = false
    const flushing = flushAllPendingSaves().then(() => (flushed = true))
    await settle()
    expect(flushed).toBe(false)

    lastChannel().onmessage(barrierFrame(RELEASE, 7))
    await flushing
    expect(text(host.doc)).toBe('stored held')
  })

  it('warns with the count of held typing it drops when the vault closes under a note closed mid-hold', async () => {
    const { doc, provider } = await connected()
    const hold = typingHoldOf(doc)
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    await settle()
    hold.onRelease(() => type(doc, ' held'))
    reset()
    provider.destroy()

    lastChannel().onmessage(barrierFrame(RELEASE, 7))
    await settle(60)
    expect(host.sent).toEqual([])
    expect(warn).toHaveBeenCalledWith('Dropped edits of a closed note whose vault closed', {
      noteId: NOTE,
      dropped: 1
    })
  })

  it('warns when the host refuses the held typing of a note closed mid-hold as the vault closed', async () => {
    const { doc, provider } = await connected()
    const hold = typingHoldOf(doc)
    lastChannel().onmessage(barrierFrame(BARRIER, 7))
    await settle()
    hold.onRelease(() => type(doc, ' held'))
    provider.destroy()
    host.refuse = 'editor_not_serving'

    lastChannel().onmessage(barrierFrame(RELEASE, 7))
    await settle(60)
    expect(text(host.doc)).toBe('stored')
    expect(warn).toHaveBeenCalledWith('Dropped edits of a closed note whose vault closed', {
      noteId: NOTE,
      dropped: 1
    })
  })
})

describe('YjsIpcProvider read-only', () => {
  it('opens a locked note read-only and sends none of its edits', async () => {
    host.readOnly = 'locked'
    const doc = new Y.Doc()
    type(doc, 'held before the open ')
    const provider = new YjsIpcProvider({ noteId: NOTE, doc })
    await provider.connect()

    type(doc, ' typed')
    await settle()

    expect(provider.readOnly).toBe('locked')
    expect(host.sent).toEqual([])
  })

  it.each([
    ['note_locked', 'locked'],
    ['note_large_file', 'large-file'],
    ['note_excluded', 'excluded'],
    ['database_read_only', 'database-read-only'],
    ['body_not_pulled', 'body-not-pulled']
  ])('turns read-only when the host refuses an edit with %s', async (code, reason) => {
    const { doc, provider } = await connected()
    const heard: unknown[] = []
    provider.on('read-only', (value: unknown) => heard.push(value))
    host.refuse = code

    type(doc, ' first')
    await settle()
    type(doc, ' second')
    await settle()

    expect(provider.readOnly).toBe(reason)
    expect(heard).toEqual([reason])
    expect(host.sent).toHaveLength(1)
  })
})

describe('YjsIpcProvider server body wait', () => {
  it('takes edits once the pulled body reaches a note opened waiting for it', async () => {
    host.doc = new Y.Doc()
    host.readOnly = 'body-not-pulled'
    const { doc, provider } = await connected()

    host.readOnly = null
    lastChannel().onmessage(otherWindowFrame('from the server', 1))
    await settle()

    expect(host.opens).toHaveLength(2)
    expect(provider.readOnly).toBeNull()
    type(doc, ', typed')
    await settle()
    expect(text(host.doc)).toBe('from the server, typed')
  })

  it('never sends what went into the body while it waited', async () => {
    host.doc = new Y.Doc()
    host.readOnly = 'body-not-pulled'
    const { doc, provider } = await connected()
    type(doc, 'put in while waiting')
    await settle()

    host.readOnly = null
    lastChannel().onmessage(otherWindowFrame('from the server', 1))
    await settle()

    expect(host.opens).toHaveLength(2)
    expect(provider.readOnly).toBe('body-not-pulled')
    expect(host.sent).toEqual([])
    expect(text(host.doc)).toBe('from the server')
  })

  it('asks again when the pulled body came while the open was answered', async () => {
    host.doc = new Y.Doc()
    host.readOnly = 'body-not-pulled'
    let answer!: () => void
    host.openGate = new Promise((resolve) => (answer = resolve))
    const provider = new YjsIpcProvider({ noteId: NOTE, doc: new Y.Doc() })
    const connecting = provider.connect()
    await settle()

    // The host read its answer before the body landed; the body's frame comes first.
    lastChannel().onmessage(otherWindowFrame('from the server', 1))
    host.openGate = null
    answer()
    await connecting
    host.readOnly = null
    await settle()

    expect(host.opens).toHaveLength(2)
    expect(provider.readOnly).toBeNull()
  })
})

describe('YjsIpcProvider unlock', () => {
  it('reopens a note opened locked once its lock is lifted, and takes edits again', async () => {
    host.readOnly = 'locked'
    const { doc, provider } = await connected()
    const heard: unknown[] = []
    provider.on('read-only', (value: unknown) => heard.push(value))
    await settle()

    // Still locked (another note's lock changed): no reopen.
    locksChanged([NOTE, 'other'])
    await settle()
    expect(host.opens).toHaveLength(1)

    host.readOnly = null
    locksChanged([])
    await settle()

    expect(host.opens).toHaveLength(2)
    expect(provider.readOnly).toBeNull()
    expect(heard).toEqual([null])
    type(doc, ' typed')
    await settle()
    expect(text(host.doc)).toBe('stored typed')
  })

  it('reopens a note whose first open answered locked after the unlock came', async () => {
    host.readOnly = 'locked'
    let answerFirst!: () => void
    host.openGate = new Promise((resolve) => (answerFirst = resolve))
    const doc = new Y.Doc()
    const provider = new YjsIpcProvider({ noteId: NOTE, doc })
    const connecting = provider.connect()
    await settle()
    expect(host.opens).toHaveLength(1)

    // The host computed the answer under the lock; the unlock lands while it is in flight.
    locksChanged([])
    let answerSecond!: () => void
    host.openGate = new Promise((resolve) => (answerSecond = resolve))
    answerFirst()
    await connecting
    expect(provider.readOnly).toBe('locked')

    await settle()
    expect(host.opens).toHaveLength(2)
    host.readOnly = null
    answerSecond()
    await settle()

    expect(provider.readOnly).toBeNull()
    type(doc, ' typed')
    await settle()
    expect(text(host.doc)).toBe('stored typed')
  })

  it('stays read-only when a folder lock above the note still holds', async () => {
    host.readOnly = 'locked'
    const { provider } = await connected()
    await settle()

    locksChanged([], ['projects'])
    await settle()

    expect(host.opens).toHaveLength(2)
    expect(provider.readOnly).toBe('locked')
  })

  it('reopens a note whose edit the host refused as locked once the lock is lifted', async () => {
    const { doc, provider } = await connected()
    host.refuse = 'note_locked'
    host.refuseTimes = 1
    type(doc, ' refused')
    await settle()
    expect(provider.readOnly).toBe('locked')

    locksChanged([])
    await settle()

    expect(provider.readOnly).toBeNull()
    type(doc, ' typed')
    await settle()
    expect(text(host.doc)).toBe('stored refused typed')
  })

  it('coalesces the lock events that arrive during an open into one reopen', async () => {
    host.readOnly = 'locked'
    await connected()
    await settle()

    // A reopen is in flight (a folder lock above the note still holds) when 20 more events come.
    let answer!: () => void
    host.openGate = new Promise((resolve) => (answer = resolve))
    locksChanged([], ['projects'])
    await settle()
    expect(host.opens).toHaveLength(2)
    for (let i = 0; i < 20; i += 1) locksChanged([], ['projects'])
    host.openGate = null
    answer()
    await settle(200)

    expect(host.opens).toHaveLength(3)
  })

  it('does not reopen a note that is not read-only, or after the teardown', async () => {
    const { provider } = await connected()
    locksChanged([])
    await settle()
    expect(host.opens).toHaveLength(1)

    provider.destroy()
    await settle()
    expect(host.locksListeners.size).toBe(0)
  })
})

describe('YjsIpcProvider purge', () => {
  it('drops every later frame and edit after the purge byte, and no ready reopens it', async () => {
    const { doc } = await connected()

    lastChannel().onmessage(new Uint8Array([4]).buffer)
    lastChannel().onmessage(otherWindowFrame(' recreated'))
    type(doc, ' typed')
    reset()
    ready()
    await settle()

    expect(text(doc)).toBe('stored typed')
    expect(host.sent).toEqual([])
    expect(host.opens).toHaveLength(1)
  })

  it('stays read-only after a purge that arrived while its open was in flight', async () => {
    let answer!: () => void
    host.openGate = new Promise((resolve) => (answer = resolve))
    const provider = new YjsIpcProvider({ noteId: NOTE, doc: new Y.Doc() })
    const connecting = provider.connect()
    await settle()
    lastChannel().onmessage(new Uint8Array([4]).buffer)
    answer()
    await connecting

    expect(provider.readOnly).toBe('purged')
  })

  it('turns the editor read-only on a purge, so no keystroke is dropped unseen', async () => {
    const { provider } = await connected()
    const heard: unknown[] = []
    provider.on('read-only', (value: unknown) => heard.push(value))

    lastChannel().onmessage(new Uint8Array([4]).buffer)

    expect(provider.readOnly).toBe('purged')
    expect(heard).toEqual(['purged'])
  })

  it('stops sending once the host answers document_purged', async () => {
    const { doc, provider } = await connected()
    host.refuse = 'document_purged'
    type(doc, ' one')
    await settle()
    type(doc, ' two')
    await settle()

    expect(host.sent).toHaveLength(1)
    expect(provider.readOnly).toBe('purged')
    lastChannel().onmessage(otherWindowFrame(' later'))
    expect(text(doc)).toBe('stored one two')
  })
})

describe('YjsIpcProvider failed edits', () => {
  it('sends again an edit the host failed to store, and what was typed after it', async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    host.refuse = 'storage_failed'
    host.refuseTimes = 1

    type(doc, ' x')
    await settle()
    type(doc, ' y')
    await vi.advanceTimersByTimeAsync(10_000)

    expect(text(host.doc)).toBe('stored x y')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('sends again a sync step 2 the host failed to store', async () => {
    vi.useFakeTimers()
    host.refuse = 'storage_failed'
    host.refuseTimes = 1
    const doc = new Y.Doc()
    type(doc, 'offline ')
    await new YjsIpcProvider({ noteId: NOTE, doc }).connect()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(text(host.doc)).toBe(text(doc))
  })

  it('tells the user once when edits keep failing, and still sends them when the host recovers', async () => {
    vi.useFakeTimers()
    const { doc } = await connected()
    host.refuse = 'storage_failed'

    type(doc, ' x')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(
      "Your latest edits to this note couldn't be saved",
      expect.objectContaining({ description: expect.any(String) })
    )

    host.refuse = null
    await vi.advanceTimersByTimeAsync(10_000)
    expect(text(host.doc)).toBe('stored x')
    expect(toast.error).toHaveBeenCalledTimes(1)
  })

  it('fails a flush once edits keep failing, and keeps them for the host to recover', async () => {
    vi.useFakeTimers()
    const { doc, provider } = await connected()
    host.refuse = 'storage_failed'
    type(doc, ' x')
    const outcome = provider.flush().then(
      () => 'flushed',
      () => 'failed'
    )
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await outcome).toBe('failed')

    host.refuse = null
    await vi.advanceTimersByTimeAsync(10_000)
    expect(text(host.doc)).toBe('stored x')
    await expect(provider.flush()).resolves.toBeUndefined()
  })

  it('fails a later flush at once while edits keep failing, with no wait for the host', async () => {
    vi.useFakeTimers()
    const { doc, provider } = await connected()
    host.refuse = 'storage_failed'
    type(doc, ' x')
    await vi.advanceTimersByTimeAsync(30_000)

    const outcome = provider.flush().then(
      () => 'flushed',
      () => 'failed'
    )
    await settle()
    expect(await Promise.race([outcome, Promise.resolve('waiting')])).toBe('failed')
  })

  it('gives up on a failing edit once the note is closed, and still closes it', async () => {
    vi.useFakeTimers()
    const { doc, provider } = await connected()
    host.refuse = 'storage_failed'
    type(doc, ' x')
    provider.destroy()

    await vi.advanceTimersByTimeAsync(30_000)

    expect(host.closes).toEqual([NOTE])
    expect(toast.error).toHaveBeenCalledTimes(1)
  })
})

describe('YjsIpcProvider rebinding', () => {
  it('reopens when the host says the window has not opened the note, carrying the edit', async () => {
    const { doc } = await connected()
    host.refuse = 'document_not_open'
    type(doc, ' typed')
    await settle(5)
    host.refuse = null
    await settle()

    expect(host.opens).toHaveLength(2)
    expect(host.sent.map((sent) => sent.command)).toEqual(['crdt_apply_update', 'crdt_sync_step_2'])
    expect(text(host.doc)).toBe('stored typed')
  })

  it('waits for the ready event after a reset, and carries edits made while unbound', async () => {
    const { doc, provider } = await connected()
    reset()
    expect(provider.isSynced).toBe(false)
    type(doc, ' offline')
    await settle()
    expect(host.sent).toEqual([])
    expect(host.opens).toHaveLength(1)
    expect(warn).not.toHaveBeenCalled()

    ready()
    await settle()

    expect(host.opens).toHaveLength(2)
    expect(text(host.doc)).toBe('stored offline')
    expect(provider.isSynced).toBe(true)
  })

  it('hands canRebind the vault of the latest ready and holds the rebind while it says no', async () => {
    let allowed = false
    const seen: Array<string | null | undefined> = []
    const { provider } = await connected({
      canRebind: (vaultPath) => {
        seen.push(vaultPath)
        return allowed
      }
    })
    reset()
    ready('/other')
    await settle()
    expect(seen).toEqual(['/other'])
    expect(host.opens).toHaveLength(1)

    allowed = true
    provider.resumeRebind()
    await settle()
    expect(host.opens).toHaveLength(2)
  })

  it('does not reopen a live binding on a ready event', async () => {
    await connected()
    ready()
    await settle()
    expect(host.opens).toHaveLength(1)
  })
})

describe('YjsIpcProvider teardown', () => {
  it('closes the note, and a reopen of it waits for that close to land', async () => {
    const { provider } = await connected()
    let landed!: () => void
    host.closeGate = new Promise((resolve) => (landed = resolve))
    provider.destroy()

    const next = new YjsIpcProvider({ noteId: NOTE, doc: new Y.Doc() })
    const connecting = next.connect()
    await settle()
    expect(host.opens).toHaveLength(1)

    landed()
    await connecting
    expect(host.closes).toEqual([NOTE])
    expect(host.opens).toHaveLength(2)
  })

  it('sends the typing queued behind an edit in flight before it closes the note', async () => {
    const { doc, provider } = await connected()
    const land = holdEdits()
    type(doc, ' a')
    await settle()
    type(doc, ' b')
    provider.destroy()
    land()
    await settle(60)

    expect(text(host.doc)).toBe('stored a b')
    expect(host.calls).toEqual(['open', 'apply', 'apply', 'close'])
  })

  it('is flushed by a flush of every pending save, as a quit or a template apply runs', async () => {
    const { doc } = await connected()
    const land = holdEdits()
    type(doc, ' a')
    await settle()
    type(doc, ' b')
    let flushed = false
    const flushing = flushAllPendingSaves().then(() => (flushed = true))
    await settle()
    expect(flushed).toBe(false)

    land()
    await flushing
    expect(text(host.doc)).toBe('stored a b')
  })

  it('leaves the pending saves once its close landed', async () => {
    const { provider } = await connected()
    expect(hasPendingSaves()).toBe(true)
    const flush = vi.spyOn(provider, 'flush')
    provider.destroy()
    await settle()
    const teardownFlushes = flush.mock.calls.length

    await flushAllPendingSaves()
    expect(flush).toHaveBeenCalledTimes(teardownFlushes)
  })

  it('never opens once destroyed while it waited on an earlier close', async () => {
    const { provider } = await connected()
    let landed!: () => void
    host.closeGate = new Promise((resolve) => (landed = resolve))
    provider.destroy()
    const next = new YjsIpcProvider({ noteId: NOTE, doc: new Y.Doc() })
    void next.connect()
    await settle()
    next.destroy()
    landed()
    await settle(60)

    expect(host.opens).toHaveLength(1)
    expect(host.closes).toEqual([NOTE])
  })

  it('closes a note destroyed while its open is in flight only after the open lands', async () => {
    let answer!: () => void
    host.openGate = new Promise((resolve) => (answer = resolve))
    const provider = new YjsIpcProvider({ noteId: NOTE, doc: new Y.Doc() })
    const connecting = provider.connect()
    await settle()
    provider.destroy()
    await settle()
    answer()
    await connecting
    await settle(60)

    expect(host.calls).toEqual(['open', 'close'])
  })

  it('stops listening and sending once destroyed', async () => {
    const { doc, provider } = await connected()
    provider.destroy()

    lastChannel().onmessage(otherWindowFrame(' late'))
    type(doc, ' typed')
    ready()
    await settle()

    expect(text(doc)).toBe('stored typed')
    expect(host.sent).toEqual([])
    expect(host.resetListeners.size + host.readyListeners.size).toBe(0)
  })
})
