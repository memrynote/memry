import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import * as Y from 'yjs'
import { CoreDevice } from '../src/core-device.js'
import { encryptCrdtPacked } from '../src/crypto.js'
import { SimulatedDevice } from '../src/simulated-device.js'
import { withStandalone, type Standalone } from '../src/standalone.js'
import {
  assertZeroLoss,
  checkSemantic,
  checkStructural,
  fetchServerTruth
} from '../src/zero-loss-oracle/index.js'

const localFetch: typeof fetch = (input, init) =>
  fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) })

async function writeRecord(target: Standalone, id: string, title: string, body: string) {
  const { origin, sender } = target
  const writer = new SimulatedDevice(sender, (input, init) => {
    const request = new URL(input instanceof Request ? input.url : input)
    return localFetch(new URL(request.pathname + request.search, origin), init)
  })
  const note = await writer.createItem('note', id, { title })
  note.content = { ...note.content, clock: note.clock }
  expect((await writer.push()).rejected).toEqual([])

  const doc = new Y.Doc()
  doc.getText('harness').insert(0, body)
  const update = encryptCrdtPacked(
    Y.encodeStateAsUpdate(doc),
    sender.vaultKey,
    id,
    sender.signingSecretKey
  )
  doc.destroy()
  return async () => {
    const response = await localFetch(new URL('/sync/crdt/updates', origin), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sender.accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ noteId: id, updates: [Buffer.from(update).toString('base64')] })
    })
    expect(response.status).toBe(200)
    await response.body?.cancel()
  }
}

async function compare(
  target: Standalone,
  reader: CoreDevice,
  id: string,
  title: string,
  body: string
) {
  const run = await reader.bootstrap()
  expect(run.marks).toContainEqual(
    expect.objectContaining({ mark: 'firstSync', recordPackEntries: 0, elevated: false })
  )
  const state = await reader.oracleState()
  const truth = await fetchServerTruth({
    baseUrl: target.origin.origin,
    accessToken: target.receiver.accessToken,
    fetch: localFetch
  })
  assertZeroLoss(checkStructural(truth, state).findings)
  expect(state.owed).toEqual([])
  expect(JSON.parse(state.payloads[id])).toMatchObject({ title })
  const doc = new Y.Doc()
  const update = state.bodyStates[id]
  if (update !== undefined) Y.applyUpdate(doc, Buffer.from(update, 'hex'))
  const actual = doc.getText('harness').toJSON()
  doc.destroy()
  const digest = (value: string) => createHash('sha256').update(value).digest('hex')
  return checkSemantic(
    { label: 'written', digests: { [id]: digest(body) } },
    { label: 'decrypted', digests: { [id]: digest(actual) } }
  )
}

function deviceDirectory(target: Standalone, token: string) {
  return localFetch(new URL('/auth/devices', target.origin), {
    headers: { Authorization: `Bearer ${token}` }
  })
}

// #8571: Use the same owner, vault and record ID in both live servers. Distinct
// owners would hide a shared database. A withheld update leaves a valid record
// and a clean server-relative inventory, but not the body the writer intended.
it('isolates two standalone runs and detects a body missing from a real bootstrap', async () => {
  const userId = crypto.randomUUID()
  const id = crypto.randomUUID()
  await withStandalone(
    async (left) => {
      await withStandalone(
        async (right) => {
          expect(left.origin.port).not.toBe(right.origin.port)
          const leftReader = new CoreDevice(left.origin, left.receiver, left.masterKey)
          const rightReader = new CoreDevice(right.origin, right.receiver, right.masterKey)
          try {
            await leftReader.start()
            await rightReader.start()
            const dirs = await Promise.all([
              deviceDirectory(left, left.receiver.accessToken),
              deviceDirectory(right, right.receiver.accessToken),
              deviceDirectory(left, right.receiver.accessToken),
              deviceDirectory(right, left.receiver.accessToken)
            ])
            expect(dirs.map((response) => response.status)).toEqual([200, 200, 401, 401])
            for (const response of dirs.slice(0, 2)) await response.body?.cancel()
            for (const denied of dirs.slice(2)) {
              expect(await denied.json()).toMatchObject({ error: { code: 'AUTH_INVALID_TOKEN' } })
            }

            const [sendLeft, sendRight] = await Promise.all([
              writeRecord(left, id, 'Left note', 'Left body'),
              writeRecord(right, id, 'Right note', 'Right body')
            ])
            await sendLeft()
            const [intact, missing] = await Promise.allSettled([
              compare(left, leftReader, id, 'Left note', 'Left body'),
              compare(right, rightReader, id, 'Right note', 'Right body')
            ])
            if (intact.status === 'rejected') throw intact.reason
            if (missing.status === 'rejected') throw missing.reason
            assertZeroLoss(intact.value)
            expect(missing.value).toMatchObject([{ kind: 'digest_mismatch', itemId: id }])
            expect(() => assertZeroLoss(missing.value)).toThrow(
              'zero-loss oracle RED: 1 finding(s)'
            )

            await sendRight()
            assertZeroLoss(await compare(right, rightReader, id, 'Right note', 'Right body'))
          } finally {
            await Promise.all([leftReader.stop(), rightReader.stop()])
          }
        },
        { userId }
      )
      const response = await deviceDirectory(left, left.receiver.accessToken)
      expect(response.status).toBe(200)
      await response.body?.cancel()
    },
    { userId }
  )
}, 150_000)
