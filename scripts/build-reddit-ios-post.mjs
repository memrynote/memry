#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'

import { buildIosRedditPost, formatRedditCopyPastePost } from './reddit-release-utils.mjs'

const appId = '6822743918'

function runCli() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== '--'),
    options: {
      'build-number': { type: 'string' },
      help: { short: 'h', type: 'boolean' }
    }
  })

  if (values.help) {
    console.log(`Usage: pnpm release:reddit:ios [-- --build-number <n>]

Print a copy/paste Reddit post for an iOS TestFlight build from its What to Test
notes (en-US) in App Store Connect. Defaults to the latest uploaded build.`)
    return
  }

  const post = buildIosRedditPost({
    build: readTestFlightBuild(values['build-number']),
    date: new Date(),
    timeZone: process.env.RELEASE_TIME_ZONE || 'Europe/Istanbul'
  })
  console.log(formatRedditCopyPastePost(post))
}

function readTestFlightBuild(buildNumber) {
  const ascArgs = [
    'builds',
    'list',
    '--app',
    appId,
    '--platform',
    'IOS',
    '--sort',
    '-uploadedDate',
    '--limit',
    '1',
    '--include',
    'preReleaseVersion,betaBuildLocalizations'
  ]
  if (buildNumber) ascArgs.push('--build-number', buildNumber)

  const response = JSON.parse(
    execFileSync('asc', ascArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  )
  const build = response.data[0]
  if (!build) {
    throw new Error(`No iOS build ${buildNumber ?? ''} found in App Store Connect`.trim())
  }

  const included = (type, id) =>
    response.included?.find((item) => item.type === type && item.id === id)
  const version = included('preReleaseVersions', build.relationships.preReleaseVersion.data.id)
  const notes = build.relationships.betaBuildLocalizations.data
    .map((ref) => included('betaBuildLocalizations', ref.id))
    .find((item) => (item?.attributes.locale ?? 'en-US') === 'en-US')
  if (!notes?.attributes.whatsNew) {
    throw new Error(`Build ${build.attributes.version} has no en-US What to Test notes`)
  }

  return {
    buildNumber: build.attributes.version,
    version: version.attributes.version,
    whatsNew: notes.attributes.whatsNew
  }
}

try {
  runCli()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
