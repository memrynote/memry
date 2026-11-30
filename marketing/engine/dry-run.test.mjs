import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'

import { checkFails, dryRun } from './dry-run.mjs'

function clip(scenes) {
  const dir = mkdtempSync(path.join(tmpdir(), 'film-check-'))
  writeFileSync(
    path.join(dir, 'narration.json'),
    JSON.stringify({ silent: true, scenes: [{ id: 'one', dur: 1 }] })
  )
  writeFileSync(path.join(dir, 'scenes.mjs'), scenes)
  return dir
}

test('a clip that drives the Electron main process fails --check', async () => {
  const dir = clip(
    '// node apps/desktop/scripts/agent-app.mjs eval\nexport const scenes = { one: async () => {} }'
  )
  const report = await dryRun(dir)
  assert.equal(report.electronMain, true)
  assert.equal(checkFails(report), true)
  assert.equal(checkFails({ ...report, electronMain: false }), false)
})

test('a point read off the page is not a literal coordinate outside the film', async () => {
  // note-task-calendar's drop: 13 hours down a day column that scrolls above the window.
  const dir = clip(`export const scenes = {
  one: async ({ page }) => {
    const col = await page.getByTestId('day-time-grid').boundingBox()
    await page.mouse.move(1010, col.y + 13 * 48 + 32)
  }
}`)
  const report = await dryRun(dir)
  assert.deepEqual(report.outside, [])
  assert.equal(checkFails(report), false)
})

test('a literal coordinate outside the film fails --check, once per point', async () => {
  const dir = clip(`export const scenes = {
  one: async ({ page }) => {
    for (let i = 0; i < 3; i++) await page.mouse.move(1500, 860)
  }
}`)
  const report = await dryRun(dir)
  assert.deepEqual(report.outside, ['one: page.mouse.move(1500, 860)'])
  assert.equal(checkFails(report), true)
})

test('a point read off the page that is outside the film in both passes fails --check', async () => {
  // A literal x of the old 1600x900 window with a box y, and a box point 1000 px down.
  const dir = clip(`export const scenes = {
  one: async ({ page }) => {
    const box = await page.getByTestId('row').boundingBox()
    await page.mouse.move(1600, box.y + 10)
    await page.mouse.move(box.x, box.y + 1000)
  }
}`)
  const report = await dryRun(dir)
  assert.deepEqual(report.outside, [
    'one: page.mouse.move(1600, 210)',
    'one: page.mouse.move(400, 1200)'
  ])
  assert.equal(checkFails(report), true)
})

test('each dry run loads its own scenes module, with no app checkout set', async () => {
  const dir = clip(`globalThis.__filmLoads = (globalThis.__filmLoads ?? 0) + 1
export const scenes = {
  one: async () => {
    globalThis.__filmApp = process.env.MEMRY_SOCIAL_APP
  }
}`)
  process.env.MEMRY_SOCIAL_APP = '/some/checkout'
  try {
    await dryRun(dir)
    await dryRun(dir)
    // Two passes per dry run, each on a fresh module.
    assert.equal(globalThis.__filmLoads, 4)
    assert.equal(globalThis.__filmApp, undefined)
    assert.equal(process.env.MEMRY_SOCIAL_APP, '/some/checkout')
  } finally {
    delete process.env.MEMRY_SOCIAL_APP
  }
})
