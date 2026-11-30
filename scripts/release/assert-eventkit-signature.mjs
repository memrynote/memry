#!/usr/bin/env node
// Checks the signature of Contents/MacOS/memry-eventkit in a signed MemryNote.app: the app's Team ID,
// the hardened runtime, and entitlements equal, key for key and value for value, to
// apps/desktop-tauri/eventkit/entitlements.plist. Without the calendars grant under the hardened
// runtime, macOS silently denies calendar access in a signed build.
// Usage: node scripts/release/assert-eventkit-signature.mjs <MemryNote.app>
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { isMain } from './is-main.mjs'

const EXPECTED_PLIST = path.resolve(
  import.meta.dirname,
  '../../apps/desktop-tauri/eventkit/entitlements.plist'
)

/**
 * The entitlements of a plist that holds only boolean grants, as `{ key: boolean }`. Any other
 * shape (a string, an array, a nested dict) throws: the helper's entitlements are booleans only.
 */
export function parseBooleanPlist(xml) {
  const body = xml
    .replace(/<\?xml[^>]*\?>|<!DOCTYPE[^>]*>/g, '')
    .replace(/>\s+</g, '><')
    .trim()
    .replace('<dict/>', '<dict></dict>')
  const dict = body.match(
    /^<plist version="1\.0"><dict>((?:<key>[^<]+<\/key><(?:true|false)\/>)*)<\/dict><\/plist>$/
  )
  if (!dict) {
    throw new Error(`not a plist of boolean entitlements: ${xml.trim() || '(empty)'}`)
  }
  return Object.fromEntries(
    [...dict[1].matchAll(/<key>([^<]+)<\/key><(true|false)\/>/g)].map(([, key, value]) => [
      key,
      value === 'true'
    ])
  )
}

const teamOf = (details) => details.match(/^TeamIdentifier=(.*)$/m)?.[1]

/** What is wrong with the helper's signature, from `codesign -dv --verbose=2` and `--entitlements` output. */
export function eventkitSignatureErrors({
  appDetails,
  helperDetails,
  helperEntitlements,
  expectedEntitlements
}) {
  const errors = []
  const team = teamOf(appDetails)
  if (!/^[A-Z0-9]{10}$/.test(team ?? '')) {
    errors.push(`the main binary has no Team ID: ${team ?? '(none)'}`)
  } else if (teamOf(helperDetails) !== team) {
    errors.push(`memry-eventkit is not signed by the app's team ${team}`)
  }
  if (!/^CodeDirectory .*flags=.*runtime/m.test(helperDetails)) {
    errors.push('memry-eventkit lacks the hardened runtime')
  }
  const expected = parseBooleanPlist(expectedEntitlements)
  let actual
  try {
    actual = parseBooleanPlist(helperEntitlements)
  } catch (error) {
    errors.push(`memry-eventkit entitlements: ${error.message}`)
    return errors
  }
  if (!isDeepStrictEqual(actual, expected)) {
    errors.push(
      `memry-eventkit entitlements are ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`
    )
  }
  return errors
}

function codesign(args) {
  const result = spawnSync('codesign', args, { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`codesign ${args.join(' ')} exited ${result.status}: ${result.stderr}`)
  }
  return result
}

if (isMain(import.meta)) {
  const [app] = process.argv.slice(2)
  if (!app) {
    console.error('usage: assert-eventkit-signature.mjs <MemryNote.app>')
    process.exit(2)
  }
  const helper = path.join(app, 'Contents/MacOS/memry-eventkit')
  const errors = eventkitSignatureErrors({
    appDetails: codesign(['-dv', path.join(app, 'Contents/MacOS/MemryNote')]).stderr,
    helperDetails: codesign(['-dv', '--verbose=2', helper]).stderr,
    helperEntitlements: codesign(['-d', '--entitlements', '-', '--xml', helper]).stdout,
    expectedEntitlements: readFileSync(EXPECTED_PLIST, 'utf8')
  })
  if (errors.length > 0) {
    for (const error of errors) console.error(`::error::${error}`)
    process.exit(1)
  }
  console.log(
    `memry-eventkit signed with the app's team, the hardened runtime and ${EXPECTED_PLIST}`
  )
}
