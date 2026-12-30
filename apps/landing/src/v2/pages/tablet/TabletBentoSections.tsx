import { useCallback, useState } from 'react'
import { Link } from 'react-router'
import { GOOGLE_PLAY_LOGO, PlatformLogo } from '@/components/shared/PlatformLogo'
import { trackLandingEvent } from '@/lib/analytics'
import type { V2Theme } from '../../types'
import { useV2ReducedMotion } from '../../reduced-motion'
import { V2HeroLightbox, type HeroLightboxImage } from '../../components/V2HeroLightbox'
import { V2ArrowRightIcon } from '../../components/V2InnerPrimitives'
import { BentoTile, ChapterHeading, MemryMark, RailChapter } from '../../components/V2Primitives'
import { TABLET_DESKTOP_ONLY_ITEMS, TABLET_HERO_SHOT, TABLET_IN_BETA_ITEMS } from './tablet-data'

export function TabletHeroShowcase({ theme }: { theme: V2Theme }) {
  const reducedMotion = useV2ReducedMotion()
  const [lightboxImage, setLightboxImage] = useState<HeroLightboxImage | null>(null)
  const closeLightbox = useCallback(() => setLightboxImage(null), [])

  const src = theme === 'dark' ? TABLET_HERO_SHOT.darkSrc : TABLET_HERO_SHOT.lightSrc

  return (
    <>
      <button
        type="button"
        aria-label={`Open full-size preview: ${TABLET_HERO_SHOT.alt}`}
        onClick={() =>
          setLightboxImage({
            src,
            alt: TABLET_HERO_SHOT.alt,
            label: TABLET_HERO_SHOT.label,
            width: TABLET_HERO_SHOT.width,
            height: TABLET_HERO_SHOT.height
          })
        }
        className="mx-auto block w-full max-w-[920px] cursor-zoom-in rounded-[28px] text-start transition-transform duration-200 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-4"
      >
        <div className="rounded-[28px] bg-[#141416] p-[12px] ring-1 ring-white/18 shadow-[0_32px_72px_-16px_rgb(0_0_0/0.44),0_10px_24px_-8px_rgb(0_0_0/0.22)] sm:p-[14px]">
          <div className="relative aspect-[1100/824] w-full overflow-hidden rounded-[16px] bg-[var(--v2-sheet)]">
            <img
              src={src}
              alt={TABLET_HERO_SHOT.alt}
              width={TABLET_HERO_SHOT.width}
              height={TABLET_HERO_SHOT.height}
              loading="eager"
              decoding="async"
              className="size-full object-cover object-top"
            />
          </div>
        </div>
      </button>

      <V2HeroLightbox image={lightboxImage} reducedMotion={reducedMotion} onClose={closeLightbox} />
    </>
  )
}

export function TabletPlatformLinks() {
  return (
    <div className="flex flex-wrap items-center justify-center gap-2.5">
      <Link
        to="/ios-beta"
        onClick={() => trackLandingEvent('landing_nav_click', 'ios-beta:tablet-hero')}
        className="inline-flex h-11 items-center gap-2.5 rounded-[12px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-4 text-start text-[13.5px] font-medium text-[var(--v2-ink)] shadow-[0_1px_2px_rgb(27_27_25/0.04)] transition-colors duration-150 hover:bg-[var(--v2-paper)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
      >
        <PlatformLogo os="mac" />
        <span>iOS &amp; iPadOS</span>
        <span className="rounded-full border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--v2-badge-warm-fg)]">
          TestFlight beta
        </span>
        <V2ArrowRightIcon className="size-3.5 text-[var(--v2-ink-soft)]" />
      </Link>

      <span
        aria-disabled="true"
        className="inline-flex h-11 cursor-default items-center gap-2.5 rounded-[12px] border border-dashed border-[var(--v2-rule-strong)] bg-transparent px-4 text-start text-[13.5px] font-medium text-[var(--v2-ink-faint)]"
      >
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="size-4 shrink-0">
          <path d={GOOGLE_PLAY_LOGO} />
        </svg>
        <span>Google Play</span>
        <span className="rounded-full border border-dashed border-[var(--v2-rule-strong)] px-2 py-0.5 text-[11px] font-medium text-[var(--v2-ink-faint)]">
          Soon
        </span>
      </span>
    </div>
  )
}

