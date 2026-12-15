import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'

// Forward the normal build log unchanged. Only duration tokens reach the summary.
process.stdin.pipe(process.stdout)
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
let vite
let cargo
let bundleStart
let bundling

lines.on('line', (raw) => {
  const line = stripVTControlCharacters(raw).trim()
  const duration = line.match(/(?:^| )((?:\d+h )?(?:\d+m )?\d+(?:\.\d+)?m?s)$/)?.[1]
  if (line.startsWith('✓ built in ')) vite = duration
  if (line.startsWith('Finished `release` profile ')) cargo = duration
  if (line.startsWith('Bundling MemryNote.app ')) bundleStart = performance.now()
  if (bundleStart !== undefined && line === 'Finished 1 bundle at:') {
    bundling = `${((performance.now() - bundleStart) / 1000).toFixed(3)} s`
  }
})

lines.on('close', () => {
  try {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Unsigned macOS build

- Vite renderer (reported): ${vite ?? 'unavailable'}
- Cargo release build (reported, includes linking): ${cargo ?? 'unavailable'}
- Bundling .app (estimated from log markers): ${bundling ?? 'unavailable'}
`
    )
  } catch {
    console.warn('::warning::Could not write unsigned build timings')
  }
})
