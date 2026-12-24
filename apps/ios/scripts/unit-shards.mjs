// Splits the Unit plan (MemryTests) into the parallel shards of the `ios-unit-tests` job in
// .github/workflows/rust-ci.yml. One job ran the whole plan, and its hundreds of concurrent tests
// saturated the runner until time limits fired late and the stall watchdog killed the run (#3517).
//
// apps/ios/TestPlans/UnitShards.json lists the units of every shard but the last; the last shard
// runs every other unit. A unit is a top-level test type, the first part of a test identifier, so a
// suite new to MemryTests runs exactly once, in the last shard, with no edit here. The parents in
// `split` are serialized suites whose nested suites only need to stay off each other's window in
// one process; each nested suite (`Parent/Nested`) is a unit of its own, so the serialized chain
// spreads over the shards instead of running end to end in one. The `heavy` suites run real Vision
// OCR, partly at utility priority, and missed their time limits next to any other load, so shard 1
// runs exactly them, one test at a time.
//
//   node apps/ios/scripts/unit-shards.mjs check
//       fails when a unit is in two shards or inside another listed unit, a shard lists none, a
//       listed unit is no longer declared in MemryTests, or shard 1 is not exactly `heavy`
//   node apps/ios/scripts/unit-shards.mjs args <shard> <total>
//       runs `check`, fails unless <total> is the number of shards, then prints the xcodebuild
//       -only-testing (or, for the last shard, -skip-testing) arguments of <shard>, one per line
//   node apps/ios/scripts/unit-shards.mjs width <shard>
//       prints the Swift Testing parallelization width of <shard>
//   node apps/ios/scripts/unit-shards.mjs plan <shards> <tests.json>...
//       rewrites `listed` from `xcrun xcresulttool get test-results tests` output, the
//       `ios-unit-durations-*` artifacts of a run. Units of a split parent run one at a time, so
//       they weigh their measured seconds; every other unit weighs its test count, since a
//       parallel test's duration includes the time it waited for a slot. Each kind is spread
//       heaviest first onto the lightest of shards 2 and up, the heaviest serialized share pairs
//       with the lightest parallel one, and the shard with the fewest parallel tests becomes the
//       last, since new suites land there.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ios = new URL('..', import.meta.url).pathname
const shardsFile = join(ios, 'TestPlans/UnitShards.json')
const target = 'MemryTests'
// The heavy shard runs one test at a time; the others run as many as the runner has cores.
const heavyWidth = 1
const width = 3

function readShards() {
  return JSON.parse(readFileSync(shardsFile, 'utf8'))
}

function declaredTypes() {
  const names = new Set()
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.swift')) {
        const text = readFileSync(path, 'utf8')
        for (const m of text.matchAll(/\b(?:struct|class|enum|actor)\s+(\w+)/g)) names.add(m[1])
      }
    }
  }
  walk(join(ios, target))
  return names
}

function check({ heavy, listed }) {
  const errors = []
  if (listed[0]?.toSorted().join() !== heavy.toSorted().join())
    errors.push('shard 1 does not list exactly the heavy suites')
  const seen = new Map()
  listed.forEach((units, i) => {
    // An empty -only-testing list would run the whole plan.
    if (units.length === 0) errors.push(`shard ${i + 1} lists no unit`)
    for (const unit of units) {
      if (seen.has(unit))
        errors.push(`${unit} is in shard ${seen.get(unit) + 1} and shard ${i + 1}`)
      else seen.set(unit, i)
    }
  })
  const declared = declaredTypes()
  for (const unit of seen.keys()) {
    if (!declared.has(unit.split('/').at(-1)))
      errors.push(`${unit} is listed but not declared in ${target}`)
    for (const other of seen.keys())
      if (other.startsWith(`${unit}/`)) errors.push(`${other} is inside ${unit}, listed too`)
  }
  if (errors.length > 0) {
    for (const error of errors) console.error(`unit-shards: ${error}`)
    console.error(`unit-shards: fix ${shardsFile}, or rerun its plan command`)
    process.exit(1)
  }
}

