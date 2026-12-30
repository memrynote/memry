import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { ALTERNATIVES, COMPARE_CARDS } from '@/lib/alternatives'
import { REDDIT_URL } from '@/lib/constants'
import { BASE_URL, PAGE_META } from '@/lib/seo'
import { V2FinalCta } from '@/v2/components/V2ClosingSections'
import { V2ArrowRightIcon, V2EyebrowBadge } from '@/v2/components/V2InnerPrimitives'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { RailChapter } from '@/v2/components/V2Primitives'
import { CompareConstantsBento } from './CompareConstantsBento'
import { COMPARE_CATEGORIES, getAlternativeEnhancement, getHubBlurb } from './enhancements'
import type { CompareCategory } from './types'

function buildCompareHubJsonLd(): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    '@id': `${BASE_URL}/compare#collection`,
    url: `${BASE_URL}/compare`,
    name: PAGE_META.compare.title,
    description: PAGE_META.compare.description,
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: ALTERNATIVES.length,
      itemListElement: ALTERNATIVES.map((alt, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        name: `memrynote vs ${alt.competitor}`,
        url: `${BASE_URL}${PAGE_META[alt.pageKey].path}`
      }))
    }
  })
}

const COMPARE_HUB_JSON_LD = buildCompareHubJsonLd()

