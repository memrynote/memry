// Producer-shaped outputs for the perf gate tests (compare.test.mjs, run-gate.test.mjs).
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { summarize } from '../launch-bench.mjs'

export const FAST_RUN = {
  tier: 'packaged',
  timeline: { appReadyMs: 120, windowCreatedMs: 250, vaultOpenReadyMs: 480, rendererLoadedMs: 650 },
  renderer: { noteReadableMs: 1500 }
}

export const FAST_QUERIES = {
  'search: one word': 8.2,
  'search: two words': 9.1,
  'tasks: all view': 0.6,
  'inbox: list': 0.225,
  'tasks: list 100': 0.925,
  'inbox: list 100': 0.225,
  'vector: k=30': 3.1,
  'graph: data': 40
}

export const PROBE_RUN = {
  typing: { p50Ms: 8, p95Ms: 12, samples: 300 },
  noteSwitch: { p50Ms: 40, p95Ms: 60, samples: 50 },
  echo: { p50Ms: 0.4, p99Ms: 2, samples: 3000 },
  commands: { notes_list: { p50Ms: 9, p95Ms: 11, samples: 20 } }
}

/** Writes producer outputs under `dir` and returns their paths. */
export function fixtures(dir) {
  mkdirSync(dir, { recursive: true })
  const file = (name, text) => {
    const full = path.join(dir, name)
    writeFileSync(full, typeof text === 'string' ? text : JSON.stringify(text))
    return full
  }
  return {
    /** A report as `scripts/launch-bench.mjs` writes it, summarized by the bench itself. */
    launch(name, runs) {
      const records = runs.map((run, index) => ({ run: index + 1, ...run }))
      return file(`${name}.json`, { runs: records, summary: summarize(records) })
    },
    /** The table `crates/memry-desktop/benches/vault_queries.rs` prints, after criterion's output. */
    queries(name, p50ByQuery) {
      const rows = Object.entries(p50ByQuery).map(
        ([query, p50]) =>
          `${query.padEnd(20)} ${'210'.padStart(8)} ${p50.toFixed(3).padStart(10)} ${(p50 * 1.1).toFixed(3).padStart(10)}`
      )
      return file(
        `${name}.txt`,
        [
          'search: one word        time:   [8.1 ms 8.2 ms 8.3 ms]',
          '',
          'vault_queries: 15000 notes, 5000 tasks, 2000 inbox items (p50 and p95 over every timed call)',
          `${'query'.padEnd(20)} ${'calls'.padStart(8)} ${'p50 ms'.padStart(10)} ${'p95 ms'.padStart(10)}`,
          ...rows,
          ''
        ].join('\n')
      )
    },
    /** `cargo xtask measure-memory --out` (crates/xtask/src/measure_memory/mod.rs `report`). */
    memory(name, scenario, totalMiB, webviewMiB = totalMiB / 2) {
      const subtotals = { appMiB: 50, webviewMiB, gpuMiB: 10, helperMiB: 5, totalMiB }
      return file(`${name}.json`, {
        meta: { platform: 'macos', arch: 'aarch64', ...(scenario && { scenario }) },
        median: subtotals,
        runs: [{ subtotals, processes: [] }]
      })
    },
    probe(name, runs, app = 'tauri') {
      return file(`${name}.json`, { producer: 'ui-probe', app, runs })
    },
    sync(name, passes, side = 'tauri', notes = passes.map(() => 1000)) {
      const runs = passes.map((passMs, index) => ({ passMs, notesPresent: notes[index] }))
      return file(`${name}.json`, {
        producer: 'sync-pass',
        side,
        level: 'service',
        expectedNotes: 1000,
        runs
      })
    },
    values(name, values) {
      return file(`${name}.json`, { meta: {}, values })
    }
  }
}

/** Electron's numbers at which every fast Tauri fixture passes its ratio budgets. */
export const ELECTRON_VALUES = {
  'launch-bench': { renderer_note_readable_ms: 1600 },
  'memory-home': { total_mib: 900 },
  'memory-note': { total_mib: 1000 },
  'ui-probe': {
    typing_p50_ms: 8,
    typing_p95_ms: 14,
    note_switch_p50_ms: 45,
    note_switch_p95_ms: 60
  },
  'sync-pass': { sync_pass_ms: 5000 }
}
