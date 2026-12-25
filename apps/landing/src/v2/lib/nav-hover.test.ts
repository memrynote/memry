import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { headsIntoPanel } from './nav-hover.ts'

describe('Navigation hover', () => {
  const preview = { left: 236, right: 632, top: 0, bottom: 404 }

  it('crosses Learn on the way to the second column but switches menus horizontally', () => {
    const dropdown = { left: 365, right: 997, top: 48, bottom: 328 }
    const towardCard = { clientX: 570, clientY: 38, movementX: 17, movementY: 4 }
    assert.equal(headsIntoPanel(towardCard, dropdown), true)
    assert.equal(headsIntoPanel({ ...towardCard, movementY: 0 }, dropdown), false)
    assert.equal(headsIntoPanel({ ...towardCard, movementY: -4 }, dropdown), false)
    assert.equal(headsIntoPanel({ ...towardCard, clientX: 980 }, dropdown), false)
  })

  it('switches immediately when scanning rows or jumping from Notes to Daily Journal', () => {
    const row = { clientX: 100, clientY: 163 }
    for (const movementY of [34, -34, 102]) {
      assert.equal(headsIntoPanel({ ...row, movementX: 0, movementY }, preview), false)
      assert.equal(headsIntoPanel({ ...row, movementX: 4, movementY }, preview), false)
    }
  })

  it('keeps the Inbox preview while crossing rows toward Web Clipper, including in RTL', () => {
    const downRight = { clientX: 145, clientY: 125, movementX: 16, movementY: 10 }
    assert.equal(headsIntoPanel(downRight, preview), true)
    assert.equal(headsIntoPanel({ ...downRight, movementX: -16 }, preview), false)
    assert.equal(
      headsIntoPanel(
        { ...downRight, clientX: 487, movementX: -16 },
        { ...preview, left: 0, right: 396 }
      ),
      true
    )
  })
})
