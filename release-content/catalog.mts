export type ChangelogPlatform = 'desktop' | 'ios'

export type ChangelogCategory = 'new' | 'improved' | 'fixed'

export interface ChangelogMediaItem {
  readonly src: string
  readonly darkSrc?: string
  readonly alt: string
  readonly badge?: 'GIF'
}

export interface ChangelogChangeItem {
  readonly lead?: string
  readonly text: string
}

export interface ChangelogCategoryGroup {
  readonly category: ChangelogCategory
  readonly items: readonly [ChangelogChangeItem, ...ChangelogChangeItem[]]
}

export interface ChangelogPlatformNotes {
  readonly platform: ChangelogPlatform
  readonly media?: readonly ChangelogMediaItem[]
  readonly groups: readonly [ChangelogCategoryGroup, ...ChangelogCategoryGroup[]]
}

export interface ChangelogRelease {
  readonly tag: string
  readonly version: string
  readonly date: string
  readonly displayDate: string
  readonly title: string
  readonly githubUrl: string
  readonly appVersion?: string
  readonly shipped?: readonly { title: string; caption: string }[]
  readonly compareLabel?: string
  readonly compareUrl?: string
  readonly heroMedia?: ChangelogMediaItem
  readonly platforms: readonly [ChangelogPlatformNotes, ...ChangelogPlatformNotes[]]
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function label(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function image(path: unknown) {
  return label(path) && /^\/(?:[\w-]+\/)+[\w.-]+\.(?:gif|webp|png|jpe?g)$/.test(path)
}

function media(value: unknown) {
  return (
    record(value) &&
    image(value.src) &&
    label(value.alt) &&
    (value.darkSrc === undefined || image(value.darkSrc)) &&
    (value.badge === undefined || value.badge === 'GIF')
  )
}

function platform(value: unknown) {
  return (
    record(value) &&
    (value.platform === 'desktop' || value.platform === 'ios') &&
    (value.media === undefined || (Array.isArray(value.media) && value.media.every(media))) &&
    Array.isArray(value.groups) &&
    value.groups.length > 0 &&
    value.groups.every(
      (group: unknown) =>
        record(group) &&
        (group.category === 'new' || group.category === 'improved' || group.category === 'fixed') &&
        Array.isArray(group.items) &&
        group.items.length > 0 &&
        group.items.every(
          (item: unknown) =>
            record(item) && label(item.text) && (item.lead === undefined || label(item.lead))
        )
    )
  )
}

function release(value: unknown): value is ChangelogRelease {
  if (
    !record(value) ||
    !label(value.tag) ||
    !label(value.date) ||
    !/^\d{4}-\d\d-\d\d$/.test(value.date) ||
    !Number.isFinite(Date.parse(value.date)) ||
    new Date(value.date).toISOString().slice(0, 10) !== value.date ||
    !label(value.title) ||
    !label(value.version) ||
    !label(value.displayDate) ||
    !Array.isArray(value.platforms) ||
    !value.platforms.length ||
    !value.platforms.every(platform)
  )
    return false

  const repo = 'https://github.com/memrynote/memry'
  const desktop = value.platforms.some((p) => p.platform === 'desktop')
  const validSource = desktop
    ? /^v\d{4}-\d\d-\d\d(?:\.\d+)?$/.test(value.tag) &&
      label(value.appVersion) &&
      value.githubUrl === repo + '/releases/tag/' + value.tag
    : /^ios-[\d.]+-\d+$/.test(value.tag) &&
      value.appVersion === undefined &&
      label(value.githubUrl) &&
      value.githubUrl.startsWith(repo + '/commit/') &&
      /^[a-f0-9]{40}$/.test(value.githubUrl.slice((repo + '/commit/').length))
  return (
    validSource &&
    (value.heroMedia === undefined || media(value.heroMedia)) &&
    (value.compareLabel === undefined
      ? value.compareUrl === undefined
      : label(value.compareLabel) &&
        value.compareUrl === repo + '/compare/' + value.compareLabel) &&
    (value.shipped === undefined ||
      (Array.isArray(value.shipped) &&
        value.shipped.every(
          (item: unknown) => record(item) && label(item.title) && label(item.caption)
        )))
  )
}

export function parseCatalog(input: unknown): readonly [ChangelogRelease, ...ChangelogRelease[]] {
  if (!Array.isArray(input) || !input.every(release)) throw new Error('Invalid release content')
  const [first, ...rest] = input
  if (
    !first ||
    new Set(input.map((row) => row.tag)).size !== input.length ||
    rest.some((row, index) => row.date > input[index].date)
  )
    throw new Error('Expected unique releases, newest first')
  return [first, ...rest]
}

export function desktopCatalog(
  published: readonly ChangelogRelease[],
  draft: unknown,
  installed: string
) {
  const candidate = Array.isArray(draft) && draft.length ? parseCatalog(draft)[0] : undefined
  const rows = published.filter((row) => row.appVersion)
  if (candidate?.appVersion === installed && !rows.some((row) => row.tag === candidate.tag)) {
    rows.unshift(candidate)
  }
  return rows
}
