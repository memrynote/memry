import { ChevronDown, ChevronUp } from 'lucide-react'
import type {
  ChangelogCategory,
  ChangelogMediaItem,
  ChangelogPlatform,
  ChangelogRelease
} from '@/lib/changelog'
import type { V2Theme } from '@/v2/types'

interface ChangelogReleaseRowProps {
  readonly release: ChangelogRelease
  readonly isLatest: boolean
  readonly isOpen: boolean
  readonly theme: V2Theme
  readonly onToggle: () => void
}

const PLATFORM_LABELS: Record<ChangelogPlatform, string> = {
  desktop: 'Desktop',
  ios: 'iOS'
}

const CATEGORY_LABELS: Record<ChangelogCategory, string> = {
  new: 'New',
  improved: 'Improved',
  fixed: 'Fixed'
}

function MediaFrame({
  media,
  theme,
  roundedClass,
  paired = false
}: {
  readonly media: ChangelogMediaItem
  readonly theme: V2Theme
  readonly roundedClass: string
  readonly paired?: boolean
}) {
  const src = theme === 'dark' && media.darkSrc ? media.darkSrc : media.src

  return (
    <div
      className={`relative overflow-hidden border border-[var(--v2-rule)] bg-[var(--v2-tile)] ${roundedClass} ${
        paired ? 'aspect-[4/3]' : ''
      }`}
    >
      <img
        src={src}
        alt={media.alt}
        loading="lazy"
        className={paired ? 'block size-full object-cover object-top' : 'block h-auto w-full'}
      />
      {media.badge === 'GIF' && (
        <span
          aria-hidden="true"
          className="v2-font-mono pointer-events-none absolute end-3 bottom-3 inline-flex h-6 items-center gap-1.25 rounded-[6px] bg-[#171717]/80 px-2 text-[10.5px] font-medium leading-3.5 text-white"
        >
          <svg width="8" height="8" viewBox="0 0 12 12" className="shrink-0">
            <path d="M2.5 1.8L10.5 6L2.5 10.2V1.8Z" fill="currentColor" />
          </svg>
          <span>GIF</span>
        </span>
      )}
    </div>
  )
}

