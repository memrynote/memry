import { useCallback, useRef, useState, useSyncExternalStore } from 'react'
import { Helmet } from 'react-helmet-async'
import { Rss } from 'lucide-react'
import { BrandGlyph } from '@/components/layout/SocialLinks'
import { PageHead } from '@/components/shared/PageHead'
import { trackLandingEvent } from '@/lib/analytics'
import { CHANGELOG_RELEASES, CHANGELOG_RSS_PATH } from '@/lib/changelog'
import { DISCORD_URL, GITHUB_URL, REDDIT_URL, TWITTER_DEV_URL } from '@/lib/constants'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { ChangelogReleaseRow } from '@/v2/pages/changelog/ChangelogReleaseRow'
import { GetUpdatesModal } from '@/v2/pages/changelog/GetUpdatesModal'

const RELEASE_TAGS = new Set(CHANGELOG_RELEASES.map((release) => release.tag))
const LATEST_RELEASE_TAG = CHANGELOG_RELEASES[0].tag

const CHANGELOG_SOCIALS = [
  { label: 'X', glyph: 'X', href: TWITTER_DEV_URL },
  { label: 'Discord', glyph: 'Discord', href: DISCORD_URL },
  { label: 'Reddit', glyph: 'Reddit', href: REDDIT_URL }
] as const

function subscribeHashChange(callback: () => void): () => void {
  window.addEventListener('hashchange', callback)
  return () => window.removeEventListener('hashchange', callback)
}

function getHashReleaseTag(): string | null {
  const raw = window.location.hash.replace(/^#/, '')
  return raw && RELEASE_TAGS.has(raw) ? raw : null
}

function getServerHashReleaseTag(): string | null {
  return null
}

export function ChangelogPage() {
  const hashTag = useSyncExternalStore(
    subscribeHashChange,
    getHashReleaseTag,
    getServerHashReleaseTag
  )
  const [openOverrides, setOpenOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const [updatesOpen, setUpdatesOpen] = useState(false)
  const updatesTriggerRef = useRef<HTMLButtonElement>(null)

  const handleCloseUpdates = useCallback(() => {
    setUpdatesOpen(false)
  }, [])

  const isReleaseOpen = (tag: string): boolean => {
    const override = openOverrides.get(tag)
    if (override !== undefined) return override
    return tag === LATEST_RELEASE_TAG || tag === hashTag
  }

  const toggleRelease = (tag: string) => {
    setOpenOverrides((previous) => {
      const next = new Map(previous)
      const currentlyOpen = previous.get(tag) ?? (tag === LATEST_RELEASE_TAG || tag === hashTag)
      next.set(tag, !currentlyOpen)
      return next
    })
  }

  return (
    <>
      <PageHead page="changelog" />
      <Helmet>
        <link
          rel="alternate"
          type="application/rss+xml"
          title="memrynote Changelog"
          href={CHANGELOG_RSS_PATH}
        />
      </Helmet>

      <V2PageShell>
        {({ theme }) => (
          <>
            <div className="mx-auto w-full max-w-[920px] px-5 pt-12 pb-20 sm:px-8 sm:pt-16 sm:pb-24">
              <header className="flex flex-col gap-5 pb-10 sm:flex-row sm:items-end sm:justify-between">
                <div className="flex flex-col gap-2">
                  <h1 className="text-[34px] font-semibold leading-10.5 tracking-[-0.035em] text-[var(--v2-ink)] sm:text-[38px]">
                    Changelog
                  </h1>
                  <p className="text-[15px] leading-5.5 text-[var(--v2-ink-soft)]">
                    New updates and improvements to memrynote.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3.5">
                  <div className="flex items-center gap-3">
                    {CHANGELOG_SOCIALS.map((social) => (
                      <a
                        key={social.label}
                        href={social.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={social.label}
                        title={social.label}
                        onClick={() =>
                          trackLandingEvent(
                            'landing_external_click',
                            `changelog:${social.label.toLowerCase()}`
                          )
                        }
                        className="inline-flex items-center justify-center text-[var(--v2-ink-soft)] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                      >
                        <BrandGlyph
                          name={social.glyph}
                          className={social.glyph === 'X' ? 'size-3.5' : 'size-3.75'}
                        />
                      </a>
                    ))}
                  </div>

                  <span aria-hidden="true" className="h-4 w-px shrink-0 bg-[var(--v2-rule)]" />

                  <a
                    href={CHANGELOG_RSS_PATH}
                    className="inline-flex items-center gap-1.25 text-[var(--v2-ink-soft)] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                  >
                    <Rss className="size-3.25 shrink-0" strokeWidth={2} aria-hidden="true" />
                    <span className="v2-font-mono text-[12px] leading-4">RSS</span>
                  </a>

                  <button
                    ref={updatesTriggerRef}
                    type="button"
                    onClick={() => setUpdatesOpen(true)}
                    className="inline-flex h-8 cursor-pointer items-center rounded-[8px] bg-[var(--v2-ink)] px-3.25 text-[13px] font-medium leading-4 text-[var(--v2-paper)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                  >
                    Get updates
                  </button>
                </div>
              </header>

              <div className="border-b border-[var(--v2-rule)]">
                {CHANGELOG_RELEASES.map((release, index) => (
                  <ChangelogReleaseRow
                    key={release.tag}
                    release={release}
                    isLatest={index === 0}
                    isOpen={isReleaseOpen(release.tag)}
                    theme={theme}
                    onToggle={() => toggleRelease(release.tag)}
                  />
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-7">
                <a
                  href={`${GITHUB_URL}/releases`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-[13px] leading-4.5 text-[var(--v2-ink-faint)] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                >
                  <span>All releases on GitHub</span>
                  <span aria-hidden="true">↗</span>
                </a>
                <a
                  href={CHANGELOG_RSS_PATH}
                  className="v2-font-mono text-[12px] leading-4.5 text-[var(--v2-ink-faint)] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                >
                  {CHANGELOG_RSS_PATH}
                </a>
              </div>
            </div>

            <GetUpdatesModal
              open={updatesOpen}
              onClose={handleCloseUpdates}
              returnFocusRef={updatesTriggerRef}
            />
          </>
        )}
      </V2PageShell>
    </>
  )
}