// unit -> { seconds, count }, each the mean over the files that ran the unit.
function unitWeights(files, split) {
  const totals = new Map()
  for (const file of files) {
    const perFile = new Map()
    const walk = (node) => {
      if (node.nodeType === 'Test Case' && node.nodeIdentifier) {
        const parts = node.nodeIdentifier.split('/')
        const unit = parts.slice(0, split.includes(parts[0]) ? 2 : 1).join('/')
        const weight = perFile.get(unit) ?? { seconds: 0, count: 0 }
        weight.seconds += node.durationInSeconds ?? 0
        weight.count += 1
        perFile.set(unit, weight)
      }
      for (const child of node.children ?? []) walk(child)
    }
    for (const node of JSON.parse(readFileSync(file, 'utf8')).testNodes) walk(node)
    for (const [unit, { seconds, count }] of perFile) {
      const total = totals.get(unit) ?? { seconds: 0, count: 0, files: 0 }
      totals.set(unit, {
        seconds: total.seconds + seconds,
        count: total.count + count,
        files: total.files + 1
      })
    }
  }
  return new Map(
    [...totals].map(([unit, { seconds, count, files }]) => [
      unit,
      { seconds: seconds / files, count: count / files }
    ])
  )
}

// Longest-processing-time first: each unit goes to the lightest bin.
function spread(weighted, bins) {
  weighted.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  for (const [unit, weight] of weighted) {
    const bin = bins.reduce((min, b) => (b.weight < min.weight ? b : min))
    bin.weight += weight
    bin.units.push(unit)
  }
  return bins
}

function plan(count, files) {
  const { split, heavy } = readShards()
  const declared = declaredTypes()
  const weights = [...unitWeights(files, split)].filter(([unit]) =>
    declared.has(unit.split('/').at(-1))
  )
  const bins = () => Array.from({ length: count - 1 }, () => ({ weight: 0, units: [] }))
  const serial = spread(
    weights.filter(([unit]) => unit.includes('/')).map(([unit, w]) => [unit, w.seconds]),
    bins()
  ).toSorted((a, b) => b.weight - a.weight)
  const parallel = spread(
    weights
      .filter(([unit]) => !unit.includes('/') && !heavy.includes(unit))
      .map(([unit, w]) => [unit, w.count]),
    bins()
  ).toSorted((a, b) => a.weight - b.weight)
  const shards = serial.map((s, i) => ({ serial: s, parallel: parallel[i] }))
  shards.sort((a, b) => b.parallel.weight - a.parallel.weight)
  console.log(`shard 1: ${heavy.length} heavy suites`)
  for (const [i, { serial: s, parallel: p }] of shards.entries())
    console.log(
      `shard ${i + 2}: ${Math.round(p.weight)} parallel tests, ${Math.round(s.weight)} s serialized`
    )
  const listed = [
    heavy.toSorted(),
    ...shards.slice(0, -1).map(({ serial: s, parallel: p }) => [...s.units, ...p.units].toSorted())
  ]
  check({ heavy, listed })
  writeFileSync(shardsFile, `${JSON.stringify({ split, heavy, listed }, null, 2)}\n`)
}

const [command, ...rest] = process.argv.slice(2)
if (command === 'check') {
  check(readShards())
} else if (command === 'args' && rest.length === 2) {
  const shards = readShards()
  check(shards)
  const { listed } = shards
  const [shard, total] = rest.map(Number)
  if (total !== listed.length + 1) {
    console.error(
      `unit-shards: the job runs ${total} shards and ${shardsFile} plans ${listed.length + 1}`
    )
    process.exit(1)
  }
  if (!(shard >= 1 && shard <= total)) {
    console.error(`unit-shards: no shard ${rest[0]} of ${total}`)
    process.exit(1)
  }
  const args =
    shard === total
      ? listed.flat().map((unit) => `-skip-testing:${target}/${unit}`)
      : listed[shard - 1].map((unit) => `-only-testing:${target}/${unit}`)
  console.log(args.join('\n'))
} else if (command === 'width' && rest.length === 1) {
  console.log(rest[0] === '1' ? heavyWidth : width)
} else if (command === 'plan' && rest.length >= 2) {
  plan(Number(rest[0]), rest.slice(1))
} else {
  console.error(
    'usage: unit-shards.mjs check | args <shard> <total> | width <shard> | plan <shards> <tests.json>...'
  )
  process.exit(2)
}
