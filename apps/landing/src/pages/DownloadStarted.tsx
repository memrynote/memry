import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { Helmet } from 'react-helmet-async'
import { Link } from 'react-router'
import { ArrowUpRight, Heart } from 'lucide-react'
import { StarAppeal } from '@/components/StarAppeal'
import { BrandGlyph } from '@/components/layout/SocialLinks'
import { NewsletterSignup } from '@/components/site/NewsletterSignup'
import { Mascot } from '@/components/ui/mascot'
import { trackLandingEvent } from '@/lib/analytics'
import { DISCORD_URL, DOCS_URL } from '@/lib/constants'
import { downloadHref, parseDownloadPlatform } from '@/lib/download'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { V2EyebrowBadge, V2PageHero } from '@/v2/components/V2InnerPrimitives'
import { DownloadGlyph, RailChapter } from '@/v2/components/V2Primitives'

const subscribeNone = () => () => {}
const readPlatform = () =>
  parseDownloadPlatform(new URLSearchParams(window.location.search).get('platform'))

/**
 * /download/thanks?platform=…: the /download build buttons land here. The page starts the
 * installer itself, so the visitor reads the next steps while it downloads. Unlisted
 * (noindex, not in PAGE_META or the sitemap). The platform is read on the client only:
 * the prerendered shell has no query string, and the server snapshot keeps hydration
 * matching it.
 */
export function DownloadStartedPage() {
  const platform = useSyncExternalStore(subscribeNone, readPlatform, () => null)
  // StrictMode runs effects twice in development; one visit starts one download.
  const started = useRef(false)

  useEffect(() => {
    if (!platform || started.current) return
    started.current = true
    // /api/download 302s to the release asset, which GitHub serves as an attachment,
    // so the browser downloads it and this page stays put.
    window.location.assign(downloadHref(platform))
  }, [platform])

  return (
    <>
      <Helmet>
        <title>Your download has started — memrynote</title>
        <meta name="robots" content="noindex" />
      </Helmet>

      <V2PageShell>
        {({ theme }) => (
          <>
            <V2PageHero
              compact
              badge={
                <V2EyebrowBadge tone="warm" icon={<DownloadGlyph width={13} height={13} />}>
                  Welcome to memrynote
                </V2EyebrowBadge>
              }
              line1="Your download"
              line2="has started."
              subtitle="While you wait, can I ask a small favor?"
              microcopy={
                platform ? (
                  <>
                    Didn’t start?{' '}
                    <a
                      href={downloadHref(platform)}
                      onClick={() =>
                        trackLandingEvent(
                          'landing_download_click',
                          `download:${platform}:thanks-retry`
                        )
                      }
                      className="font-medium text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-4 hover:decoration-[var(--v2-ink)]"
                    >
                      Download again
                    </a>
                  </>
                ) : (
                  <Link
                    to="/download"
                    className="font-medium text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-4 hover:decoration-[var(--v2-ink)]"
                  >
                    Pick your build
                  </Link>
                )
              }
            />

            <StarAppeal placement="download" />
            <RailChapter bodyClassName="px-5 sm:px-8 lg:px-12 py-14 sm:py-20">
              <div className="grid w-full max-w-[1030px] grid-cols-1 gap-4 md:grid-cols-3">
                <LinkCard
                  href={DISCORD_URL}
                  target="discord"
                  art={<DiscordArt />}
                  tint="bg-[var(--v2-badge-lilac-bg)]"
                  title="Join the Discord"
                  description="Get help, share your setup, and tell us what to build next."
                />

                <section className="flex flex-col rounded-[24px] border border-[var(--v2-rule)] bg-[var(--v2-tile)] p-3 text-start">
                  <CardArt tint="bg-[var(--v2-badge-peach-bg)]">
                    <Mascot
                      src={theme === 'dark' ? '/mascots/inbox-dark.webp' : '/mascots/inbox.webp'}
                      className="size-28"
                    />
                  </CardArt>
                  <div className="px-3 pb-3 pt-5">
                    <h2 className="text-[18px] font-semibold leading-6 tracking-[-0.01em] text-[var(--v2-ink)]">
                      Subscribe to updates
                    </h2>
                    <NewsletterSignup
                      location="download-thanks"
                      variant="v2"
                      label="New releases and product news, straight to your inbox."
                      className="mt-1.5 max-w-none"
                    />
                  </div>
                </section>

                <LinkCard
                  href={`${DOCS_URL}/guide/first-run`}
                  target="docs"
                  art={
                    <Mascot
                      src={theme === 'dark' ? '/mascots/notes-dark.webp' : '/mascots/notes.webp'}
                      className="size-28"
                    />
                  }
                  tint="bg-[var(--v2-badge-sage-bg)]"
                  title="Read the docs"
                  description="Set up your vault, import your notes, and learn the shortcuts."
                />
              </div>
            </RailChapter>
          </>
        )}
      </V2PageShell>
    </>
  )
}

function CardArt({ tint, children }: { tint: string; children: ReactNode }) {
  return (
    <div
      aria-hidden="true"
      className={`grid aspect-[16/10] place-items-center overflow-hidden rounded-[16px] ${tint}`}
    >
      {children}
    </div>
  )
}

function LinkCard({
  href,
  target,
  art,
  tint,
  title,
  description
}: {
  href: string
  target: string
  art: ReactNode
  tint: string
  title: string
  description: string
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => trackLandingEvent('landing_external_click', `download-thanks:${target}`)}
      className="group flex flex-col rounded-[24px] border border-[var(--v2-rule)] bg-[var(--v2-tile)] p-3 text-start transition-[border-color,transform] duration-200 hover:-translate-y-0.5 hover:border-[var(--v2-rule-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
    >
      <CardArt tint={tint}>{art}</CardArt>
      <div className="px-3 pb-3 pt-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[18px] font-semibold leading-6 tracking-[-0.01em] text-[var(--v2-ink)]">
            {title}
          </h2>
          <ArrowUpRight
            aria-hidden="true"
            className="size-4 shrink-0 text-[var(--v2-ink-soft)] transition-transform duration-200 motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:translate-x-0.5 rtl:-scale-x-100"
          />
        </div>
        <p className="mt-1.5 text-[14px] leading-[22px] text-[var(--v2-ink-soft)]">{description}</p>
        <span className="sr-only"> (opens in a new tab)</span>
      </div>
    </a>
  )
}

function DiscordArt() {
  return (
    <div className="relative flex items-center">
      <span className="grid size-20 -rotate-6 place-items-center rounded-[22px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
        <img src="/favicon.svg" alt="" width={119} height={96} className="h-10 w-auto" />
      </span>
      <span className="-ms-3 mt-8 grid size-20 rotate-6 place-items-center rounded-[22px] bg-[#5865F2] text-white shadow-[0_10px_24px_rgb(88_101_242/0.3)]">
        <BrandGlyph name="Discord" className="size-10" />
      </span>
      <Heart
        strokeWidth={2.2}
        className="absolute -end-5 -top-5 size-6 rotate-12 fill-[var(--v2-accent)]/20 text-[var(--v2-accent)]"
      />
    </div>
  )
}
