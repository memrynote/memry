import { useCallback, useRef, useState } from 'react'
import { Link } from 'react-router'
import { trackLandingEvent } from '@/lib/analytics'
import type { V2Theme } from '../types'
import { useV2ReducedMotion } from '../reduced-motion'
import { OSBrandGlyph } from './V2DownloadSplitButton'
import { V2HeroLightbox, type HeroLightboxImage } from './V2HeroLightbox'
import { RailChapter } from './V2Primitives'

type MobileFeatureIcon = 'notes' | 'inbox' | 'journal' | 'tasks' | 'calendar' | 'widgets' | 'plus'

type MobileFeature = {
  readonly id: string
  readonly icon: MobileFeatureIcon
  readonly label: string
  readonly muted?: boolean
}

const MOBILE_FEATURES: readonly MobileFeature[] = [
  { id: 'notes', icon: 'notes', label: 'Library and the full Markdown editor' },
  { id: 'inbox', icon: 'inbox', label: 'Quick Capture, Share Sheet & voice memos' },
  { id: 'journal', icon: 'journal', label: 'Daily Journal with calendar strip' },
  { id: 'tasks', icon: 'tasks', label: 'Tasks, projects, priorities & due dates' },
  { id: 'calendar', icon: 'calendar', label: 'Agenda & events synced with desktop' },
  { id: 'widgets', icon: 'widgets', label: 'Home Screen & Lock Screen widgets' },
  { id: 'more', icon: 'plus', label: 'iPad split view, offline first — Android soon', muted: true }
]

type MobileShot = {
  readonly id: string
  readonly lightSrc: string
  readonly darkSrc: string
  readonly alt: string
}

const MOBILE_SHOTS: readonly MobileShot[] = [
  {
    id: 'library',
    lightSrc: '/hero-v2/iphone/light/library.webp',
    darkSrc: '/hero-v2/iphone/dark/library.webp',
    alt: 'MemryNote iOS Notes library showing folders, bookmarks, and tags'
  },
  {
    id: 'notes',
    lightSrc: '/hero-v2/iphone/light/notes.webp',
    darkSrc: '/hero-v2/iphone/dark/notes.webp',
    alt: 'MemryNote iOS Lisbon Notes editor with cover photo, callout, and itinerary'
  },
  {
    id: 'inbox',
    lightSrc: '/hero-v2/iphone/light/inbox.webp',
    darkSrc: '/hero-v2/iphone/dark/inbox.webp',
    alt: 'MemryNote iOS Inbox with voice memos, clips, and links ready to file'
  },
  {
    id: 'tasks',
    lightSrc: '/hero-v2/iphone/light/tasks.webp',
    darkSrc: '/hero-v2/iphone/dark/tasks.webp',
    alt: 'MemryNote iOS Tasks organized by overdue, today, projects, and subtasks'
  },
  {
    id: 'journal',
    lightSrc: '/hero-v2/iphone/light/journal.webp',
    darkSrc: '/hero-v2/iphone/dark/journal.webp',
    alt: 'MemryNote iOS Daily Journal with calendar strip and reflections'
  }
]

function MobileFeatureGlyph({ kind }: { kind: MobileFeatureIcon }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="size-[15px] shrink-0 text-[var(--v2-ink-faint)]"
    >
      {kind === 'notes' && (
        <>
          <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20" />
        </>
      )}
      {kind === 'inbox' && (
        <>
          <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
          <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
        </>
      )}
      {kind === 'journal' && (
        <>
          <path d="M12 7v14" />
          <path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
        </>
      )}
      {kind === 'tasks' && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m9 12 2 2 4-4" />
        </>
      )}
      {kind === 'calendar' && (
        <>
          <path d="M8 2v4" />
          <path d="M16 2v4" />
          <rect width="18" height="18" x="3" y="4" rx="2" />
          <path d="M3 10h18" />
        </>
      )}
      {kind === 'widgets' && (
        <>
          <rect width="7" height="7" x="3" y="3" rx="1.5" />
          <rect width="7" height="7" x="14" y="3" rx="1.5" />
          <rect width="7" height="7" x="14" y="14" rx="1.5" />
          <rect width="7" height="7" x="3" y="14" rx="1.5" />
        </>
      )}
      {kind === 'plus' && (
        <>
          <path d="M12 5v14" />
          <path d="M5 12h14" />
        </>
      )}
    </svg>
  )
}

