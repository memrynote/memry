// Splits the Unit plan (MemryTests) into the parallel shards of the `ios-unit-tests` job in
// .github/workflows/rust-ci.yml. One job ran the whole plan, and its hundreds of concurrent tests
// saturated the runner until time limits fired late and the stall watchdog killed the run (#3517).
//
// apps/ios/TestPlans/UnitShards.json lists the suites of every shard but the last; the last shard
// runs every other suite. A suite is a top-level test type, the first part of a test identifier,
// so a suite new to MemryTests runs exactly once, in the last shard, with no edit here.
//
//   node apps/ios/scripts/unit-shards.mjs check
//       fails when a suite is in two shards, a shard lists none, or a listed suite is no longer declared in MemryTests
//   node apps/ios/scripts/unit-shards.mjs args <shard> <total>
//       runs `check`, fails unless <total> is the number of shards, then prints the xcodebuild
//       -only-testing (or, for the last shard, -skip-testing) arguments of <shard>, one per line
//   node apps/ios/scripts/unit-shards.mjs plan <shards> <tests.json>...
//       rewrites UnitShards.json from `xcrun xcresulttool get test-results tests` output, the
//       `ios-unit-durations-*` artifacts of a run: each suite weighs the sum of its test durations
//       (the mean over the files that have it), and the heaviest suite goes to the lightest shard
//       first. The lightest shard becomes the last one, since new suites land there.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ios = new URL('..', import.meta.url).pathname
const shardsFile = join(ios, 'TestPlans/UnitShards.json')
const target = 'MemryTests'

function readShards() {
  return JSON.parse(readFileSync(shardsFile, 'utf8')).listed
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

function check(listed) {
  const errors = []
  const seen = new Map()
  listed.forEach((suites, i) => {
    // An empty -only-testing list would run the whole plan.
    if (suites.length === 0) errors.push(`shard ${i + 1} lists no suite`)
    for (const suite of suites) {
      if (seen.has(suite))
        errors.push(`${suite} is in shard ${seen.get(suite) + 1} and shard ${i + 1}`)
      else seen.set(suite, i)
    }
  })
  const declared = declaredTypes()
  for (const suite of seen.keys())
    if (!declared.has(suite)) errors.push(`${suite} is listed but not declared in ${target}`)
  if (errors.length > 0) {
    for (const error of errors) console.error(`unit-shards: ${error}`)
    console.error(`unit-shards: fix ${shardsFile}, or rerun its plan command`)
    process.exit(1)
  }
}

function suiteWeights(files) {
  const sums = new Map()
  for (const file of files) {
    const perFile = new Map()
    const walk = (node) => {
      if (node.nodeType === 'Test Case' && node.nodeIdentifier) {
        const suite = node.nodeIdentifier.split('/')[0]
        perFile.set(suite, (perFile.get(suite) ?? 0) + (node.durationInSeconds ?? 0))
      }
      for (const child of node.children ?? []) walk(child)
    }
    for (const node of JSON.parse(readFileSync(file, 'utf8')).testNodes) walk(node)
    for (const [suite, seconds] of perFile) {
      const sum = sums.get(suite) ?? { seconds: 0, files: 0 }
      sums.set(suite, { seconds: sum.seconds + seconds, files: sum.files + 1 })
    }
  }
  return new Map([...sums].map(([suite, { seconds, files }]) => [suite, seconds / files]))
}

function plan(count, files) {
  const weights = suiteWeights(files)
  const declared = declaredTypes()
  const bins = Array.from({ length: count }, () => ({ seconds: 0, suites: [] }))
  const ordered = [...weights].filter(([suite]) => declared.has(suite))
  ordered.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  for (const [suite, seconds] of ordered) {
    const bin = bins.reduce((min, b) => (b.seconds < min.seconds ? b : min))
    bin.seconds += seconds
    bin.suites.push(suite)
  }
  bins.sort((a, b) => b.seconds - a.seconds)
  for (const [i, bin] of bins.entries())
    console.log(
      `shard ${i + 1}: ${bin.suites.length} suites, ${Math.round(bin.seconds)} s measured`
    )
  const listed = bins.slice(0, -1).map((bin) => bin.suites.toSorted())
  check(listed)
  writeFileSync(shardsFile, `${JSON.stringify({ listed }, null, 2)}\n`)
}

const [command, ...rest] = process.argv.slice(2)
if (command === 'check') {
  check(readShards())
} else if (command === 'args' && rest.length === 2) {
  const listed = readShards()
  check(listed)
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
      ? listed.flat().map((suite) => `-skip-testing:${target}/${suite}`)
      : listed[shard - 1].map((suite) => `-only-testing:${target}/${suite}`)
  console.log(args.join('\n'))
} else if (command === 'plan' && rest.length >= 2) {
  plan(Number(rest[0]), rest.slice(1))
} else {
  console.error(
    'usage: unit-shards.mjs check | args <shard> <total> | plan <shards> <tests.json>...'
  )
  process.exit(2)
}
