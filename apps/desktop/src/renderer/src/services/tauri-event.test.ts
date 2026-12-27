import { beforeEach, describe, expect, it, vi } from 'vitest'

const logged = vi.hoisted(() => ({ warn: vi.fn() }))
vi.mock('../lib/logger', () => ({
  createLogger: () => ({ warn: logged.warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))

import { subscribeToEvent, subscribeToEvents } from './tauri-event'

function event(listen: () => Promise<() => void>) {
  return { listen: vi.fn(listen) }
}

const live = () => event(async () => () => undefined)
const broken = () => event(() => Promise.reject(new Error('listen refused')))

/** Lets the `listen` promises of the subscriptions settle. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => logged.warn.mockClear())

/** An event as main serves it: the handlers it has registered hear an emit. */
function served() {
  const handlers = new Set<(event: { payload: string }) => void>()
  const unlisten = vi.fn()
  const source = {
    listen: vi.fn(async (handler: (event: { payload: string }) => void) => {
      handlers.add(handler)
      return () => {
        unlisten()
        handlers.delete(handler)
      }
    })
  }
  const emit = (payload: string) => {
    for (const handler of handlers) handler({ payload })
  }
  return { source, emit, unlisten }
}

// Each `listen` and unlisten is a round trip to main; a note switch remounted dozens of
// subscribers to events the page already listened to (#7595).
describe('subscribeToEvent', () => {
  it('shares one listener among the subscribers of an event until the last one leaves', async () => {
    const { source, emit, unlisten } = served()
    const first = vi.fn()
    const second = vi.fn()
    const wentLive = vi.fn()
    const stopFirst = subscribeToEvent(source, first)
    await settled()
    const stopSecond = subscribeToEvent(source, second, wentLive)
    await settled()

    expect(source.listen).toHaveBeenCalledTimes(1)
    expect(wentLive).toHaveBeenCalledTimes(1)
    emit('a')
    expect(first).toHaveBeenCalledWith('a')
    expect(second).toHaveBeenCalledWith('a')

    stopFirst()
    await settled()
    expect(unlisten).not.toHaveBeenCalled()
    emit('b')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenLastCalledWith('b')

    stopSecond()
    await settled()
    expect(unlisten).toHaveBeenCalledTimes(1)
    subscribeToEvent(source, vi.fn())
    expect(source.listen).toHaveBeenCalledTimes(2)
  })

  it('hands the event to every subscriber when one of them throws', async () => {
    const { source, emit } = served()
    const thrown = new Error('subscriber failed')
    const uncaught = vi.fn()
    process.on('uncaughtException', uncaught)
    const after = vi.fn()
    subscribeToEvent(source, () => {
      throw thrown
    })
    subscribeToEvent(source, after)
    await settled()

    emit('a')
    await settled()
    process.off('uncaughtException', uncaught)

    expect(after).toHaveBeenCalledWith('a')
    expect(uncaught).toHaveBeenCalledWith(thrown, 'uncaughtException')
  })

  it('asks main again for a later subscriber after a listen failed', async () => {
    const refused = broken()
    const onListening = vi.fn()
    subscribeToEvent(refused, vi.fn(), onListening)
    await settled()
    subscribeToEvent(refused, vi.fn())
    await settled()

    expect(onListening).toHaveBeenCalledTimes(1)
    expect(refused.listen).toHaveBeenCalledTimes(2)
  })
})

describe('subscribeToEvents', () => {
  it('reads again once every listener is live', async () => {
    const onListening = vi.fn()
    subscribeToEvents(
      [
        (done) => subscribeToEvent(live(), vi.fn(), done),
        (done) => subscribeToEvent(live(), vi.fn(), done)
      ],
      onListening
    )
    await settled()

    expect(onListening).toHaveBeenCalledTimes(1)
    expect(logged.warn).not.toHaveBeenCalled()
  })

  it('reads again even when one listener fails, and logs the failure for the group', async () => {
    const onListening = vi.fn()
    subscribeToEvents(
      [
        (done) => subscribeToEvent(live(), vi.fn(), done),
        (done) => subscribeToEvent(broken(), vi.fn(), done),
        (done) => subscribeToEvent(live(), vi.fn(), done)
      ],
      onListening
    )
    await settled()

    expect(onListening).toHaveBeenCalledTimes(1)
    expect(logged.warn).toHaveBeenCalledWith('1 of 3 event listeners failed to go live')
  })

  it('does not read again for a group unsubscribed before its listeners settle', async () => {
    const onListening = vi.fn()
    const stop = subscribeToEvents(
      [(done) => subscribeToEvent(broken(), vi.fn(), done)],
      onListening
    )
    stop()
    await settled()

    expect(onListening).not.toHaveBeenCalled()
  })

  it('reports alreadyLive true only when every event in the group joined a live shared listener', async () => {
    const a = served()
    const b = served()
    const stopA = subscribeToEvent(a.source, vi.fn())
    const stopB = subscribeToEvent(b.source, vi.fn())
    await settled()

    const joinedLive = vi.fn()
    const stopJoined = subscribeToEvents(
      [
        (done) => subscribeToEvent(a.source, vi.fn(), done),
        (done) => subscribeToEvent(b.source, vi.fn(), done)
      ],
      joinedLive
    )
    await settled()
    expect(joinedLive).toHaveBeenCalledWith({ alreadyLive: true })

    const fresh = served()
    const mixed = vi.fn()
    const stopMixed = subscribeToEvents(
      [
        (done) => subscribeToEvent(a.source, vi.fn(), done),
        (done) => subscribeToEvent(fresh.source, vi.fn(), done)
      ],
      mixed
    )
    await settled()
    expect(mixed).toHaveBeenCalledWith({ alreadyLive: false })

    stopMixed()
    stopJoined()
    stopA()
    stopB()
  })
})
