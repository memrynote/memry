// Sticky open latency (Step 31, #3548 Acceptance; perf/hot-paths.json `sticky-open-latency`):
// the shortcut's open request to the sticky visible and focused, read from the app's own stamps
// (`e2e_sticky_window_state`), so the driver's polling adds nothing. Report only: the budget
// (p50 under 400 ms) is judged on a quiet host, not on a shared CI runner; the spec asserts only
// that every open shows the sticky.
//
// Each open is tucked only once its page has booted (it answers flushes), as a person can tuck it
// only through the booted page (Escape, a click away, Send). Tucked sooner, every reload aborted
// the page's boot ("Renderer boot failed: Importing a module script failed") and on Linux one open
// in about thirty never showed (#7374, run 48421592767). The booted page tucks itself on a blur
// (`sticky-capture.tsx`), and hiding it on the spec's tuck can blur it: a capture-phase listener
// stops that, as in `sticky.e2e.ts`, so a late tuck from the page cannot land on the next open.

import { invokeTest } from '../../harness/invoke-test'
import type { TauriApp as App } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { pollUntil } from '../../harness/wait'

interface WindowSwitcher {
  switchToWindow(handle: string): Promise<void>
}

interface AppWindow {
  label: string
  visible: boolean
  answersFlush: boolean
}

interface OpenTimes {
  requestedMs: number | null
  shownMs: number | null
}

const OPENS = 30

/** The `p`th percentile of `values`, nearest rank. */
function percentile(values: number[], p: number): number {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
}

async function sticky(app: App): Promise<AppWindow | undefined> {
  const windows = await invokeTest<AppWindow[]>(app, 'e2e_windows')
  return windows.find((w) => w.label === 'sticky')
}

/** Presses the sticky's shortcut and answers the ms from the request to visible and focused. */
async function open(app: App): Promise<number> {
  await invokeTest(app, 'e2e_open_sticky', { unfold: false, draftId: null })
  const times = await pollUntil(
    async () => {
      const state = await invokeTest<OpenTimes>(app, 'e2e_sticky_window_state')
      return state.requestedMs !== null && state.shownMs !== null ? state : undefined
    },
    { timeoutMs: 30_000, intervalMs: 20 }
  )
  expect(times, 'the sticky is shown and focused').toBeDefined()
  const booted = await pollUntil(async () => (await sticky(app))?.answersFlush || undefined, {
    timeoutMs: 30_000,
    intervalMs: 50
  })
  expect(booted, 'the sticky page boots').toBe(true)
  const switcher = app.executor as unknown as WindowSwitcher
  await switcher.switchToWindow('sticky')
  await app.executor.execute(
    `window.addEventListener('blur', (event) => event.stopImmediatePropagation(), true)`
  )
  await switcher.switchToWindow('main')
  return (times!.shownMs as number) - (times!.requestedMs as number)
}

// A product command, called from the main window's page as the renderer calls it.
async function tuck(app: App): Promise<void> {
  await app.executor.executeAsync(
    `const done = arguments[arguments.length - 1];
     window.__TAURI__.core.invoke('sticky_tuck').then(() => done(true), () => done(false))`
  )
  const away = await pollUntil(async () => (await sticky(app))?.visible !== true || undefined, {
    timeoutMs: 30_000,
    intervalMs: 50
  })
  expect(away).toBe(true)
}

test(`sticky open latency over ${OPENS} opens`, async ({ app }) => {
  const cold = await open(app)
  await tuck(app)
  const warm: number[] = []
  for (let i = 0; i < OPENS; i++) {
    warm.push(await open(app))
    await tuck(app)
  }
  expect(warm).toHaveLength(OPENS)
  console.log(
    `sticky open (${process.platform}-${process.arch}): first open ${cold.toFixed(1)} ms; ` +
      `${OPENS} later opens p50 ${percentile(warm, 50).toFixed(1)} ms, ` +
      `p95 ${percentile(warm, 95).toFixed(1)} ms, max ${Math.max(...warm).toFixed(1)} ms`
  )
})
