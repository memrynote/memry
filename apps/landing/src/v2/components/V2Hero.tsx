import { useCallback, useEffect, useState, type PointerEvent } from 'react'
import { Link } from 'react-router'
import { AnimatePresence, motion } from 'motion/react'
import { DEMO_TABS, HERO_ROTATING_WORDS } from '../data/landing-v2-data'
import type { CompanionDeviceSpec, DemoSceneId, V2Theme } from '../types'
import { useV2ReducedMotion } from '../reduced-motion'
import { V2DownloadSplitButton } from './V2DownloadSplitButton'
import { V2HeroLightbox, type HeroLightboxImage } from './V2HeroLightbox'

const WORD_ROTATION_MS = 2400

const WORD_FOLD_TRANSITION = {
  type: 'spring' as const,
  stiffness: 150,
  damping: 19,
  mass: 1.2
}

const TAB_PILL_TRANSITION = {
  type: 'spring' as const,
  bounce: 0,
  duration: 0.42
}

function createWordFoldVariants(direction: -1 | 1) {
  const folded = {
    y: `${-0.5 * direction}em`,
    rotateX: -90 * direction,
    opacity: 0,
    filter: 'blur(4px)'
  }
  return {
    initial: folded,
    animate: { y: 0, rotateX: 0, opacity: 1, filter: 'blur(0px)' },
    exit: { ...folded, transition: { duration: 0.22, ease: [0.4, 0, 1, 1] as const } }
  }
}

const WORD_FOLD_VARIANTS = [createWordFoldVariants(-1), createWordFoldVariants(1)] as const

function DemoTabIcon({ scene }: { scene: DemoSceneId }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="size-3.5 shrink-0 sm:size-4"
    >
      {scene === 'home' && (
        <>
          <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
          <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </>
      )}
      {scene === 'inbox' && (
        <>
          <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
          <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
        </>
      )}
      {scene === 'notes' && (
        <>
          <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
          <path d="M14 2v4a2 2 0 0 0 2 2h4" />
          <path d="M10 9H8" />
          <path d="M16 13H8" />
          <path d="M16 17H8" />
        </>
      )}
      {scene === 'tasks' && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m9 12 2 2 4-4" />
        </>
      )}
      {scene === 'journal' && (
        <>
          <path d="M12 7v14" />
          <path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
        </>
      )}
      {scene === 'calendar' && (
        <>
          <path d="M8 2v4" />
          <path d="M16 2v4" />
          <rect width="18" height="18" x="3" y="4" rx="2" />
          <path d="M3 10h18" />
        </>
      )}
      {scene === 'canvas' && (
        <>
          <rect width="7" height="7" x="3" y="3" rx="1.5" />
          <rect width="7" height="7" x="14" y="3" rx="1.5" />
          <rect width="7" height="7" x="14" y="14" rx="1.5" />
          <rect width="7" height="7" x="3" y="14" rx="1.5" />
        </>
      )}
      {scene === 'agent' && (
        <>
          <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
          <path d="M20 3v4" />
          <path d="M22 5h-4" />
        </>
      )}
    </svg>
  )
}

const COMPANION_TRANSITION = {
  duration: 0.32,
  ease: [0.22, 1, 0.36, 1] as const
}