export function ChangelogReleaseRow({
  release,
  isLatest,
  isOpen,
  theme,
  onToggle
}: ChangelogReleaseRowProps) {
  const panelId = `changelog-panel-${release.tag}`
  const desktopIndex = release.platforms.findIndex((entry) => entry.platform === 'desktop')
  const compareTargetIndex = desktopIndex >= 0 ? desktopIndex : release.platforms.length - 1

  if (!isOpen) {
    return (
      <article id={release.tag} className="scroll-mt-24 border-t border-[var(--v2-rule)]">
        <div className="flex items-center gap-4 transition-colors hover:bg-[color-mix(in_oklab,var(--v2-ink)_2%,transparent)]">
          <button
            type="button"
            aria-expanded={false}
            aria-controls={panelId}
            onClick={onToggle}
            className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1.5 py-5.5 text-start focus-visible:rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] md:flex-row md:items-center md:gap-14"
          >
            <div className="flex items-center justify-between gap-3 md:w-42 md:shrink-0 md:flex-col md:items-start md:gap-0.5">
              <span className="flex items-center gap-1.75">
                {isLatest && (
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-[var(--v2-accent)]"
                  />
                )}
                <span className="v2-font-mono text-[13.5px] font-medium leading-4.5 text-[var(--v2-ink)]">
                  {release.version}
                </span>
                {isLatest && (
                  <span className="text-[11.5px] font-medium text-[var(--v2-ink-soft)]">
                    Latest
                  </span>
                )}
              </span>

              <span className="flex items-center gap-2 md:block">
                <time
                  dateTime={release.date}
                  className="text-[12.5px] leading-4 text-[var(--v2-ink-faint)]"
                >
                  {release.displayDate}
                </time>
                <ChevronDown
                  className="size-3.5 text-[var(--v2-ink-faint)] md:hidden"
                  aria-hidden="true"
                />
              </span>
            </div>

            <h2 className="min-w-0 flex-1 text-[15.5px] font-medium leading-5.5 tracking-[-0.015em] text-[var(--v2-ink)]">
              {release.title}
            </h2>
          </button>

          <a
            href={release.githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`View ${release.version} on GitHub`}
            className="hidden shrink-0 items-center gap-0.5 text-[12.5px] leading-4 text-[var(--v2-ink-faint)] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] md:inline-flex"
          >
            <span>GitHub</span>
            <span aria-hidden="true">↗</span>
          </a>

          <button
            type="button"
            aria-expanded={false}
            aria-controls={panelId}
            aria-label={`Expand ${release.version}`}
            onClick={onToggle}
            className="hidden size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-[var(--v2-ink-faint)] transition-colors hover:bg-[var(--v2-tile)] hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] md:inline-flex"
          >
            <ChevronDown className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </article>
    )
  }

  return (
    <article
      id={release.tag}
      className="scroll-mt-24 border-t border-[var(--v2-rule)] pt-10 pb-12 sm:pt-12 sm:pb-14"
    >
      <div className="flex flex-col gap-5 md:flex-row md:items-start md:gap-14">
        <div className="flex flex-wrap items-center justify-between gap-2 md:sticky md:top-20 md:w-42 md:shrink-0 md:flex-col md:items-start md:justify-start md:gap-1.5 md:pt-1">
          <div className="flex items-center gap-1.75">
            {isLatest && (
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-[var(--v2-accent)]"
              />
            )}
            <span className="v2-font-mono text-[14px] font-semibold leading-5 text-[var(--v2-ink)]">
              {release.version}
            </span>
            {isLatest && (
              <span className="text-[12px] font-medium text-[var(--v2-ink-soft)]">Latest</span>
            )}
          </div>

          <div className="flex items-center gap-3 md:flex-col md:items-start md:gap-1.5">
            <time
              dateTime={release.date}
              className="text-[13px] leading-4.5 text-[var(--v2-ink-faint)]"
            >
              {release.displayDate}
            </time>
            <a
              href={release.githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`View ${release.version} on GitHub`}
              className="inline-flex items-center gap-0.5 text-[13px] leading-4.5 text-[var(--v2-ink-faint)] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <span>GitHub</span>
              <span aria-hidden="true">↗</span>
            </a>
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-7">
          <button
            type="button"
            aria-expanded={true}
            aria-controls={panelId}
            onClick={onToggle}
            className="group flex w-full cursor-pointer items-center justify-between gap-4 text-start focus-visible:rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            <h2 className="text-[22px] font-semibold leading-7.5 tracking-[-0.025em] text-[var(--v2-ink)] sm:text-[24px]">
              {release.title}
            </h2>
            <span
              aria-hidden="true"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] text-[var(--v2-ink-faint)] transition-colors group-hover:bg-[var(--v2-tile)] group-hover:text-[var(--v2-ink)]"
            >
              <ChevronUp className="size-3.75" strokeWidth={1.9} />
            </span>
          </button>

          <div id={panelId} className="flex flex-col gap-7">
            {release.heroMedia && (
              <MediaFrame media={release.heroMedia} theme={theme} roundedClass="rounded-[12px]" />
            )}

            {release.platforms.map((platformNotes, platformIndex) => {
              const showCompare =
                platformIndex === compareTargetIndex &&
                Boolean(release.compareLabel) &&
                Boolean(release.compareUrl)

              return (
                <section
                  key={platformNotes.platform}
                  aria-label={`${release.version} ${PLATFORM_LABELS[platformNotes.platform]}`}
                  className={
                    platformIndex > 0
                      ? 'flex flex-col gap-5 border-t border-[var(--v2-rule)] pt-7'
                      : 'flex flex-col gap-5.5'
                  }
                >
                  <span className="v2-font-mono text-[11.5px] font-medium leading-4 tracking-[0.06em] uppercase text-[var(--v2-ink-faint)]">
                    {PLATFORM_LABELS[platformNotes.platform]}
                  </span>

                  {platformNotes.media && platformNotes.media.length > 0 && (
                    <div
                      className={
                        platformNotes.media.length >= 2
                          ? 'grid grid-cols-1 gap-3 sm:grid-cols-2'
                          : 'grid grid-cols-1 gap-3'
                      }
                    >
                      {platformNotes.media.map((item) => (
                        <MediaFrame
                          key={item.src}
                          media={item}
                          theme={theme}
                          roundedClass="rounded-[11px]"
                          paired={(platformNotes.media?.length ?? 0) >= 2}
                        />
                      ))}
                    </div>
                  )}

                  {platformNotes.groups.map((group) => (
                    <div key={group.category} className="flex flex-col gap-2">
                      <h3 className="text-[13.5px] font-semibold leading-4.5 text-[var(--v2-ink)]">
                        {CATEGORY_LABELS[group.category]}
                      </h3>
                      <ul className="flex flex-col gap-2">
                        {group.items.map((item) => (
                          <li
                            key={`${group.category}-${item.lead ?? ''}-${item.text}`}
                            className="text-[14.5px] leading-5.5 text-[var(--v2-ink-soft)]"
                          >
                            {item.lead ? (
                              <>
                                <span className="font-medium text-[var(--v2-ink)]">
                                  {item.lead}
                                </span>{' '}
                              </>
                            ) : null}
                            {item.text}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}

                  {showCompare && release.compareLabel && release.compareUrl && (
                    <div className="flex flex-wrap items-center gap-2.5 pt-1">
                      <span className="v2-font-mono text-[11.5px] font-medium leading-4 text-[var(--v2-ink-faint)]">
                        DEV
                      </span>
                      <a
                        href={release.compareUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="v2-font-mono inline-flex items-center gap-1 text-[12px] leading-4.5 text-[var(--v2-ink-soft)] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                      >
                        <span>{release.compareLabel}</span>
                        <span aria-hidden="true">↗</span>
                      </a>
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        </div>
      </div>
    </article>
  )
}
