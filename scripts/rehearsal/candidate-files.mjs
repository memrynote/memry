import { createHash } from 'node:crypto'
import { accessSync, constants, lstatSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { calendarVersion } from '../release-utils.mjs'
import { BRIDGES_WIN_LINUX, setupExeName } from '../release/bridge-feeds.mjs'
import { feedProblems } from '../release/finish-release.mjs'
import { checkAssetSet, releaseAssets } from '../release/required-assets.mjs'
import { assertPublishable, assetNames, TARGETS } from '../release/vpk-args.mjs'
import { parseManifest, validateManifest } from '../validate-mac-update-manifest.mjs'

function checkBridges(dir, version, names) {
  const mac = ['arm64', 'x64'].flatMap((arch) => [
    assetNames('osx-' + arch, version).squirrelZip,
    `MemryNote-${version}-${arch}.dmg`
  ])
  const expected = {
    'latest-mac.yml': mac,
    'latest-linux.yml': [
      assetNames('linux-x64', version).appImage,
      `MemryNote-${version}-amd64.deb`
    ],
    'latest.yml': [setupExeName(version)]
  }
  for (const [feed, urls] of Object.entries(expected)) {
    if (!BRIDGES_WIN_LINUX && feed !== 'latest-mac.yml') continue
    const text = readFileSync(path.join(dir, feed), 'utf8')
    const manifest = parseManifest(text)
    // Check the literal entries read by feedProblems before it opens any URL.
    const listed = [...text.matchAll(/^  - url: (.+)$/gm)].map((match) => match[1])
    if (
      listed.length !== urls.length ||
      manifest.files.length !== urls.length ||
      urls.some((url, i) => listed[i] !== url || manifest.files[i].url !== url)
    ) {
      throw new Error(`${feed}: expected local URLs ${urls.join(', ')}`)
    }
    if (feed === 'latest-mac.yml') {
      const { errors } = validateManifest(manifest, { requireMinimumSystemVersion: true })
      if (errors.length) throw new Error(feed + ': ' + errors.join('; '))
    }
  }
  const problems = feedProblems(dir, version, names)
  if (problems.length) throw new Error(problems.join('; '))
}

function checkChannel(dir, version, names, target) {
  const { full, delta, releases, legacyReleases } = assetNames(target, version)
  const staged = names.includes(delta) ? [full, delta] : [full]
  const read = (name) => readFileSync(path.join(dir, name), 'utf8')
  let assets
  try {
    assets = JSON.parse(read(releases)).Assets
  } catch (error) {
    throw new Error(releases + ': ' + error.message, { cause: error })
  }
  if (!Array.isArray(assets)) throw new Error(releases + ': expected Assets array')
  const legacy = read(legacyReleases)
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(/\s+/))
  function checkName(index, name, listedVersion) {
    const v = /^MemryNote-(\d+\.\d+\.\d+)-/.exec(name)?.[1]
    const channel = v && assetNames(target, v)
    if (
      !channel ||
      (name !== channel.full && name !== channel.delta) ||
      (listedVersion !== undefined && listedVersion !== v) ||
      (!staged.includes(name) && v.localeCompare(version, 'en', { numeric: true }) >= 0)
    ) {
      throw new Error(`${index}: unexpected package ${name}`)
    }
  }
  for (const entry of assets) checkName(releases, entry?.FileName, entry?.Version)
  for (const [, name] of legacy) checkName(legacyReleases, name)
  for (const name of staged) {
    const bytes = readFileSync(path.join(dir, name))
    const digest = (algorithm) => createHash(algorithm).update(bytes).digest('hex').toUpperCase()
    const sha1 = digest('sha1')
    const entries = assets.filter((entry) => entry.FileName === name)
    const entry = entries[0]
    if (
      entries.length !== 1 ||
      entry.Size !== bytes.length ||
      entry.Version !== version ||
      entry.Type !== (name === full ? 'Full' : 'Delta') ||
      entry.SHA1?.toUpperCase() !== sha1 ||
      entry.SHA256?.toUpperCase() !== digest('sha256')
    ) {
      throw new Error(`${releases}: missing, duplicate or inconsistent ${name}`)
    }
    const rows = legacy.filter((row) => row[1] === name)
    if (
      rows.length !== 1 ||
      rows[0].length !== 3 ||
      rows[0][0].toUpperCase() !== sha1 ||
      rows[0][2] !== String(bytes.length)
    ) {
      throw new Error(`${legacyReleases}: missing, duplicate or inconsistent ${name}`)
    }
  }
}

export function candidateFiles(version, input) {
  const [, year, month, day, suffix] = /^(\d{4})\.(\d{1,2})(\d{2})\.([1-9]\d*)$/.exec(version) ?? []
  const tag = `v${year}-${month?.padStart(2, '0')}-${day}${suffix === '1' ? '' : '.' + suffix}`
  if (!year || calendarVersion(tag) !== version) {
    throw new Error('Expected the calendar app version of the prebuilt candidate')
  }
  const dir = path.resolve(input)
  try {
    if (!lstatSync(dir).isDirectory()) throw new Error('expected a directory, not a link or file')
    const names = readdirSync(dir).toSorted()
    assertPublishable(names)
    const { missing, unexpected } = checkAssetSet(names, releaseAssets(version))
    if (missing.length || unexpected.length)
      throw new Error(`missing: ${missing.join(', ')}; unexpected: ${unexpected.join(', ')}`)
    const files = names.map((name) => path.join(dir, name))
    for (const file of files) {
      const stat = lstatSync(file)
      if (!stat.isFile() || !stat.size) throw new Error(`${file}: expected a nonempty regular file`)
      accessSync(file, constants.R_OK)
    }
    checkBridges(dir, version, names)
    for (const target of Object.keys(TARGETS)) checkChannel(dir, version, names, target)
    return files
  } catch (error) {
    throw new Error(`${version} --assets ${dir}: ${error.message}`, { cause: error })
  }
}