export function V2MobileSection({ theme }: { theme: V2Theme }) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [canScrollStart, setCanScrollStart] = useState(false)
  const [canScrollEnd, setCanScrollEnd] = useState(true)
  const [lightboxImage, setLightboxImage] = useState<HeroLightboxImage | null>(null)
  const closeLightbox = useCallback(() => setLightboxImage(null), [])
  const reducedMotion = useV2ReducedMotion()

  const syncScrollState = () => {
    const el = scrollerRef.current
    if (!el) return
    setCanScrollStart(el.scrollLeft > 12)
    setCanScrollEnd(el.scrollLeft < el.scrollWidth - el.clientWidth - 12)
  }

  const nudge = (direction: -1 | 1) => {
    const el = scrollerRef.current
    if (!el) return
    el.scrollBy({ left: direction * 260, behavior: 'smooth' })
  }

  return (
    <RailChapter id="v2-ios">
      <div className="relative grid w-full max-w-[1080px] overflow-hidden rounded-[28px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)] lg:grid-cols-[368px_minmax(0,1fr)]">
        {/* Left copy + feature list + TestFlight CTA */}
        <div className="relative z-10 flex flex-col justify-between gap-7 bg-[var(--v2-sheet)] p-7 sm:p-9 lg:p-10">
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-2">
              <h2 className="text-[22px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--v2-ink)] sm:text-[24px]">
                memrynote for iOS.
              </h2>
              <p className="text-[15px] leading-[1.5] text-[var(--v2-ink-soft)]">
                The same encrypted vault, with the parts you use most.
              </p>
            </div>

            <ul className="flex flex-col gap-3">
              {MOBILE_FEATURES.map((item) => (
                <li
                  key={item.id}
                  className={`flex items-center gap-3 text-[14px] leading-5 ${
                    item.muted ? 'text-[var(--v2-ink-soft)]' : 'text-[var(--v2-ink)]'
                  }`}
                >
                  <MobileFeatureGlyph kind={item.icon} />
                  <span>{item.label}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-col items-start gap-3 pt-1">
            <Link
              to="/ios-beta"
              onClick={() => trackLandingEvent('landing_nav_click', 'ios-beta:v2-ios-section')}
              className="v2-btn v2-btn-primary"
            >
              <OSBrandGlyph kind="ios" />
              <span>Join TestFlight</span>
            </Link>
            <p className="text-[12.5px] leading-[18px] text-[var(--v2-ink-faint)]">
              Free on iPhone &amp; iPad beta · Syncs end-to-end with desktop.
            </p>
          </div>
        </div>

        {/* Right side-by-side real iPhone screenshots */}
        <div className="relative flex min-w-0 items-center bg-[var(--v2-tile)] py-7 ps-5 pe-5 lg:py-8 lg:ps-6 lg:pe-0">
          {/* Left soft fade into copy column on desktop (Octarine-inspired) */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 start-0 z-10 hidden w-12 bg-linear-to-r from-[var(--v2-sheet)] via-[color-mix(in_oklab,var(--v2-sheet)_55%,transparent)] to-transparent rtl:bg-linear-to-l lg:block"
          />

          <div
            ref={scrollerRef}
            onScroll={syncScrollState}
            className="flex w-full snap-x snap-mandatory gap-4 overflow-x-auto pb-1 pe-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {MOBILE_SHOTS.map((shot) => {
              const src = theme === 'dark' ? shot.darkSrc : shot.lightSrc
              return (
                <button
                  key={`${shot.id}-${theme}`}
                  type="button"
                  aria-label={`Open full-size preview: ${shot.alt}`}
                  onClick={() =>
                    setLightboxImage({
                      src,
                      alt: shot.alt,
                      label: shot.alt,
                      width: 600,
                      height: 1305
                    })
                  }
                  className="w-[218px] shrink-0 snap-start cursor-zoom-in overflow-hidden rounded-[16px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] text-start shadow-[0_14px_32px_-16px_rgb(0_0_0/0.3)] transition-transform duration-200 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 sm:w-[232px]"
                >
                  <img
                    src={src}
                    alt={shot.alt}
                    width={600}
                    height={1305}
                    loading="lazy"
                    decoding="async"
                    className="block aspect-[600/1305] w-full object-cover object-top"
                  />
                </button>
              )
            })}
          </div>

          {/* Subtle scroll controls on desktop */}
          <div className="pointer-events-none absolute bottom-4 end-4 z-20 hidden items-center gap-1.5 lg:flex">
            <button
              type="button"
              aria-label="Scroll iOS screenshots left"
              disabled={!canScrollStart}
              onClick={() => nudge(-1)}
              className="pointer-events-auto inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-[var(--v2-rule-strong)] bg-[color-mix(in_oklab,var(--v2-sheet)_90%,transparent)] text-[var(--v2-ink)] shadow-sm backdrop-blur-md transition-opacity hover:bg-[var(--v2-sheet)] disabled:pointer-events-none disabled:opacity-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
            <button
              type="button"
              aria-label="Scroll iOS screenshots right"
              disabled={!canScrollEnd}
              onClick={() => nudge(1)}
              className="pointer-events-auto inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-[var(--v2-rule-strong)] bg-[color-mix(in_oklab,var(--v2-sheet)_90%,transparent)] text-[var(--v2-ink)] shadow-sm backdrop-blur-md transition-opacity hover:bg-[var(--v2-sheet)] disabled:pointer-events-none disabled:opacity-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m9 18 6-6-6-6" />
              </svg>
            </button>
          </div>
        </div>
      </div>
      <V2HeroLightbox image={lightboxImage} reducedMotion={reducedMotion} onClose={closeLightbox} />
    </RailChapter>
  )
}
