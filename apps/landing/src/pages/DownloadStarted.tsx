import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { Helmet } from 'react-helmet-async'
import { Link } from 'react-router'
import { ArrowUpRight, Heart } from 'lucide-react'
import { Container } from '@/components/layout/Container'
import { BrandGlyph } from '@/components/layout/SocialLinks'
import { NewsletterSignup } from '@/components/site/NewsletterSignup'
import { Mascot } from '@/components/ui/mascot'
import { trackLandingEvent } from '@/lib/analytics'
import { DISCORD_URL, DOCS_URL } from '@/lib/constants'
import { downloadHref, parseDownloadPlatform } from '@/lib/download'
import { cn } from '@/lib/utils'

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 focus-visible:ring-offset-2 focus-visible:ring-offset-paper'

const TEXT_LINK = cn(
  'rounded-sm text-ink underline decoration-ink/25 underline-offset-[3px] transition-colors hover:decoration-ink',
  FOCUS_RING
)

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
      <Container className="pb-24 pt-28 md:pb-32 md:pt-36">
        <header className="mx-auto flex max-w-2xl flex-col items-center text-center">
          <p className="font-mono-accent text-[11px] uppercase tracking-[0.3em] text-muted">
            Welcome to memrynote
          </p>
          {/* Weight, leading and tracking need `!`: the base h1 rule is unlayered. */}
          <h1 className="mt-5 text-[clamp(2.25rem,5vw,3.5rem)] font-[650]! leading-[1.05]! tracking-[-0.04em]! text-ink">
            Your download has started
          </h1>
          <p className="mt-5 max-w-lg text-balance text-[16px] leading-6 text-muted md:text-[18px] md:leading-7">
            While memrynote downloads, here are a few ways to get started.
          </p>
          <p className="mt-4 text-[14px] leading-5 text-muted">
            {platform ? (
              <>
                Didn&rsquo;t start?{' '}
                <a
                  href={downloadHref(platform)}
                  onClick={() =>
                    trackLandingEvent('landing_download_click', `download:${platform}:thanks-retry`)
                  }
                  className={TEXT_LINK}
                >
                  Download again
                </a>
              </>
            ) : (
              <Link to="/download" className={TEXT_LINK}>
                Pick your build
              </Link>
            )}
          </p>
        </header>

        <div className="mx-auto mt-14 grid max-w-6xl gap-4 md:mt-20 md:grid-cols-3">
          <LinkCard
            href={DISCORD_URL}
            target="discord"
            art={<DiscordArt />}
            tint="bg-tint-lilac"
            title="Join the Discord"
            description="Get help, share your setup, and tell us what to build next."
          />
          <section className={CARD}>
            <CardArt tint="bg-tint-peach">
              <Mascot src="/mascots/inbox.webp" className="size-28" />
            </CardArt>
            <div className="px-3 pb-3 pt-5">
              <CardTitle>Subscribe to updates</CardTitle>
              <NewsletterSignup
                location="download-thanks"
                label="New releases and product news, straight to your inbox."
                className="mt-1.5 max-w-none"
              />
            </div>
          </section>
          <LinkCard
            href={`${DOCS_URL}/guide/first-run`}
            target="docs"
            art={<Mascot src="/mascots/notes.webp" className="size-28" />}
            tint="bg-tint-sage"
            title="Read the docs"
            description="Set up your vault, import your notes, and learn the shortcuts."
          />
        </div>
      </Container>
    </>
  )
}

const CARD = 'flex flex-col rounded-2xl border border-border bg-paper-alt p-3'

function CardArt({ tint, children }: { tint: string; children: ReactNode }) {
  return (
    <div
      aria-hidden
      className={cn('grid aspect-[16/10] place-items-center overflow-hidden rounded-xl', tint)}
    >
      {children}
    </div>
  )
}

function CardTitle({ children }: { children: ReactNode }) {
  return (
    // Type sits on the span: the unlayered base h2 rule would beat utilities here.
    <h2>
      <span className="text-[18px] font-semibold leading-7 tracking-[-0.01em] text-ink">
        {children}
      </span>
    </h2>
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
      className={cn(CARD, 'group transition-colors hover:bg-paper-deep', FOCUS_RING)}
    >
      <CardArt tint={tint}>{art}</CardArt>
      <div className="px-3 pb-3 pt-5">
        <div className="flex items-center justify-between gap-3">
          <CardTitle>{title}</CardTitle>
          <ArrowUpRight
            aria-hidden
            className="size-4 shrink-0 text-muted transition-transform duration-200 motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:translate-x-0.5 rtl:-scale-x-100"
          />
        </div>
        <p className="mt-1.5 text-[14px] leading-[22px] text-muted">{description}</p>
        <span className="sr-only"> (opens in a new tab)</span>
      </div>
    </a>
  )
}

function DiscordArt() {
  return (
    <div className="relative flex items-center">
      <span className="grid size-20 -rotate-6 place-items-center rounded-[22px] border border-ink/10 bg-card shadow-[0_10px_24px_rgb(31_41_55/0.12)]">
        <img src="/favicon.svg" alt="" width={119} height={96} className="h-10 w-auto" />
      </span>
      <span className="-ms-3 mt-8 grid size-20 rotate-6 place-items-center rounded-[22px] bg-[#5865F2] text-white shadow-[0_10px_24px_rgb(88_101_242/0.3)]">
        <BrandGlyph name="Discord" className="size-10" />
      </span>
      <Heart
        strokeWidth={2.2}
        className="absolute -end-5 -top-5 size-6 rotate-12 fill-terracotta/20 text-terracotta"
      />
    </div>
  )
}