export function ComparePageV2() {
  const [category, setCategory] = useState<CompareCategory>('all')
  const [query, setQuery] = useState('')
  const [expandedMobileKey, setExpandedMobileKey] = useState<string>(ALTERNATIVES[0]?.pageKey ?? '')

  const filteredAlternatives = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    return ALTERNATIVES.filter((alt) => {
      const enh = getAlternativeEnhancement(alt.pageKey)
      if (category !== 'all' && enh.category !== category) return false
      if (!trimmed) return true
      const card = COMPARE_CARDS[alt.pageKey]
      return (
        alt.competitor.toLowerCase().includes(trimmed) ||
        enh.categoryLabel.toLowerCase().includes(trimmed) ||
        (card?.tagline.toLowerCase().includes(trimmed) ?? false)
      )
    })
  }, [category, query])

  return (
    <>
      <PageHead page="compare" pageJsonLd={COMPARE_HUB_JSON_LD} />

      <V2PageShell contentId="v2-compare-content">
        {/* Hero + 19-app grid (desktop) / expandable list (mobile) */}
        <section className="relative flex w-full flex-col items-center overflow-hidden px-5 pb-16 pt-14 text-center sm:px-8 sm:pb-24 sm:pt-20 lg:px-12 lg:pt-24">
          <div
            aria-hidden="true"
            className="v2-hero-grid-top pointer-events-none absolute start-1/2 top-0 h-[26rem] w-screen -translate-x-1/2 rtl:translate-x-1/2"
          />
          <div
            aria-hidden="true"
            style={{ backgroundImage: 'var(--v2-hero-glow-top)' }}
            className="pointer-events-none absolute start-1/2 top-[-14rem] h-[34rem] w-[58rem] -translate-x-1/2 rtl:translate-x-1/2"
          />

          <div className="relative z-10 mb-5">
            <V2EyebrowBadge tone="warm">Compare</V2EyebrowBadge>
          </div>

          <h1 className="relative z-10 flex max-w-[46rem] flex-col items-center text-center text-[clamp(2.25rem,4.8vw,4rem)] font-medium leading-[1.06] tracking-[-0.04em] text-balance">
            <span className="text-[var(--v2-ink)]">memrynote vs</span>
            <span className="v2-two block">the app you use now.</span>
          </h1>

          <p className="relative z-10 mx-auto mt-5 max-w-[36rem] text-center text-[16px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[18px]">
            Pick the app you use today and see how it compares: notes, tasks, a calendar and a daily
            journal in one local-first app, stored as plain Markdown files you own.
          </p>

          {/* Subtle category filter + quick filter input */}
          <div className="relative z-10 mt-9 flex w-full max-w-[1080px] flex-col items-center justify-between gap-3 sm:mt-11 lg:flex-row">
            <div
              role="tablist"
              aria-label="Filter comparisons by category"
              className="flex flex-wrap items-center justify-center gap-1.5 lg:justify-start"
            >
              {COMPARE_CATEGORIES.map((cat) => {
                const active = category === cat.id
                return (
                  <button
                    key={cat.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setCategory(cat.id)}
                    className={`v2-font-ui h-8 cursor-pointer rounded-full px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                      active
                        ? 'bg-[var(--v2-ink)] text-[var(--v2-paper)]'
                        : 'border border-[var(--v2-rule)] bg-[var(--v2-sheet)] text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                    }`}
                  >
                    {cat.label}
                  </button>
                )
              })}
            </div>

            <div className="relative w-full max-w-[260px]">
              <label htmlFor="compare-search" className="sr-only">
                Search app comparisons
              </label>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
                className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-[var(--v2-ink-faint)]"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                id="compare-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter 19 apps…"
                className="v2-font-ui h-9 w-full rounded-full border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] pe-3.5 ps-9 text-[13px] text-[var(--v2-ink)] placeholder:text-[var(--v2-ink-faint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
              />
            </div>
          </div>

          {/* Desktop & Tablet 4-col Card Grid (Paper EEA-0 EG5-0) */}
          <div className="relative z-10 mt-8 hidden w-full max-w-[1080px] sm:grid sm:grid-cols-2 sm:gap-3 lg:grid-cols-4">
            {filteredAlternatives.map((alt) => {
              const meta = PAGE_META[alt.pageKey]
              const card = COMPARE_CARDS[alt.pageKey]
              return (
                <Link
                  key={alt.pageKey}
                  to={meta.path}
                  className="group flex min-h-[224px] flex-col justify-between rounded-[22px] bg-[var(--v2-tile)] p-5.5 text-start transition-[transform,box-shadow,background-color] duration-200 hover:-translate-y-0.5 hover:shadow-[var(--v2-obj-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
                >
                  <div className="flex flex-col gap-3.5">
                    <span className="flex size-11 shrink-0 items-center justify-center rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] shadow-sm">
                      {card && (
                        <img
                          src={`/compare-logos/${card.logo}`}
                          alt={`${alt.competitor} logo`}
                          width={26}
                          height={26}
                          loading="lazy"
                          className="size-6.5 object-contain"
                        />
                      )}
                    </span>
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[17px] font-semibold leading-5.5 tracking-[-0.01em] text-[var(--v2-ink)]">
                        memrynote vs {alt.competitor}
                      </span>
                      <span className="text-[14px] leading-5 text-[var(--v2-ink-soft)]">
                        {card?.tagline}
                      </span>
                    </div>
                  </div>
                  <span className="mt-4 inline-flex items-center gap-1.5 text-[14px] font-medium text-[var(--v2-badge-warm-accent)]">
                    <span>Compare</span>
                    <V2ArrowRightIcon className="transition-transform duration-200 group-hover:translate-x-0.5" />
                  </span>
                </Link>
              )
            })}

            {/* 20th card: Your app is not here? (Paper F42-0) */}
            <a
              href={REDDIT_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="group flex min-h-[224px] flex-col justify-between rounded-[22px] border border-dashed border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] p-5.5 text-start transition-colors hover:border-[var(--v2-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
            >
              <div className="flex flex-col gap-3.5">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-[12px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] text-[var(--v2-badge-warm-accent)]">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </span>
                <div className="flex flex-col gap-1.5">
                  <span className="text-[17px] font-semibold leading-5.5 tracking-[-0.01em] text-[var(--v2-ink)]">
                    Your app is not here?
                  </span>
                  <span className="text-[14px] leading-5 text-[var(--v2-ink-soft)]">
                    Tell us what you use and what would make you switch.
                  </span>
                </div>
              </div>
              <span className="mt-4 inline-flex items-center gap-1.5 text-[14px] font-medium text-[var(--v2-badge-warm-accent)]">
                <span>Send feedback</span>
                <V2ArrowRightIcon className="transition-transform duration-200 group-hover:translate-x-0.5" />
              </span>
            </a>
          </div>

          {/* Mobile Expandable List (Paper GBJ-0 GHA-0) */}
          <div className="relative z-10 mt-8 flex w-full flex-col border-t border-[var(--v2-rule)] text-start sm:hidden">
            {filteredAlternatives.map((alt) => {
              const meta = PAGE_META[alt.pageKey]
              const card = COMPARE_CARDS[alt.pageKey]
              const isOpen = expandedMobileKey === alt.pageKey
              const blurb = getHubBlurb(alt.pageKey)

              return (
                <div key={alt.pageKey} className="border-b border-[var(--v2-rule)] py-4">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setExpandedMobileKey(isOpen ? '' : alt.pageKey)}
                    className="flex w-full cursor-pointer items-center gap-3 text-start focus-visible:rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                  >
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-[11px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)]">
                      {card && (
                        <img
                          src={`/compare-logos/${card.logo}`}
                          alt=""
                          width={22}
                          height={22}
                          loading="lazy"
                          className="size-5.5 object-contain"
                        />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[16px] font-semibold leading-5 text-[var(--v2-ink)]">
                        memrynote vs {alt.competitor}
                      </span>
                      <span className="mt-0.5 block text-[13px] leading-4.5 text-[var(--v2-ink-soft)]">
                        {card?.tagline}
                      </span>
                    </span>
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      aria-hidden="true"
                      className={`shrink-0 text-[var(--v2-ink-faint)] transition-transform ${
                        isOpen ? 'rotate-180' : ''
                      }`}
                    >
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </button>

                  {isOpen && (
                    <div className="mt-3 flex flex-col gap-3 ps-[52px]">
                      <p className="text-[14.5px] leading-[1.6] text-[var(--v2-ink-soft)]">
                        {blurb}
                      </p>
                      <Link
                        to={meta.path}
                        className="inline-flex items-center gap-1.5 text-[14px] font-medium text-[var(--v2-badge-warm-accent)]"
                      >
                        <span>Full {alt.competitor} comparison</span>
                        <V2ArrowRightIcon />
                      </Link>
                    </div>
                  )}
                </div>
              )
            })}

            <a
              href={REDDIT_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Your app is not here? Send feedback"
              className="flex items-center gap-3 border-b border-[var(--v2-rule)] py-4"
            >
              <span className="flex size-10 shrink-0 items-center justify-center rounded-[11px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] text-[var(--v2-badge-warm-accent)]">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </span>
              <span className="flex flex-col">
                <span className="text-[15px] font-semibold text-[var(--v2-ink)]">
                  Your app is not here?
                </span>
                <span className="text-[13.5px] font-medium text-[var(--v2-badge-warm-accent)]">
                  Send feedback
                </span>
              </span>
            </a>
          </div>

          {filteredAlternatives.length === 0 && (
            <div className="relative z-10 mt-8 rounded-[20px] bg-[var(--v2-tile)] px-6 py-8 text-center">
              <p className="text-[15px] text-[var(--v2-ink-soft)]">
                No comparisons match “{query}”.
              </p>
              <button
                type="button"
                onClick={() => {
                  setCategory('all')
                  setQuery('')
                }}
                className="v2-btn v2-btn-ghost v2-btn-sm mt-3"
              >
                Reset filters
              </button>
            </div>
          )}
        </section>

        {/* Ch · Constants (Paper F64-0 & GTH-0) */}
        <CompareConstantsBento />

        {/* Ch · Closer look (Paper FDA-0) */}
        <RailChapter id="closer-look" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-32">
          <div className="grid w-full max-w-[1080px] grid-cols-1 gap-10 lg:grid-cols-[300px_1fr] lg:gap-16">
            <div className="flex flex-col items-start gap-4 lg:sticky lg:top-20 lg:self-start">
              <h2 className="text-[clamp(1.75rem,3vw,2.5rem)] font-medium leading-[1.08] tracking-[-0.035em] text-[var(--v2-ink)]">
                A closer look
                <span className="v2-two block">at each app.</span>
              </h2>
              <p className="text-[15px] leading-[1.6] text-[var(--v2-ink-soft)]">
                How memrynote differs, app by app. Each full comparison has a feature table,
                pricing, a switching guide and answers to common questions.
              </p>
              <p className="text-[13px] leading-[1.5] text-[var(--v2-ink-faint)]">
                Comparisons reflect each app’s native, out-of-the-box features as of mid-2026.
              </p>
            </div>

            <div className="flex w-full flex-col border-b border-[var(--v2-rule)]">
              {ALTERNATIVES.map((alt) => {
                const meta = PAGE_META[alt.pageKey]
                const card = COMPARE_CARDS[alt.pageKey]
                const blurb = getHubBlurb(alt.pageKey)

                return (
                  <article
                    key={alt.pageKey}
                    className="flex items-start gap-4 border-t border-[var(--v2-rule)] py-7 sm:gap-5"
                  >
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-[11px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)]">
                      {card && (
                        <img
                          src={`/compare-logos/${card.logo}`}
                          alt=""
                          width={22}
                          height={22}
                          loading="lazy"
                          className="size-5.5 object-contain"
                        />
                      )}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                      <h3 className="text-[20px] font-semibold leading-6.5 tracking-[-0.02em] text-[var(--v2-ink)]">
                        memrynote vs {alt.competitor}
                      </h3>
                      <p className="text-[15.5px] leading-[1.65] text-[var(--v2-ink-soft)]">
                        {blurb}
                      </p>
                      <Link
                        to={meta.path}
                        className="group mt-1 inline-flex w-fit items-center gap-1.5 text-[14px] font-medium text-[var(--v2-badge-warm-accent)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                      >
                        <span>Full {alt.competitor} comparison</span>
                        <V2ArrowRightIcon className="transition-transform duration-200 group-hover:translate-x-0.5" />
                      </Link>
                    </div>
                  </article>
                )
              })}
            </div>
          </div>
        </RailChapter>

        {/* Ch · Final CTA (Paper FYN-0) */}
        <V2FinalCta
          location="v2-compare-closing"
          secondaryAction="pricing"
          line1="Close the other tabs."
          line2="Keep one calm place."
        />
      </V2PageShell>
    </>
  )
}
