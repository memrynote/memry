import { useCallback, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { V2Theme } from '../types'
import { useV2ReducedMotion } from '../reduced-motion'
import { V2HeroLightbox, type HeroLightboxImage } from './V2HeroLightbox'
import { RailChapter } from './V2Primitives'

export type V2BadgeTone = 'warm' | 'sage' | 'peach' | 'sky' | 'lilac' | 'rose' | 'mint' | 'stone'

export function V2ArrowRightIcon({ className = 'size-3.5' }: { className?: string }) {
  return (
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
      className={`shrink-0 rtl:rotate-180 ${className}`}
    >
      <path d="M5 12h14" />
      <path d="m12 5 7 7-7 7" />
    </svg>
  )
}

export function V2EyebrowBadge({
  children,
  icon,
  tone = 'stone',
  className = ''
}: {
  children: ReactNode
  icon?: ReactNode
  tone?: V2BadgeTone
  className?: string
}) {
  const toneClass =
    tone === 'warm'
      ? 'border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] text-[var(--v2-badge-warm-fg)]'
      : 'border border-[var(--v2-rule)] bg-[var(--v2-sheet)] text-[var(--v2-ink-soft)]'

  return (
    <span
      className={`inline-flex h-8 items-center gap-2 rounded-full px-3.5 text-[13px] font-medium leading-none tracking-[-0.01em] shadow-[0_1px_2px_rgb(27_27_25/0.04)] ${toneClass} ${className}`}
    >
      {icon}
      <span>{children}</span>
    </span>
  )
}

export function V2PageHero({
  badge,
  line1,
  line2,
  subtitle,
  actions,
  microcopy,
  children,
  align = 'center',
  compact = false
}: {
  badge?: ReactNode
  line1: string
  line2?: string
  subtitle?: ReactNode
  actions?: ReactNode
  microcopy?: ReactNode
  children?: ReactNode
  align?: 'center' | 'start'
  compact?: boolean
}) {
  const isCentered = align === 'center'
  return (
    <section
      className={`relative flex w-full flex-col overflow-hidden px-5 sm:px-8 lg:px-12 ${
        compact ? 'pt-14 pb-12 sm:pt-20 sm:pb-16' : 'pt-14 pb-16 sm:pt-20 sm:pb-24 lg:pt-24'
      } ${isCentered ? 'items-center text-center' : 'items-start text-start'}`}
    >
      <div
        aria-hidden="true"
        className="v2-hero-grid-top pointer-events-none absolute start-1/2 top-0 h-[26rem] w-screen -translate-x-1/2 rtl:translate-x-1/2"
      />
      <div
        aria-hidden="true"
        style={{ backgroundImage: 'var(--v2-hero-glow-top)' }}
        className="pointer-events-none absolute start-1/2 top-[-14rem] h-[34rem] w-[58rem] -translate-x-1/2 rtl:translate-x-1/2"
      />

      {badge && <div className="relative z-10 mb-5">{badge}</div>}

      <h1
        className={`relative z-10 flex flex-col text-[clamp(2.125rem,4.6vw,4rem)] font-medium leading-[1.06] tracking-[-0.04em] text-balance ${
          isCentered ? 'max-w-[54rem] items-center' : 'max-w-[54rem] items-start'
        }`}
      >
        <span className="text-[var(--v2-ink)]">{line1}</span>
        {line2 && <span className="v2-two block">{line2}</span>}
      </h1>

      {subtitle && (
        <p
          className={`relative z-10 mt-5 max-w-[36rem] text-[16px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[18px] ${
            isCentered ? 'mx-auto text-center' : 'text-start'
          }`}
        >
          {subtitle}
        </p>
      )}

      {actions && (
        <div
          className={`relative z-20 mt-7 flex flex-wrap items-center gap-2.5 ${
            isCentered ? 'justify-center' : 'justify-start'
          }`}
        >
          {actions}
        </div>
      )}

      {microcopy && (
        <p className="relative z-10 mt-4 text-[13px] leading-[18px] text-[var(--v2-ink-soft)]">
          {microcopy}
        </p>
      )}

      {children && <div className="relative z-10 mt-10 w-full sm:mt-14">{children}</div>}
    </section>
  )
}

export interface V2ShowcaseCompanion {
  readonly kind: 'iphone' | 'ipad'
  readonly lightSrc: string
  readonly darkSrc: string
  readonly alt: string
  readonly side?: 'start' | 'end'
}

export function V2ShowcaseFrame({
  theme,
  lightSrc,
  darkSrc,
  alt,
  caption,
  companion,
  aspectClass = 'aspect-[1700/1050]'
}: {
  theme: V2Theme
  lightSrc: string
  darkSrc?: string
  alt: string
  caption?: string
  companion?: V2ShowcaseCompanion
  aspectClass?: string
}) {
  const reducedMotion = useV2ReducedMotion()
  const [lightboxImage, setLightboxImage] = useState<HeroLightboxImage | null>(null)
  const closeLightbox = useCallback(() => setLightboxImage(null), [])

  const desktopSrc = theme === 'dark' && darkSrc ? darkSrc : lightSrc
  const companionSrc = companion
    ? theme === 'dark'
      ? companion.darkSrc
      : companion.lightSrc
    : null
  const sidePos = companion?.side === 'start' ? 'start-0' : 'end-0'

  return (
    <>
      <div className={`relative mx-auto w-full max-w-[1030px] ${companion ? 'pb-6 md:pb-10' : ''}`}>
        <div
          className={`relative flex w-full flex-col overflow-hidden rounded-[13px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] shadow-[0_24px_64px_-22px_rgb(20_18_16/0.26),0_2px_8px_rgb(20_18_16/0.08)] ${
            companion
              ? companion.side === 'start'
                ? 'mx-auto max-w-[940px] md:ms-auto md:me-0'
                : 'mx-auto max-w-[940px] md:ms-0 md:me-auto'
              : 'mx-auto max-w-[1030px]'
          }`}
        >
          <button
            type="button"
            aria-label={`Open full-size preview: ${alt}`}
            onClick={() =>
              setLightboxImage({
                src: desktopSrc,
                alt,
                label: caption ?? alt,
                width: 1700,
                height: 1050
              })
            }
            className={`group relative block w-full cursor-zoom-in overflow-hidden bg-[var(--v2-sheet)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--v2-green)] ${aspectClass}`}
          >
            <img
              src={desktopSrc}
              alt={alt}
              width={1700}
              height={1050}
              loading="eager"
              decoding="async"
              className="size-full object-contain object-top"
            />
          </button>
        </div>

        {companion && companionSrc && (
          <button
            type="button"
            aria-label={`Open full-size ${companion.kind === 'iphone' ? 'iPhone' : 'iPad'} preview`}
            onClick={() =>
              setLightboxImage({
                src: companionSrc,
                alt: companion.alt,
                label: companion.alt,
                width: companion.kind === 'iphone' ? 600 : 1100,
                height: companion.kind === 'iphone' ? 1304 : 825
              })
            }
            className={
              companion.kind === 'iphone'
                ? `hidden md:block absolute ${sidePos} -bottom-6 z-20 w-[21%] max-w-[216px] cursor-zoom-in rounded-[34px] text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2`
                : `hidden md:block absolute ${sidePos} -bottom-6 z-20 w-[43%] max-w-[460px] cursor-zoom-in rounded-[22px] text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2`
            }
          >
            {companion.kind === 'iphone' ? (
              <div className="rounded-[34px] bg-[#161618] p-[7px] ring-1 ring-white/20 shadow-[0_30px_60px_-14px_rgb(0_0_0/0.46),0_8px_20px_-6px_rgb(0_0_0/0.24)]">
                <div className="relative aspect-[1206/2622] w-full overflow-hidden rounded-[27px] bg-[var(--v2-sheet)]">
                  <img
                    src={companionSrc}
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
                    src={companionSrc}
                    alt={companion.alt}
                    width={1100}
                    height={825}
                    decoding="async"
                    className="size-full object-cover object-top"
                  />
                </div>
              </div>
            )}
          </button>
        )}

        {companion && companionSrc && companion.kind === 'iphone' && (
          <div className="mt-6 flex justify-center md:hidden">
            <div className="w-[210px] rounded-[32px] bg-[#161618] p-[6px] ring-1 ring-white/20 shadow-[0_24px_48px_-16px_rgb(0_0_0/0.35)]">
              <div className="relative aspect-[1206/2622] w-full overflow-hidden rounded-[26px] bg-[var(--v2-sheet)]">
                <img
                  src={companionSrc}
                  alt={companion.alt}
                  width={600}
                  height={1304}
                  loading="lazy"
                  decoding="async"
                  className="size-full object-cover object-top"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      <V2HeroLightbox image={lightboxImage} reducedMotion={reducedMotion} onClose={closeLightbox} />
    </>
  )
}

export interface V2FaqItem {
  readonly id?: string
  readonly question: string
  readonly answer: string
}

export function V2TwoColFaq({
  id = 'faq',
  eyebrow = 'FAQ',
  title = 'Common questions.',
  subtitle = 'Straight answers about how it works on your device.',
  items,
  moreLink
}: {
  id?: string
  eyebrow?: string
  title?: string
  subtitle?: string
  items: readonly V2FaqItem[]
  moreLink?: { readonly label: string; readonly to: string }
}) {
  const [openIndex, setOpenIndex] = useState<number | null>(0)

  return (
    <RailChapter id={id} bodyClassName="px-5 sm:px-8 lg:px-12 py-16 sm:py-24 lg:py-28">
      <div className="grid w-full max-w-[1030px] grid-cols-1 gap-10 lg:grid-cols-[300px_1fr] lg:gap-16">
        <div className="flex flex-col items-start lg:sticky lg:top-20 lg:self-start">
          <span className="v2-font-ui text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
            {eyebrow}
          </span>
          <h2 className="mt-2.5 text-[clamp(1.75rem,3vw,2.5rem)] font-medium leading-[1.1] tracking-[-0.03em] text-[var(--v2-ink)]">
            {title}
          </h2>
          <p className="mt-3 text-[15px] leading-[1.6] text-[var(--v2-ink-soft)]">{subtitle}</p>
          {moreLink && (
            <Link
              to={moreLink.to}
              className="mt-5 inline-flex items-center gap-1.5 text-[14px] font-medium text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-4 transition-colors hover:text-[var(--v2-accent)] hover:decoration-[var(--v2-accent)]"
            >
              <span>{moreLink.label}</span>
              <V2ArrowRightIcon />
            </Link>
          )}
        </div>

        <div className="flex w-full flex-col border-t border-[var(--v2-rule)]">
          {items.map((item, idx) => {
            const isOpen = openIndex === idx
            const panelId = `${id}-panel-${item.id ?? idx}`
            return (
              <div key={item.id ?? item.question} className="border-b border-[var(--v2-rule)]">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => setOpenIndex(isOpen ? null : idx)}
                  className="flex w-full cursor-pointer items-center justify-between gap-4 py-5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
                >
                  <span className="text-[16px] font-medium leading-[1.4] text-[var(--v2-ink)] sm:text-[17px]">
                    {item.question}
                  </span>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    className={`shrink-0 transition-colors ${
                      isOpen ? 'text-[var(--v2-ink)]' : 'text-[var(--v2-ink-faint)]'
                    }`}
                  >
                    {isOpen ? (
                      <path
                        d="M5 12h14"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                      />
                    ) : (
                      <path
                        d="M12 5v14M5 12h14"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                      />
                    )}
                  </svg>
                </button>
                {isOpen && (
                  <div
                    id={panelId}
                    className="-mt-1 max-w-[620px] pb-5 text-[15px] leading-[1.65] text-[var(--v2-ink-soft)]"
                  >
                    {item.answer}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </RailChapter>
  )
}

export interface V2WorksWithCard {
  readonly label: string
  readonly title: string
  readonly description: string
  readonly to: string
  readonly badgeTone?: 'sage' | 'peach' | 'sky' | 'lilac' | 'rose' | 'mint' | 'stone'
}

export function V2WorksWithStrip({
  heading = 'Works with the rest.',
  headingMuted = 'Same vault.',
  items
}: {
  heading?: string
  headingMuted?: string
  items: readonly V2WorksWithCard[]
}) {
  return (
    <RailChapter bodyClassName="px-5 sm:px-8 lg:px-12 py-16 sm:py-24">
      <div className="flex w-full max-w-[1080px] flex-col items-center">
        <h2 className="text-center text-[clamp(1.5rem,2.6vw,2.25rem)] font-medium leading-[1.14] tracking-[-0.03em] text-[var(--v2-ink)]">
          {heading} <span className="v2-two">{headingMuted}</span>
        </h2>

        <div className="mt-10 grid w-full grid-cols-1 gap-4 md:grid-cols-3">
          {items.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="group flex flex-col justify-between gap-4 rounded-[22px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-6 text-start transition-[border-color,transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:border-[var(--v2-rule-strong)] hover:shadow-[var(--v2-obj-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
            >
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="v2-feature-badge" data-badge-tone={item.badgeTone ?? 'stone'}>
                    {item.label}
                  </span>
                  <V2ArrowRightIcon className="size-4 text-[var(--v2-ink-faint)] transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-[var(--v2-ink)]" />
                </div>
                <h3 className="text-[18px] font-medium leading-[1.28] tracking-[-0.02em] text-[var(--v2-ink)]">
                  {item.title}
                </h3>
                <p className="text-[14px] leading-[1.55] text-[var(--v2-ink-soft)]">
                  {item.description}
                </p>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </RailChapter>
  )
}