function CompanionDeviceFrame({
  companion,
  theme,
  reducedMotion,
  onOpenPreview
}: {
  companion: CompanionDeviceSpec
  theme: V2Theme
  reducedMotion: boolean
  onOpenPreview: (image: HeroLightboxImage) => void
}) {
  const src = theme === 'dark' ? companion.darkSrc : companion.lightSrc
  const isPhone = companion.kind === 'iphone'
  const sidePos = companion.side === 'end' ? 'end-0' : 'start-0'
  const deviceLabel = isPhone ? 'iPhone preview' : 'iPad preview'

  return (
    <motion.button
      type="button"
      key={`${companion.kind}-${src}`}
      aria-label={`Open full-size ${deviceLabel}`}
      onClick={() =>
        onOpenPreview({
          src,
          alt: companion.alt,
          label: companion.alt,
          width: isPhone ? 600 : 1100,
          height: isPhone ? 1305 : 824
        })
      }
      initial={reducedMotion ? false : { opacity: 0, y: 12, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={reducedMotion ? undefined : { opacity: 0, y: 8, scale: 0.985 }}
      transition={reducedMotion ? { duration: 0 } : COMPANION_TRANSITION}
      className={
        isPhone
          ? `hidden md:block absolute ${sidePos} -bottom-6 z-20 w-[20%] max-w-[214px] cursor-zoom-in rounded-[34px] text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2`
          : `hidden md:block absolute ${sidePos} -bottom-6 z-20 w-[44%] max-w-[476px] cursor-zoom-in rounded-[22px] text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2`
      }
    >
      {isPhone ? (
        <div className="rounded-[34px] bg-[#161618] p-[7px] ring-1 ring-white/20 shadow-[0_30px_60px_-14px_rgb(0_0_0/0.46),0_8px_20px_-6px_rgb(0_0_0/0.24)]">
          <div className="relative aspect-[1206/2622] w-full overflow-hidden rounded-[27px] bg-[var(--v2-sheet)]">
            <img
              src={src}
              alt={companion.alt}
              width={600}
              height={1304}
              decoding="async"
              className="size-full object-cover object-top"
            />
            <span
              aria-hidden="true"
              className="absolute top-[2.1%] start-1/2 h-[2.95%] w-[28.5%] -translate-x-1/2 rounded-full bg-[#09090b] ring-1 ring-white/10"
            />
          </div>
        </div>
      ) : (
        <div className="rounded-[22px] bg-[#141416] p-[11px] ring-1 ring-white/18 shadow-[0_32px_68px_-14px_rgb(0_0_0/0.44),0_10px_22px_-8px_rgb(0_0_0/0.24)]">
          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-[12px] bg-[var(--v2-sheet)]">
            <img
              src={src}
              alt={companion.alt}
              width={1100}
              height={825}
              decoding="async"
              className="size-full object-cover object-top"
            />
          </div>
        </div>
      )}
    </motion.button>
  )
}

function HolographicHeroBadge({ reducedMotion }: { reducedMotion: boolean }) {
  const [live, setLive] = useState(false)

  const handlePointerMove = (event: PointerEvent<HTMLSpanElement>) => {
    if (reducedMotion) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    const nx = (event.clientX - rect.left) / rect.width - 0.5
    const ny = (event.clientY - rect.top) / rect.height - 0.5
    event.currentTarget.style.setProperty('--rx', `${(-ny * 14).toFixed(2)}deg`)
    event.currentTarget.style.setProperty('--ry', `${(nx * 14).toFixed(2)}deg`)
    event.currentTarget.style.setProperty('--foil', `${(nx * 40).toFixed(1)}deg`)
    if (!live) setLive(true)
  }

  const handlePointerLeave = (event: PointerEvent<HTMLSpanElement>) => {
    setLive(false)
    event.currentTarget.style.setProperty('--rx', '0deg')
    event.currentTarget.style.setProperty('--ry', '0deg')
    event.currentTarget.style.setProperty('--foil', '0deg')
  }

  return (
    <span className="inline-flex">
      <span
        data-live={live ? 'true' : undefined}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        className="v2-holo"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          aria-hidden="true"
          className="size-3.5 shrink-0"
        >
          <rect
            x="4"
            y="11"
            width="16"
            height="10"
            rx="2"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M8 11V7a4 4 0 0 1 8 0v4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span>Works offline. Encrypted when it syncs.</span>
        <span className="v2-holo-foil" aria-hidden="true">
          <span />
        </span>
      </span>
    </span>
  )
}

export function V2Hero({
  theme,
  activeScene,
  onSelectScene,
  demoSelectionTick
}: {
  theme: V2Theme
  activeScene: DemoSceneId
  onSelectScene: (scene: DemoSceneId) => void
  demoSelectionTick: number
}) {
  const reducedMotion = useV2ReducedMotion()

  const [wordIndex, setWordIndex] = useState(0)
  const [isHovered, setIsHovered] = useState(false)
  const [localReplayTick, setLocalReplayTick] = useState(0)
  const [lightboxImage, setLightboxImage] = useState<HeroLightboxImage | null>(null)
  const closeLightbox = useCallback(() => setLightboxImage(null), [])

  useEffect(() => {
    if (reducedMotion) return undefined
    const timer = window.setInterval(() => {
      if (document.hidden) return
      setWordIndex((prev) => (prev + 1) % HERO_ROTATING_WORDS.length)
    }, WORD_ROTATION_MS)
    return () => window.clearInterval(timer)
  }, [reducedMotion])

  const activeWord = HERO_ROTATING_WORDS[reducedMotion ? 0 : wordIndex % HERO_ROTATING_WORDS.length]

  const handleSelectTab = (scene: DemoSceneId) => {
    setLocalReplayTick((prev) => prev + 1)
    onSelectScene(scene)
  }

  const handleTimelineEnd = () => {
    if (reducedMotion) return
    const currentIndex = DEMO_TABS.findIndex((tab) => tab.id === activeScene)
    const nextTab = DEMO_TABS[(currentIndex + 1) % DEMO_TABS.length]
    if (nextTab) {
      setLocalReplayTick((prev) => prev + 1)
      onSelectScene(nextTab.id)
    }
  }

  const timelineKey = `${activeScene}-${demoSelectionTick}-${localReplayTick}`
  const activeTab = DEMO_TABS.find((tab) => tab.id === activeScene)
  const activeCompanion = activeTab?.companion

  return (
    <section className="relative flex w-full flex-col items-center px-5 pt-8 sm:px-6 sm:pt-12 lg:pt-[max(6.125rem,calc(33svh-10.875rem))]">
      <div
        aria-hidden="true"
        className="v2-hero-grid-top pointer-events-none absolute start-1/2 top-0 h-[31rem] w-screen -translate-x-1/2 rtl:translate-x-1/2"
      />
      <div
        aria-hidden="true"
        style={{ backgroundImage: 'var(--v2-hero-glow-top)' }}
        className="pointer-events-none absolute start-1/2 top-[-16rem] h-[40rem] w-[66rem] -translate-x-1/2 rtl:translate-x-1/2"
      />

      <div className="relative z-10 mb-5 flex justify-center sm:mb-6">
        <HolographicHeroBadge reducedMotion={reducedMotion} />
      </div>

      <h1 className="relative z-10 flex flex-col items-center text-center text-[clamp(1.75rem,1.8vw+1.25rem,2.75rem)] font-semibold leading-[1.16] tracking-[-0.035em] text-pretty">
        <span className="sr-only">Your notes, inbox, tasks, journal and calendar,</span>
        <span
          aria-hidden="true"
          className="flex flex-wrap items-center justify-center gap-[0.24em]"
        >
          <motion.span
            layout={reducedMotion ? undefined : 'position'}
            transition={WORD_FOLD_TRANSITION}
            className="text-[var(--v2-ink)]"
          >
            Your
          </motion.span>
          <span style={{ perspective: '600px' }} className="inline-flex h-[1lh] items-center">
            <AnimatePresence mode="wait" initial={false}>
              <motion.span
                key={activeWord.id}
                initial={reducedMotion ? false : 'initial'}
                animate="animate"
                exit={reducedMotion ? undefined : 'exit'}
                variants={WORD_FOLD_VARIANTS[wordIndex % 2]}
                transition={reducedMotion ? { duration: 0 } : WORD_FOLD_TRANSITION}
                className="inline-flex h-[1lh] items-center gap-[0.22em] whitespace-nowrap"
              >
                <img
                  src={theme === 'dark' ? activeWord.darkIconSrc : activeWord.iconSrc}
                  alt={activeWord.iconAlt}
                  width={40}
                  height={40}
                  className="size-[0.98em] shrink-0 object-contain"
                />
                <span className="text-[var(--v2-ink)]">{activeWord.word}</span>
              </motion.span>
            </AnimatePresence>
          </span>
        </span>
        <span className="v2-two max-w-[340px] sm:max-w-none">in one calm, private place.</span>
      </h1>

      <div className="relative z-20 flex flex-wrap items-center justify-center gap-2.5 pt-7 lg:pt-8">
        <V2DownloadSplitButton location="v2-hero" menuSide="bottom" />

        <Link to="/features" className="v2-btn v2-btn-ghost">
          <span>Discover product</span>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="size-3.5 shrink-0 rtl:rotate-180"
          >
            <path d="M5 12h14" />
            <path d="m12 5 7 7-7 7" />
          </svg>
        </Link>
      </div>

      <p className="relative z-10 pt-4 pb-12 text-center text-[13px] leading-[18px] text-[var(--v2-ink-soft)] sm:pb-16 lg:pb-20">
        Free on your device, no account. macOS, Windows, Linux and iOS.
      </p>

      <div
        id="v2-hero-demo"
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') setIsHovered(true)
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse') setIsHovered(false)
        }}
        className="relative z-10 flex w-full max-w-[1080px] scroll-mt-20 flex-col items-center"
      >
        <div className="mb-6 flex w-full justify-center lg:mb-8">
          <div
            role="tablist"
            aria-label="Product views"
            className="isolate inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full bg-[color-mix(in_oklab,var(--v2-ink)_5%,transparent)] p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-1 sm:p-1.5"
          >
            {DEMO_TABS.map((tab) => {
              const isActive = tab.id === activeScene
              return (
                <motion.button
                  key={tab.id}
                  layout={reducedMotion ? undefined : true}
                  transition={reducedMotion ? { duration: 0 } : TAB_PILL_TRANSITION}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-controls="v2-hero-demo-panel"
                  aria-label={tab.label}
                  title={tab.label}
                  onClick={() => handleSelectTab(tab.id)}
                  className={`relative inline-flex h-[32px] shrink-0 cursor-pointer items-center justify-center rounded-full text-[12.5px] font-medium leading-none whitespace-nowrap transition-colors duration-200 focus-visible:outline-none focus-visible:ring-[1.5px] focus-visible:ring-[var(--v2-green)] sm:h-[38px] sm:text-[14px] ${
                    isActive
                      ? 'gap-1.5 px-2.5 text-[var(--v2-ink)] sm:gap-2 sm:px-4'
                      : 'w-[30px] text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)] sm:w-[38px]'
                  }`}
                >
                  {isActive && (
                    <motion.span
                      layoutId="v2-demo-pill"
                      transition={reducedMotion ? { duration: 0 } : TAB_PILL_TRANSITION}
                      className="absolute inset-0 z-0 overflow-hidden rounded-full bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]"
                    >
                      {!reducedMotion && (
                        <span
                          key={`progress-${timelineKey}`}
                          aria-hidden="true"
                          onAnimationEnd={handleTimelineEnd}
                          style={{
                            animationPlayState:
                              isHovered || lightboxImage !== null ? 'paused' : 'running'
                          }}
                          className="v2-tab-progress opacity-35"
                        />
                      )}
                    </motion.span>
                  )}
                  <span className="relative z-10 inline-flex items-center gap-1.5 sm:gap-2">
                    <DemoTabIcon scene={tab.id} />
                    {isActive && <span>{tab.label}</span>}
                  </span>
                </motion.button>
              )
            })}
          </div>
        </div>

        <div className="relative mx-auto w-full max-w-[1080px] pb-6 md:pb-10">
          <div
            className={`relative flex w-full flex-col overflow-hidden rounded-[12px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] shadow-[0_24px_64px_-22px_rgb(20_18_16/0.26),0_2px_8px_rgb(20_18_16/0.08)] transition-transform duration-300 ease-out sm:rounded-[13px] ${
              activeCompanion
                ? activeCompanion.side === 'end'
                  ? 'mx-auto max-w-[990px] md:ms-0 md:me-auto'
                  : 'mx-auto max-w-[990px] md:ms-auto md:me-0'
                : 'mx-auto max-w-[1080px]'
            }`}
          >
            <div
              id="v2-hero-demo-panel"
              role="tabpanel"
              className="relative aspect-[1700/1050] w-full overflow-hidden bg-[var(--v2-sheet)]"
            >
              <button
                type="button"
                aria-label={
                  activeTab
                    ? `Open full-size preview of ${activeTab.label}`
                    : 'Open full-size screenshot preview'
                }
                onClick={() => {
                  if (!activeTab) return
                  const src = theme === 'dark' ? activeTab.darkSrc : activeTab.lightSrc
                  setLightboxImage({
                    src,
                    alt: activeTab.alt,
                    label: activeTab.alt,
                    width: 1700,
                    height: 1050
                  })
                }}
                className="group relative block size-full cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--v2-green)]"
              >
                {DEMO_TABS.map((tab) => {
                  const isActive = tab.id === activeScene
                  const src = theme === 'dark' ? tab.darkSrc : tab.lightSrc
                  return (
                    <img
                      key={`${tab.id}-${theme}`}
                      src={src}
                      alt={tab.alt}
                      width={1700}
                      height={1050}
                      loading={isActive || tab.id === 'notes' ? 'eager' : 'lazy'}
                      decoding="async"
                      aria-hidden={!isActive}
                      className={`absolute inset-0 size-full object-contain object-top transition-opacity duration-300 ${
                        isActive ? 'z-10 opacity-100' : 'pointer-events-none z-0 opacity-0'
                      }`}
                    />
                  )
                })}
              </button>
            </div>
          </div>

          <AnimatePresence mode="wait">
            {activeCompanion && (
              <CompanionDeviceFrame
                key={`${activeScene}-${activeCompanion.kind}`}
                companion={activeCompanion}
                theme={theme}
                reducedMotion={reducedMotion}
                onOpenPreview={setLightboxImage}
              />
            )}
          </AnimatePresence>
        </div>
      </div>

      <V2HeroLightbox image={lightboxImage} reducedMotion={reducedMotion} onClose={closeLightbox} />
    </section>
  )
}
