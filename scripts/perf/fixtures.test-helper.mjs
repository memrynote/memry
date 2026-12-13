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

/** `stats` of scripts/perf/run-ui-probe.mjs (#7581): nearest-rank percentiles in ms. */
export const stats = (n, p50, p95, p99 = p95) => ({ n, p50, p95, p99, max: p99 })

/** One app of a run-ui-probe report, as its `appReport` builds it (#7581, run-ui-probe.mjs:174). */
export function probeApp({
  typing = stats(300, 8, 12),
  switches = stats(50, 40, 60),
  echo = stats(3000, 0.4, 1.2, 2),
  commands = { notes_list: stats(20, 9, 11) }
} = {}) {
  const metrics = {
    typing_p50_ms: typing.p50,
    typing_p95_ms: typing.p95,
    note_switch_p50_ms: switches.p50,
    note_switch_p95_ms: switches.p95
  }
  if (echo) {
    metrics.echo_p50_ms = echo.p50
    metrics.echo_p99_ms = echo.p99
  }
  for (const [name, value] of Object.entries(commands)) {
    metrics[`${name}_p50_ms`] = value.p50
    metrics[`${name}_p95_ms`] = value.p95
  }
  return { metrics, typing, switches, echo, commands }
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
    /** `cargo xtask measure-memory --out` (#7582, crates/xtask/src/measure_memory/mod.rs:188). */
    memory(name, scenario, totalMiB, webviewMiB = totalMiB / 2, build = 'tauri') {
      const subtotals = { appMiB: 50, webviewMiB, gpuMiB: 10, helperMiB: 5, totalMiB }
      const run = {
        readyMs: 812,
        attribution: 'responsibility',
        warnings: [],
        subtotals,
        processes: [{ pid: 4242, name: 'memry-tauri', kind: 'app', MiB: 50 }]
      }
      return file(`${name}.json`, {
        meta: {
          measuredAt: '2026-12-13T10:00:00+00:00',
          platform: 'macos',
          arch: 'aarch64',
          metric: 'ri_phys_footprint',
          build,
          scenario,
          app: '/tmp/MemryNote.app',
          vault: '/tmp/MemryBenchVault',
          runs: 3,
          idleSeconds: 60
        },
        median: subtotals,
        runs: [run, run, run]
      })
    },
    /** `run-ui-probe.mjs --json` (#7581, run-ui-probe.mjs:437-444); `apps` maps app to probeApp. */
    probe(name, apps) {
      return file(`${name}.json`, {
        startedAt: '2026-12-13T10:00:00.000Z',
        os: 'darwin',
        arch: 'arm64',
        apps
      })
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
