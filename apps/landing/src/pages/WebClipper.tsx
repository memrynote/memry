import { useCallback, useState } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { trackLandingEvent } from '@/lib/analytics'
import { CHROME_WEBSTORE_URL, FIREFOX_ADDONS_URL } from '@/lib/constants'
import { V2HeroLightbox, type HeroLightboxImage } from '@/v2/components/V2HeroLightbox'
import {
  V2ArrowRightIcon,
  V2EyebrowBadge,
  V2PageHero,
  V2TwoColFaq,
  V2WorksWithStrip
} from '@/v2/components/V2InnerPrimitives'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { RailChapter } from '@/v2/components/V2Primitives'
import { useV2ReducedMotion } from '@/v2/reduced-motion'
import { WebClipperBentoSections } from '@/v2/pages/web-clipper/WebClipperBentoSections'
import {
  WEB_CLIPPER_FAQ,
  WEB_CLIPPER_INSTALL_HREF,
  WEB_CLIPPER_WORKS_WITH
} from '@/v2/pages/web-clipper/web-clipper-data'

function ClipperBadgeIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12" />
    </svg>
  )
}

function WebClipperHeroVisual() {
  const reducedMotion = useV2ReducedMotion()
  const [lightboxImage, setLightboxImage] = useState<HeroLightboxImage | null>(null)
  const closeLightbox = useCallback(() => setLightboxImage(null), [])

  return (
    <>
      <div className="mx-auto w-full max-w-[1030px]">
        <div className="overflow-hidden rounded-[16px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] shadow-[0_24px_64px_-22px_rgb(20_18_16/0.26),0_2px_8px_rgb(20_18_16/0.08)]">
          {/* Browser chrome header */}
          <div className="flex h-10 items-center justify-between border-b border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-4">
            <div className="flex items-center gap-2">
              <span className="size-3 rounded-full bg-[#FF5F57]" />
              <span className="size-3 rounded-full bg-[#FEBC2E]" />
              <span className="size-3 rounded-full bg-[#28C840]" />
            </div>
            <span className="v2-font-mono hidden text-[11.5px] text-[var(--v2-ink-faint)] sm:inline">
              memrynote web clipper · 127.0.0.1
            </span>
            <div className="flex items-center gap-2">
              <img
                src="/browsers/chrome.svg"
                alt="Chrome"
                width={16}
                height={16}
                className="size-4"
              />
              <img
                src="/browsers/firefox.svg"
                alt="Firefox"
                width={16}
                height={16}
                className="size-4"
              />
            </div>
          </div>

          {/* Real clipper + captured note showcase */}
          <div className="grid grid-cols-1 items-center gap-6 bg-[var(--v2-tile)] p-5 sm:p-8 lg:grid-cols-[1.45fr_0.9fr]">
            <button
              type="button"
              aria-label="Open full-size preview of clipped note in memrynote"
              onClick={() =>
                setLightboxImage({
                  src: '/screenshots/webclipper-front_white.webp',
                  alt: 'Clipped article saved cleanly as a note inside memrynote',
                  label: 'Clipped article inside memrynote',
                  width: 812,
                  height: 764
                })
              }
              className="group relative block w-full cursor-zoom-in overflow-hidden rounded-[12px] border border-[var(--v2-rule-strong)] bg-white shadow-[var(--v2-obj-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <img
                src="/screenshots/webclipper-front_white.webp"
                alt="Clipped article saved cleanly as a note inside memrynote"
                width={812}
                height={764}
                loading="eager"
                decoding="async"
                className="block w-full object-cover object-top"
              />
            </button>

            <button
              type="button"
              aria-label="Open full-size preview of memrynote Web Clipper popup"
              onClick={() =>
                setLightboxImage({
                  src: '/screenshots/web-clipper.webp',
                  alt: 'memrynote Web Clipper browser extension popup saving an article',
                  label: 'memrynote Web Clipper extension popup',
                  width: 400,
                  height: 602
                })
              }
              className="group relative mx-auto block w-full max-w-[300px] cursor-zoom-in overflow-hidden rounded-[12px] border border-[var(--v2-rule-strong)] bg-white shadow-[var(--v2-obj-shadow-lift)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <img
                src="/screenshots/web-clipper.webp"
                alt="memrynote Web Clipper browser extension popup saving an article"
                width={400}
                height={602}
                loading="eager"
                decoding="async"
                className="block w-full object-contain"
              />
            </button>
          </div>
        </div>
      </div>

      <V2HeroLightbox image={lightboxImage} reducedMotion={reducedMotion} onClose={closeLightbox} />
    </>
  )
}

