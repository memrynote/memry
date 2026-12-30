import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseCatalog } from '../../release-content/catalog.mts'
import { appVersionFromReleaseTag } from '../release-utils.mjs'
import { isMain } from './is-main.mjs'

const repo = 'https://github.com/memrynote/memry'
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))

function save(path, data) {
  const temporary = path + '.' + process.pid + '.tmp'
  writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n')
  renameSync(temporary, path)
}

function dated(date) {
  return {
    date,
    displayDate: new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC'
    })
  }
}

function content(input, platform) {
  const { title, heroMedia, shipped, groups, media } = input
  return { title, heroMedia, shipped, platforms: [{ platform, groups, media }] }
}

// Writes local reviewable files only. Kraken verifies the distribution evidence.
export function updateContent(directory, action, input, evidence) {
  const staged = join(directory, 'desktop.json')
  const catalog = join(directory, 'published.json')
  const published = parseCatalog(read(catalog))
  let row
  if (action === 'prepare-desktop') {
    const { tag } = input
    const appVersion = appVersionFromReleaseTag(tag)
    const candidate = {
      tag,
      version: tag,
      appVersion,
      ...dated(tag.slice(1, 11)),
      githubUrl: repo + '/releases/tag/' + tag,
      ...content(input, 'desktop')
    }
    if (published.some((item) => item.tag === tag)) throw new Error('Already published: ' + tag)
    save(staged, parseCatalog([candidate]))
    return
  }
  if (action === 'record-desktop') {
    const [candidate] = parseCatalog(read(staged))
    if (
      input.tagName !== candidate.tag ||
      input.isDraft !== false ||
      input.isPrerelease !== false ||
      !input.publishedAt ||
      candidate.appVersion !== appVersionFromReleaseTag(input.tagName)
    ) {
      throw new Error('Expected the staged public desktop release')
    }
    row = { ...candidate, ...dated(input.publishedAt.slice(0, 10)) }
  } else if (action === 'record-ios') {
    const { version, build, sha } = input
    if (
      !evidence ||
      evidence.version !== version ||
      evidence.build !== build ||
      evidence.sha !== sha ||
      evidence.processingState !== 'VALID' ||
      evidence.externalBuildState !== 'IN_BETA_TESTING' ||
      !/^\d+\.\d+\.\d+$/.test(version) ||
      !/^\d+$/.test(build) ||
      !/^[a-f0-9]{40}$/.test(sha)
    ) {
      throw new Error('Expected this exact build in external TestFlight testing')
    }
    row = {
      tag: 'ios-' + version + '-' + build,
      version: 'iOS ' + version + ' (' + build + ')',
      ...dated(evidence.date),
      githubUrl: repo + '/commit/' + sha,
      ...content(input, 'ios')
    }
  } else {
    throw new Error('Use prepare-desktop, record-desktop or record-ios')
  }
  const previous = published.find((item) => item.tag === row.tag)
  if (previous && previous.githubUrl !== row.githubUrl) throw new Error('Release source changed')
  const next = [row, ...published.filter((item) => item.tag !== row.tag)]
  next.sort(
    (a, b) => b.date.localeCompare(a.date) || b.tag.localeCompare(a.tag, 'en', { numeric: true })
  )
  save(catalog, parseCatalog(next))
}

if (isMain(import.meta)) {
  const [action, source, evidence] = process.argv.slice(2)
  updateContent('release-content', action, read(source), evidence ? read(evidence) : undefined)
}
