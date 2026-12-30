import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { describe, it } from 'node:test'

import { DAY_END, DAY_START } from './day-light.ts'
import { DESK_DAY, isDark, POCKET_DAY, shotOf, stopAt } from './day-stops.ts'

const publicFile = (path: string) => new URL(`../../../public${path}`, import.meta.url)

describe('the hero day', () => {
  for (const [name, stops] of [
    ['desk', DESK_DAY],
    ['pocket', POCKET_DAY]
  ] as const) {
    it(`runs the ${name} stops in order, inside the slider`, () => {
      const hours = stops.map((stop) => stop.hour)
      assert.deepEqual(
        hours,
        hours.toSorted((a, b) => a - b)
      )
      assert.ok(hours[0] > DAY_START && hours[hours.length - 1] < DAY_END)
    })

    it(`lands on each ${name} stop at its own hour and at both ends of the day`, () => {
      for (const stop of stops) assert.equal(stopAt(stops, stop.hour).id, stop.id)
      assert.equal(stopAt(stops, DAY_START), stops[0])
      assert.equal(stopAt(stops, DAY_END), stops[stops.length - 1])
    })

    it(`ships every ${name} screenshot in both themes`, () => {
      for (const { view, phone } of stops) {
        for (const shot of [view, phone].filter((candidate) => candidate !== undefined)) {
          for (const dark of [false, true]) {
            const src = shotOf(shot, dark)
            assert.ok(existsSync(publicFile(src)), `Missing hero screenshot: ${src}`)
          }
        }
      }
    })
  }

  it('ends the day in the dark theme and spends the rest of it in the light one', () => {
    assert.equal(isDark(DESK_DAY[DESK_DAY.length - 1].hour), true)
    assert.equal(isDark(DESK_DAY[DESK_DAY.length - 2].hour), false)
  })

  it('ships every light pass and still of each framing', () => {
    const passes = ['albedo', 'sky', 'lamp', 'screen', 'glass', 'sun-0', 'sun-1', 'day', 'night']
    for (const framing of ['duo', 'portrait', 'pocket']) {
      for (const pass of passes) {
        const src = `/hero-v2/room/${framing}-${pass}.webp`
        assert.ok(existsSync(publicFile(src)), `Missing hero room image: ${src}`)
      }
    }
  })
})
