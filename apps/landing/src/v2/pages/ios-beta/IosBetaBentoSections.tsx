import { useCallback, useState } from 'react'
import { Link } from 'react-router'
import { trackLandingEvent } from '@/lib/analytics'
import type { V2Theme } from '../../types'
import { useV2ReducedMotion } from '../../reduced-motion'
import { V2HeroLightbox, type HeroLightboxImage } from '../../components/V2HeroLightbox'
import { V2ArrowRightIcon } from '../../components/V2InnerPrimitives'
import { BentoTile, ChapterHeading, MemryMark, RailChapter } from '../../components/V2Primitives'
import {
  DESKTOP_ONLY_ITEMS,
  IN_THE_BETA_ITEMS,
  IOS_BETA_PHONE_SHOTS,
  type IosBetaPhoneShot
} from './ios-beta-data'

function PhoneFrame({
  shot,
  theme,
  elevated = false,
  onOpen
}: {
  shot: IosBetaPhoneShot
  theme: V2Theme
  elevated?: boolean
  onOpen: (image: HeroLightboxImage) => void
}) {
  const src = theme === 'dark' ? shot.darkSrc : shot.lightSrc

  return (
    <button
      type="button"
      aria-label={`Open full-size preview: ${shot.alt}`}
      onClick={() =>
        onOpen({
          src,
          alt: shot.alt,
          label: `${shot.label} — ${shot.caption}`,
          width: 600,
          height: 1305
        })
      }
      className={`group flex w-[236px] shrink-0 snap-center cursor-zoom-in flex-col items-center text-start transition-transform duration-200 hover:-translate-y-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-4 sm:w-[258px] ${
        elevated ? 'md:-translate-y-4' : ''
      }`}
    >
      <div className="w-full rounded-[38px] bg-[#161618] p-[8px] ring-1 ring-white/20 shadow-[0_30px_60px_-16px_rgb(0_0_0/0.42),0_8px_20px_-6px_rgb(0_0_0/0.2)]">
        <div className="relative aspect-[600/1305] w-full overflow-hidden rounded-[30px] bg-[var(--v2-sheet)]">
          <img
            src={src}
            alt={shot.alt}
            width={600}
            height={1305}
            loading="eager"
            decoding="async"
            className="size-full object-cover object-top"
          />
          <span
            aria-hidden="true"
            className="absolute top-[2.1%] start-1/2 h-[2.9%] w-[28.5%] -translate-x-1/2 rounded-full bg-[#09090b] ring-1 ring-white/10"
          />
        </div>
      </div>
      <span className="v2-font-ui mt-3 text-[12.5px] font-medium text-[var(--v2-ink-soft)] group-hover:text-[var(--v2-ink)]">
        {shot.label}
      </span>
    </button>
  )
}

export function IosBetaPhonesShowcase({ theme }: { theme: V2Theme }) {
  const reducedMotion = useV2ReducedMotion()
  const [group, setGroup] = useState<'core' | 'more'>('core')
  const [lightboxImage, setLightboxImage] = useState<HeroLightboxImage | null>(null)
  const closeLightbox = useCallback(() => setLightboxImage(null), [])

  const visibleShots =
    group === 'core' ? IOS_BETA_PHONE_SHOTS.slice(0, 3) : IOS_BETA_PHONE_SHOTS.slice(3, 6)

  return (
    <>
      <div className="mx-auto flex w-full max-w-[960px] flex-col items-center gap-6">
        <div
          role="tablist"
          aria-label="iPhone screens"
          className="inline-flex rounded-full border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-1 shadow-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={group === 'core'}
            onClick={() => setGroup('core')}
            className={`v2-font-ui cursor-pointer rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors ${
              group === 'core'
                ? 'bg-[var(--v2-ink)] text-[var(--v2-paper)]'
                : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
            }`}
          >
            Tasks · Notes · Inbox
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={group === 'more'}
            onClick={() => setGroup('more')}
            className={`v2-font-ui cursor-pointer rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors ${
              group === 'more'
                ? 'bg-[var(--v2-ink)] text-[var(--v2-paper)]'
                : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
            }`}
          >
            Journal · Calendar · Vault
          </button>
        </div>

        <div className="flex w-full snap-x snap-mandatory items-start justify-start gap-6 overflow-x-auto px-2 pt-4 pb-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:justify-center md:gap-8 md:overflow-visible">
          {visibleShots.map((shot, idx) => (
            <PhoneFrame
              key={shot.id}
              shot={shot}
              theme={theme}
              elevated={idx === 1}
              onOpen={setLightboxImage}
            />
          ))}
        </div>
      </div>

      <V2HeroLightbox image={lightboxImage} reducedMotion={reducedMotion} onClose={closeLightbox} />
    </>
  )
}

function WhatYouNeedChapter() {
  return (
    <RailChapter id="requirements">
      <ChapterHeading line1="Two things you need." line2="Nothing else to set up." />

      <div className="grid w-full grid-cols-1 gap-4 lg:grid-cols-3">
        {/* iOS 26 */}
        <BentoTile
          title="An iPhone on iOS 26"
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
                  iOS 26 · up to date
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
          description="Free from the App Store. Your invite opens there."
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

        {/* Free on its own + Desktop <-> iPhone encrypted sync */}
        <BentoTile
          title="Free on its own."
          description="It works offline on your phone. A paid plan syncs it with your desktop vault on macOS, Windows or Linux, end-to-end encrypted."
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
                  <rect x="7" y="3" width="10" height="18" rx="2" />
                </svg>
                <span className="v2-font-ui text-[12px] font-semibold text-[var(--v2-ink)]">
                  iPhone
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
              Desktop (macOS, Windows &amp; Linux) ↔ iPhone · end-to-end encrypted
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
      <ChapterHeading line1="What’s in the beta." line2="And what stays on desktop." />

      <div className="flex w-full flex-col gap-4">
        <div className="grid w-full grid-cols-1 gap-4 lg:grid-cols-[2fr_1fr]">
          {/* In the beta checklist */}
          <BentoTile
            title="A native app."
            description="Built for the phone, on the same vault as your desktop."
          >
            <div className="v2-obj grid grid-cols-1 overflow-hidden rounded-[16px] text-start sm:grid-cols-2">
              {IN_THE_BETA_ITEMS.map((item, idx) => (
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
            description="These parts are not in the iPhone beta."
          >
            <div className="flex flex-col gap-3 text-start">
              <div className="v2-obj flex flex-col overflow-hidden rounded-[16px]">
                {DESKTOP_ONLY_ITEMS.map((label, idx) => (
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
                There is no Android app yet.
              </p>
            </div>
          </BentoTile>
        </div>

        {/* Other devices callout */}
        <div className="flex flex-col items-start justify-between gap-5 rounded-[24px] bg-[var(--v2-tile)] px-6 py-7 text-start sm:flex-row sm:items-center sm:px-8">
          <div className="flex flex-col gap-1">
            <h3 className="text-[20px] font-semibold leading-7 tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[22px]">
              On another device?
            </h3>
            <p className="text-[15px] leading-5.5 text-[var(--v2-ink-soft)]">
              memrynote runs on macOS, Windows and Linux today, free, with no account needed.
            </p>
          </div>
          <Link
            to="/download"
            onClick={() =>
              trackLandingEvent('landing_nav_click', 'download:all-platforms:ios-beta')
            }
            className="v2-btn v2-btn-primary shrink-0"
          >
            <span>See all downloads</span>
            <V2ArrowRightIcon />
          </Link>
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

export function IosBetaBentoSections() {
  return (
    <>
      <WhatYouNeedChapter />
      <InTheBetaChapter />
    </>
  )
}