function WebClipperFinalCta() {
  return (
    <RailChapter
      id="v2-cta"
      bodyClassName="px-5 sm:px-6 pt-28 sm:pt-40 lg:pt-48 pb-28 sm:pb-40 lg:pb-48"
    >
      <h2 className="flex flex-col items-center text-center text-[clamp(2rem,4.8vw,4rem)] font-medium leading-[1.06] tracking-[-0.04em]">
        <span className="text-[var(--v2-ink)]">Close the other tabs.</span>
        <span className="v2-two">Keep one calm place.</span>
      </h2>

      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-9">
        <Link
          to={WEB_CLIPPER_INSTALL_HREF}
          onClick={() =>
            trackLandingEvent('landing_nav_click', 'web-clipper:install-extension:closing')
          }
          className="v2-btn v2-btn-rainbow"
        >
          <span>Install extension</span>
          <V2ArrowRightIcon />
        </Link>
        <Link
          to="/download"
          onClick={() =>
            trackLandingEvent('landing_nav_click', 'download:desktop:web-clipper-closing')
          }
          className="v2-btn v2-btn-ghost"
        >
          <span>Download desktop app</span>
          <V2ArrowRightIcon />
        </Link>
      </div>

      <p className="pt-4 text-center text-[13px] leading-[18px] text-[var(--v2-ink-soft)]">
        Chrome &amp; Firefox · Pairs with memrynote for macOS, Windows and Linux
      </p>
    </RailChapter>
  )
}

export function WebClipperFeaturePage() {
  return (
    <>
      <PageHead page="webClipper" faqs={WEB_CLIPPER_FAQ} />
      <V2PageShell contentId="v2-web-clipper-content">
        <V2PageHero
          badge={
            <V2EyebrowBadge tone="warm" icon={<ClipperBadgeIcon />}>
              Web clipper for Chrome and Firefox
            </V2EyebrowBadge>
          }
          line1="Keep the page."
          line2="Close the tab."
          subtitle="One click saves the article you are reading, as clean text with its link, to your memrynote Inbox. The clipper talks only to the app on your computer."
          actions={
            <>
              <Link
                to={WEB_CLIPPER_INSTALL_HREF}
                onClick={() =>
                  trackLandingEvent('landing_nav_click', 'web-clipper:install-extension:hero')
                }
                className="v2-btn v2-btn-rainbow"
              >
                <span>Install extension</span>
                <V2ArrowRightIcon />
              </Link>
              <Link to="/features" className="v2-btn v2-btn-ghost">
                <span>All features</span>
                <V2ArrowRightIcon />
              </Link>
            </>
          }
          microcopy={
            <>
              Get the extension from the{' '}
              <a
                href={CHROME_WEBSTORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-4 transition-colors hover:text-[var(--v2-accent)]"
              >
                Chrome Web Store
              </a>{' '}
              or{' '}
              <a
                href={FIREFOX_ADDONS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-4 transition-colors hover:text-[var(--v2-accent)]"
              >
                Firefox Add-ons
              </a>
              .
            </>
          }
        >
          <WebClipperHeroVisual />
        </V2PageHero>

        <WebClipperBentoSections />

        <V2WorksWithStrip
          heading="Works with the rest."
          headingMuted="Same vault."
          items={WEB_CLIPPER_WORKS_WITH}
        />

        <V2TwoColFaq
          id="web-clipper-faq"
          eyebrow="FAQ"
          title="Web clipper, answered."
          subtitle="Something else? Email hey@memrynote.com."
          items={WEB_CLIPPER_FAQ}
        />

        <WebClipperFinalCta />
      </V2PageShell>
    </>
  )
}
