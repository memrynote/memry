import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'

import { eventkitSignatureErrors, parseBooleanPlist } from './assert-eventkit-signature.mjs'

const expectedEntitlements = readFileSync(
  path.resolve(import.meta.dirname, '../../apps/desktop-tauri/eventkit/entitlements.plist'),
  'utf8'
)
const calendars = 'com.apple.security.personal-information.calendars'
// The shape `codesign -d --entitlements - --xml` prints: one line, no indentation.
const signed = (entries) =>
  '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" ' +
  `"http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${entries}</dict></plist>`
const appDetails = 'Executable=/x/MemryNote\nTeamIdentifier=ABCDE12345\n'
const helperDetails =
  'Executable=/x/memry-eventkit\nCodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+7 location=embedded\nTeamIdentifier=ABCDE12345\n'
const errors = (overrides) =>
  eventkitSignatureErrors({
    appDetails,
    helperDetails,
    helperEntitlements: signed(`<key>${calendars}</key><true/>`),
    expectedEntitlements,
    ...overrides
  })

describe('parseBooleanPlist', () => {
  it('reads the committed EventKit entitlements as the calendars grant alone', () => {
    assert.deepEqual(parseBooleanPlist(expectedEntitlements), { [calendars]: true })
  })

  it('reads an empty dict', () => {
    assert.deepEqual(parseBooleanPlist(signed('').replace('<dict></dict>', '<dict/>')), {})
  })

  it('rejects a non-boolean value and empty output', () => {
    assert.throws(() => parseBooleanPlist(signed(`<key>${calendars}</key><string>yes</string>`)))
    assert.throws(() => parseBooleanPlist(''))
  })
})

describe('eventkitSignatureErrors', () => {
  it('passes the calendars grant under the hardened runtime and the app team', () => {
    assert.deepEqual(errors(), [])
  })

  it('fails a calendars key whose value is false', () => {
    assert.match(
      errors({ helperEntitlements: signed(`<key>${calendars}</key><false/>`) })[0],
      /false/
    )
  })

  it('fails an extra grant and a missing grant', () => {
    const extra = signed(
      `<key>${calendars}</key><true/><key>com.apple.security.device.camera</key><true/>`
    )
    assert.equal(errors({ helperEntitlements: extra }).length, 1)
    assert.equal(errors({ helperEntitlements: signed('') }).length, 1)
  })

  it('fails a helper signed with no entitlements', () => {
    assert.match(errors({ helperEntitlements: '' })[0], /not a plist/)
  })

  it('fails another team and a missing hardened runtime', () => {
    assert.deepEqual(
      errors({
        helperDetails: 'CodeDirectory v=20500 flags=0x0(none)\nTeamIdentifier=ZZZZZ99999\n'
      }),
      [
        "memry-eventkit is not signed by the app's team ABCDE12345",
        'memry-eventkit lacks the hardened runtime'
      ]
    )
  })

  it('fails an app without a Team ID', () => {
    assert.match(errors({ appDetails: 'TeamIdentifier=not set\n' })[0], /no Team ID/)
  })
})