function WhatYouNeedChapter() {
  return (
    <RailChapter id="requirements">
      <ChapterHeading line1="Two things you need." line2="Nothing else to set up." />

      <div className="grid w-full grid-cols-1 gap-4 lg:grid-cols-3">
        {/* iPadOS 26 */}
        <BentoTile
          title="An iPad on iPadOS 26"
          description="or later. That is the only device requirement."
        >
          <div className="v2-obj flex flex-col gap-3 rounded-[16px] p-4.5 text-start">
            <span className="v2-font-ui text-[11px] font-semibold tracking-[0.04em] text-[var(--v2-ink-faint)]">
              SETTINGS · GENERAL
            </span>
            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-col gap-0.5">
                <span className="v2-font-ui text-[13px] font-semibold text-[var(--v2-ink)]">
                  Software Update
                </span>
                <span className="v2-font-ui text-[11.5px] text-[var(--v2-ink-soft)]">
                  iPadOS 26 · up to date
                </span>
              </div>
              <span className="flex size-5.5 shrink-0 items-center justify-center rounded-full bg-[var(--v2-green)] text-white">
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
              </span>
            </div>
          </div>
        </BentoTile>

        {/* TestFlight */}
        <BentoTile
          title="The TestFlight app."
          description="Free from the App Store. The same invite works on both iPhone and iPad."
        >
          <div className="v2-obj flex items-center gap-3 rounded-[16px] p-4 text-start">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-[11px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)]">
              <MemryMark width={24} height={20} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="v2-font-ui truncate text-[13px] font-semibold text-[var(--v2-ink)]">
                memrynote
              </p>
              <p className="v2-font-ui truncate text-[11px] text-[var(--v2-ink-soft)]">
                TestFlight beta
              </p>
            </div>
            <span className="v2-font-ui inline-flex h-7 shrink-0 items-center rounded-full bg-[var(--v2-ink)] px-3.5 text-[12px] font-semibold text-[var(--v2-paper)]">
              Install
            </span>
          </div>
        </BentoTile>

        {/* Free on its own + Desktop <-> iPad encrypted sync */}
        <BentoTile
          title="Free on its own."
          description="It works offline on your iPad. A paid plan syncs it with your desktop vault on macOS, Windows or Linux, end-to-end encrypted."
        >
          <div className="flex flex-col gap-3 text-start">
            <div className="flex items-center justify-between gap-2">
              <div className="v2-obj flex h-8.5 items-center gap-1.5 rounded-[9px] px-2.5">
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="var(--v2-accent)"
                  strokeWidth="1.8"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <rect x="4" y="5" width="16" height="11" rx="1.5" />
                  <path d="M2 19h20" />
                </svg>
                <span className="v2-font-ui text-[12px] font-semibold text-[var(--v2-ink)]">
                  Desktop
                </span>
              </div>

              <span
                aria-hidden="true"
                className="h-px flex-1 border-t-[1.5px] border-dotted border-[var(--v2-rule-strong)]"
              />

              <div className="v2-obj flex h-8.5 items-center gap-1.5 rounded-[9px] px-2.5">
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="var(--v2-accent)"
                  strokeWidth="1.8"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                </svg>
                <span className="v2-font-ui text-[12px] font-semibold text-[var(--v2-ink)]">
                  iPad
                </span>
              </div>
            </div>

            <div className="v2-obj flex flex-col gap-1.5 rounded-[12px] p-3">
              <div className="flex items-center gap-1.5 text-[var(--v2-word-blue)]">
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <rect x="4" y="11" width="16" height="10" rx="2" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                </svg>
                <span className="v2-font-ui text-[11px] font-semibold">What the server sees</span>
              </div>
              <p className="v2-font-mono break-all text-[11px] leading-4 text-[var(--v2-ink-soft)]">
                x9fK2·a71Qe0·Zt4mR8·vB3n·L0wq7Y·e2Hs9c·Gk1pD·8uTz·Wm5r0·N7qa
              </p>
            </div>

            <p className="v2-font-ui text-center text-[11px] text-[var(--v2-ink-faint)]">
              Desktop (macOS, Windows &amp; Linux) ↔ iPad · end-to-end encrypted
            </p>
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

function InTheBetaChapter() {
  return (
    <RailChapter
      id="in-the-beta"
      bodyClassName="px-5 sm:px-6 pt-20 sm:pt-28 lg:pt-32 pb-20 sm:pb-28"
    >
      <ChapterHeading line1="Built for the larger screen." line2="And what stays on desktop." />

      <div className="flex w-full flex-col gap-4">
        <div className="grid w-full grid-cols-1 gap-4 lg:grid-cols-[2fr_1fr]">
          {/* In the beta checklist */}
          <BentoTile
            title="A native iPad app."
            description="Built for the tablet, on the same vault as your desktop."
          >
            <div className="v2-obj grid grid-cols-1 overflow-hidden rounded-[16px] text-start sm:grid-cols-2">
              {TABLET_IN_BETA_ITEMS.map((item, idx) => (
                <div
                  key={item.title}
                  className={`flex items-start gap-3 px-4.5 py-3.5 ${
                    idx >= 1 ? 'border-t border-[var(--v2-rule)]' : ''
                  } ${idx === 1 ? 'sm:border-t-0' : ''} ${
                    idx % 2 === 1 ? 'sm:border-s sm:border-[var(--v2-rule)]' : ''
                  }`}
                >
                  <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--v2-badge-sage-bg)] text-[var(--v2-badge-sage-fg)]">
                    <svg
                      width="11"
                      height="11"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M5 12.5l4.5 4.5L19 7.5" />
                    </svg>
                  </span>
                  <div className="flex flex-col gap-0.5">
                    <span className="v2-font-ui text-[13px] font-semibold text-[var(--v2-ink)]">
                      {item.title}
                    </span>
                    <span className="v2-font-ui text-[12px] leading-4 text-[var(--v2-ink-soft)]">
                      {item.detail}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </BentoTile>

          {/* Still on desktop */}
          <BentoTile
            title="Still on the desktop."
            description="These parts are not in the iPad beta."
          >
            <div className="flex flex-col gap-3 text-start">
              <div className="v2-obj flex flex-col overflow-hidden rounded-[16px]">
                {TABLET_DESKTOP_ONLY_ITEMS.map((label, idx) => (
                  <div
                    key={label}
                    className={`flex items-center gap-3 px-4.5 py-3.5 ${
                      idx > 0 ? 'border-t border-[var(--v2-rule)]' : ''
                    }`}
                  >
                    <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--v2-surface-muted)]">
                      <span className="h-0.5 w-2 rounded-[1px] bg-[var(--v2-ink-faint)]" />
                    </span>
                    <span className="v2-font-ui text-[13px] font-semibold text-[var(--v2-ink)]">
                      {label}
                    </span>
                  </div>
                ))}
              </div>
              <p className="v2-font-ui px-1 text-[12px] text-[var(--v2-ink-soft)]">
                Android tablets on Google Play are coming soon.
              </p>
            </div>
          </BentoTile>
        </div>

        {/* Other devices callout */}
        <div className="flex flex-col items-start justify-between gap-5 rounded-[24px] bg-[var(--v2-tile)] px-6 py-7 text-start sm:flex-row sm:items-center sm:px-8">
          <div className="flex flex-col gap-1">
            <h3 className="text-[20px] font-semibold leading-7 tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[22px]">
              On iPhone or desktop?
            </h3>
            <p className="text-[15px] leading-5.5 text-[var(--v2-ink-soft)]">
              memrynote runs on iPhone via TestFlight, and on macOS, Windows and Linux today, free,
              with no account needed.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              to="/ios-beta"
              onClick={() => trackLandingEvent('landing_nav_click', 'ios-beta:tablet-callout')}
              className="v2-btn v2-btn-ghost shrink-0"
            >
              <span>iPhone beta</span>
            </Link>
            <Link
              to="/download"
              onClick={() =>
                trackLandingEvent('landing_nav_click', 'download:all-platforms:tablet')
              }
              className="v2-btn v2-btn-primary shrink-0"
            >
              <span>See all downloads</span>
              <V2ArrowRightIcon />
            </Link>
          </div>
        </div>

        {/* Privacy notice */}
        <p className="mx-auto max-w-[40rem] pt-6 text-center text-[13px] leading-5 text-[var(--v2-ink-soft)]">
          We use this address only for the beta invite and beta updates, and you can unsubscribe
          from any of those emails. Apple receives the address to send the TestFlight invite, and
          Cloudflare Turnstile checks the form for bots. See the{' '}
          <Link
            to="/privacy"
            className="font-medium text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-4 transition-colors hover:text-[var(--v2-accent)]"
          >
            privacy policy
          </Link>
          .
        </p>
      </div>
    </RailChapter>
  )
}

export function TabletBentoSections() {
  return (
    <>
      <WhatYouNeedChapter />
      <InTheBetaChapter />
    </>
  )
}
