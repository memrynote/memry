import assert from 'node:assert/strict'
import { test } from 'node:test'

import { tsImport } from 'tsx/esm/api'

const { waitForRoomInDay } = await tsImport('./day-room.ts', import.meta.url)

const MINUTE = 60_000
const ROOM = 5 * MINUTE

/** A clock that starts at `start` and moves `stepMs` forward on every read. */
function clock(start, stepMs) {
  const reads = []
  return {
    reads,
    now: () => {
      const at = new Date(start.getTime() + reads.length * stepMs)
      reads.push(at)
      return at
    }
  }
}

test('a case with room left in its day starts at once', async () => {
  const { now, reads } = clock(new Date(2030, 4, 14, 12, 0), MINUTE)
  const extended = []
  await waitForRoomInDay(ROOM, (ms) => extended.push(ms), { now, intervalMs: 1 })
  assert.equal(reads.length, 1)
  assert.deepEqual(extended, [])
})

test('a case near midnight waits until the next day has begun', async () => {
  const start = new Date(2030, 4, 14, 23, 57, 30)
  const { now, reads } = clock(start, 20_000)
  const extended = []
  await waitForRoomInDay(ROOM, (ms) => extended.push(ms), { now, intervalMs: 1 })
  const last = reads.at(-1)
  assert.equal(last.getDate(), 15)
  assert.equal(reads.at(-2).getDate(), 14)
  // The hook's timeout covers the rest of the day, read before the first poll.
  assert.equal(extended.length, 1)
  assert.ok(extended[0] > new Date(2030, 4, 15).getTime() - start.getTime())
})
