import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { DISCORD_URL, GITHUB_URL } from '@/lib/constants'
import { scrollToLandingTarget } from '@/lib/smooth-scroll'
import {
  ALL_FEATURES,
  ALPHABET_LETTERS,
  countFeaturesByPillar,
  FEATURE_PILLAR_BY_ID,
  FEATURE_PILLARS,
  filterFeatures,
  groupFeaturesByLetter,
  REASSURANCE_TOGGLES,
  type AlphabetLetter,
  type FeaturePillarId,
  type ReassuranceToggleId
} from '../data/all-features-data'
import { RailCrosshairs } from './V2Primitives'

function formatFeatureCount(count: number): string {
  const padded = String(count).padStart(2, '0')
  return count === 1 ? `${padded} feature` : `${padded} features`
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function createInitialToggles(): Record<ReassuranceToggleId, boolean> {
  return {
    journal: true,
    calendar: false,
    ai: false
  }
}

function centerLetterInNav(nav: HTMLElement | null, btn: HTMLButtonElement | null) {
  if (!nav || !btn || nav.scrollWidth <= nav.clientWidth) return
  const targetLeft = btn.offsetLeft - nav.clientWidth / 2 + btn.offsetWidth / 2
  nav.scrollTo({
    left: Math.max(0, Math.min(targetLeft, nav.scrollWidth - nav.clientWidth)),
    behavior: 'auto'
  })
}

export function V2AllFeaturesDirectory() {
  const [selectedPillar, setSelectedPillar] = useState<FeaturePillarId | 'all'>('all')
  const [query, setQuery] = useState('')
  const [activeLetter, setActiveLetter] = useState<AlphabetLetter>('A')
  const [toggles, setToggles] = useState<Record<ReassuranceToggleId, boolean>>(createInitialToggles)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const stickyControlsRef = useRef<HTMLDivElement>(null)
  const letterNavRef = useRef<HTMLElement>(null)
  const letterButtonRefs = useRef<Partial<Record<AlphabetLetter, HTMLButtonElement | null>>>({})

  const filtered = useMemo(
    () => filterFeatures(ALL_FEATURES, { pillar: selectedPillar, query }),
    [selectedPillar, query]
  )
  const groups = useMemo(() => groupFeaturesByLetter(filtered), [filtered])
  const pillarCounts = useMemo(() => countFeaturesByPillar(ALL_FEATURES), [])

  const populatedLetters = useMemo(() => new Set(groups.map((group) => group.letter)), [groups])
  const effectiveActiveLetter: AlphabetLetter | null = populatedLetters.has(activeLetter)
    ? activeLetter
    : (groups[0]?.letter ?? null)

  // Press `/` anywhere outside an input to jump directly to the feature filter.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === '/' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !isEditableTarget(event.target)
      ) {
        event.preventDefault()
        searchInputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const getStickyBottomOffset = () => 48 + (stickyControlsRef.current?.offsetHeight ?? 128)

  // Quietly track the visible letter section while scrolling.
  useEffect(() => {
    if (groups.length === 0) return undefined

    let frame = 0
    const syncActiveLetter = () => {
      frame = 0
      const threshold = 48 + (stickyControlsRef.current?.offsetHeight ?? 128) + 24
      let current = groups[0]?.letter ?? 'A'
      for (const group of groups) {
        const el = document.getElementById(`letter-${group.letter}`)
        if (!el) continue
        if (el.getBoundingClientRect().top <= threshold) {
          current = group.letter
        } else {
          break
        }
      }
      setActiveLetter(current)
      centerLetterInNav(letterNavRef.current, letterButtonRefs.current[current] ?? null)
    }

    const scheduleSync = () => {
      if (frame) return
      frame = window.requestAnimationFrame(syncActiveLetter)
    }

    syncActiveLetter()
    window.addEventListener('scroll', scheduleSync, { passive: true })
    window.addEventListener('resize', scheduleSync)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      window.removeEventListener('scroll', scheduleSync)
      window.removeEventListener('resize', scheduleSync)
    }
  }, [groups])

  const handleJumpToLetter = (letter: AlphabetLetter) => {
    if (!populatedLetters.has(letter)) return
    setActiveLetter(letter)
    centerLetterInNav(letterNavRef.current, letterButtonRefs.current[letter] ?? null)
    const target = document.getElementById(`letter-${letter}`)
    if (!target) return
    const targetY = target.getBoundingClientRect().top + window.scrollY - getStickyBottomOffset()
    scrollToLandingTarget(Math.max(0, Math.round(targetY)), { offset: 0 })
  }

  const handleResetFilters = () => {
    setSelectedPillar('all')
    setQuery('')
    searchInputRef.current?.focus()
  }

  const isFiltered = selectedPillar !== 'all' || query.trim().length > 0
  const disabledModules = REASSURANCE_TOGGLES.filter((item) => !toggles[item.id]).map(
    (item) => item.label
  )

  return (
    <>
      <div className="w-full">
        {/* Sticky controls: search, pillar filter tabs, and A-Z jump bar */}
        <div
          ref={stickyControlsRef}
          className="sticky top-12 z-30 w-full border-y border-[var(--v2-rule)] bg-[color-mix(in_oklab,var(--v2-paper)_88%,transparent)] backdrop-blur-xl backdrop-saturate-150"
        >
          <RailCrosshairs />

          <div className="flex flex-col gap-2 border-b border-[var(--v2-rule)] px-4 py-2.5 sm:gap-3 sm:px-8 sm:py-3.5 lg:flex-row lg:items-center lg:justify-between lg:gap-4 lg:px-12 lg:py-4">
            <div className="flex h-[34px] w-full shrink-0 items-center gap-2 rounded-[10px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-3 transition-colors focus-within:border-[var(--v2-rule-strong)] focus-within:ring-2 focus-within:ring-[var(--v2-green)] focus-within:ring-offset-1 sm:h-[38px] lg:w-[244px]">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="shrink-0 text-[var(--v2-ink-faint)]"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                ref={searchInputRef}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    if (query) {
                      setQuery('')
                    } else {
                      event.currentTarget.blur()
                    }
                  }
                }}
                placeholder={`Filter ${ALL_FEATURES.length} features…`}
                aria-label="Filter features"
                className="v2-font-ui min-w-0 flex-1 bg-transparent text-[13px] leading-[18px] text-[var(--v2-ink)] outline-none placeholder:text-[var(--v2-ink-faint)] [&::-webkit-search-cancel-button]:hidden"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                  className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-[var(--v2-ink-soft)] transition-colors hover:bg-[var(--v2-paper-sunk)] hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              ) : (
                <kbd
                  aria-hidden="true"
                  className="v2-font-mono hidden h-5 shrink-0 items-center rounded-[5px] border border-[var(--v2-rule)] bg-[var(--v2-paper)] px-1.5 text-[11px] leading-[14px] text-[var(--v2-ink-faint)] sm:inline-flex"
                >
                  /
                </kbd>
              )}
            </div>

            <div
              role="tablist"
              aria-label="Filter features by area"
              className="-mx-4 flex items-center gap-1 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:-mx-8 sm:px-8 lg:mx-0 lg:overflow-visible lg:px-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={selectedPillar === 'all'}
                onClick={() => setSelectedPillar('all')}
                className={`inline-flex h-[30px] shrink-0 cursor-pointer items-center rounded-full px-3 text-[13px] font-medium leading-4 whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                  selectedPillar === 'all'
                    ? 'bg-[var(--v2-ink)] text-[var(--v2-paper)]'
                    : 'text-[var(--v2-ink-soft)] hover:bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] hover:text-[var(--v2-ink)]'
                }`}
              >
                All · {ALL_FEATURES.length}
              </button>

              {FEATURE_PILLARS.map((pillar) => {
                const isSelected = selectedPillar === pillar.id
                return (
                  <button
                    key={pillar.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setSelectedPillar(pillar.id)}
                    title={`${pillar.label} (${pillarCounts[pillar.id]})`}
                    className={`inline-flex h-[30px] shrink-0 cursor-pointer items-center rounded-full px-2.5 text-[13px] font-medium leading-4 whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] lg:px-2 ${
                      isSelected
                        ? 'bg-[var(--v2-ink)] text-[var(--v2-paper)]'
                        : 'text-[var(--v2-ink-soft)] hover:bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] hover:text-[var(--v2-ink)]'
                    }`}
                  >
                    {pillar.label}
                  </button>
                )
              })}
            </div>
          </div>

          <nav
            ref={letterNavRef}
            aria-label="Jump to letter"
            className="flex items-center justify-between gap-0.5 overflow-x-auto px-4 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:px-8 sm:py-2.5 lg:px-12 lg:py-3"
          >
            {ALPHABET_LETTERS.map((letter) => {
              const hasItems = populatedLetters.has(letter)
              const isActive = effectiveActiveLetter === letter && hasItems
              return (
                <button
                  key={letter}
                  ref={(el) => {
                    letterButtonRefs.current[letter] = el
                  }}
                  type="button"
                  disabled={!hasItems}
                  aria-current={isActive ? 'location' : undefined}
                  aria-label={hasItems ? `Jump to letter ${letter}` : `No features under ${letter}`}
                  onClick={() => handleJumpToLetter(letter)}
                  className={`inline-flex size-[28px] shrink-0 items-center justify-center rounded-[7px] text-[12px] leading-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] sm:size-[30px] sm:text-[13px] ${
                    isActive
                      ? 'cursor-pointer border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] font-semibold text-[var(--v2-badge-warm-accent)]'
                      : hasItems
                        ? 'cursor-pointer font-medium text-[var(--v2-ink)] hover:bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)]'
                        : 'cursor-default font-normal text-[var(--v2-ink-faint)] opacity-45'
                  }`}
                >
                  {letter}
                </button>
              )
            })}
          </nav>
        </div>

        {/* Active filter summary line */}
        {isFiltered && (
          <div
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--v2-rule)] bg-[color-mix(in_oklab,var(--v2-ink)_2%,transparent)] px-4 py-3 sm:px-8 lg:px-12"
          >
            <p className="v2-font-ui text-[13px] leading-[18px] text-[var(--v2-ink-soft)]">
              Showing{' '}
              <strong className="font-semibold text-[var(--v2-ink)] tabular-nums">
                {filtered.length}
              </strong>{' '}
              {filtered.length === 1 ? 'feature' : 'features'}
              {selectedPillar !== 'all' && (
                <>
                  {' '}
                  in{' '}
                  <strong className="font-medium text-[var(--v2-ink)]">
                    {FEATURE_PILLAR_BY_ID[selectedPillar].label}
                  </strong>
                </>
              )}
              {query.trim() && (
                <>
                  {' '}
                  matching{' '}
                  <strong className="font-medium text-[var(--v2-ink)]">“{query.trim()}”</strong>
                </>
              )}
            </p>
            <button
              type="button"
              onClick={handleResetFilters}
              className="v2-font-ui cursor-pointer text-[13px] font-medium text-[var(--v2-badge-warm-accent)] underline-offset-2 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              Reset filters
            </button>
          </div>
        )}

        {/* A-Z Swiss Ruled Directory */}
        <div className="flex w-full flex-col">
          {groups.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-5 py-24 text-center sm:px-8">
              <p className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--v2-ink)]">
                No matching features
              </p>
              <p className="v2-font-ui max-w-[380px] pt-2 text-[14px] leading-[21px] text-[var(--v2-ink-soft)]">
                Nothing in the A–Z directory matches “{query.trim()}”
                {selectedPillar !== 'all'
                  ? ` under ${FEATURE_PILLAR_BY_ID[selectedPillar].label}`
                  : ''}
                .
              </p>
              <button
                type="button"
                onClick={handleResetFilters}
                className="v2-btn v2-btn-ghost v2-btn-sm mt-5"
              >
                Show all {ALL_FEATURES.length} features
              </button>
              <p className="v2-font-ui max-w-[440px] pt-5 text-[13px] leading-[20px] text-[var(--v2-ink-faint)]">
                Missing something? Check the{' '}
                <Link
                  to="/roadmap"
                  className="font-medium text-[var(--v2-ink-soft)] underline decoration-[var(--v2-rule-strong)] underline-offset-[3px] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                >
                  public roadmap
                </Link>
                , ask on{' '}
                <a
                  href={`${GITHUB_URL}/issues`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-[var(--v2-ink-soft)] underline decoration-[var(--v2-rule-strong)] underline-offset-[3px] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                >
                  GitHub Issues
                </a>
                , or leave feedback on{' '}
                <a
                  href={DISCORD_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-[var(--v2-ink-soft)] underline decoration-[var(--v2-rule-strong)] underline-offset-[3px] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                >
                  Discord
                </a>
                .
              </p>
            </div>
          ) : (
            groups.map((group) => {
              const isActiveGroup = effectiveActiveLetter === group.letter
              return (
                <section
                  key={group.letter}
                  id={`letter-${group.letter}`}
                  data-letter={group.letter}
                  aria-labelledby={`letter-heading-${group.letter}`}
                  className="flex w-full scroll-mt-[184px] flex-col items-start gap-6 border-b border-[var(--v2-rule)] px-5 py-10 last:border-b-0 sm:px-8 lg:scroll-mt-[172px] lg:flex-row lg:gap-12 lg:px-12 lg:py-11"
                >
                  <div className="flex shrink-0 flex-row items-baseline gap-3 lg:w-[156px] lg:flex-col lg:items-start lg:gap-1.5">
                    <h2
                      id={`letter-heading-${group.letter}`}
                      className="text-[44px] font-semibold leading-none tracking-[-0.04em] text-[var(--v2-ink)] lg:text-[52px]"
                    >
                      {group.letter}
                    </h2>
                    {isActiveGroup && (
                      <span
                        aria-hidden="true"
                        className="hidden h-[2px] w-5 rounded-full bg-[var(--v2-accent)] lg:block"
                      />
                    )}
                    <span className="v2-font-mono text-[11px] leading-4 text-[var(--v2-ink-faint)] tabular-nums lg:pt-1">
                      {formatFeatureCount(group.items.length)}
                    </span>
                  </div>

                  <div className="grid w-full flex-1 grid-cols-1 gap-x-11 gap-y-7 md:grid-cols-2">
                    {group.items.map((feature) => {
                      const pillar = FEATURE_PILLAR_BY_ID[feature.pillar]
                      return (
                        <article
                          key={feature.id}
                          className="flex min-w-0 flex-col gap-1.5 text-start"
                        >
                          <div className="flex items-start justify-between gap-2 sm:gap-3">
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                              <h3 className="text-[16px] font-semibold leading-[22px] tracking-[-0.015em] text-[var(--v2-ink)]">
                                {feature.guide ? (
                                  <Link
                                    to={feature.guide}
                                    className="underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-4"
                                  >
                                    {feature.title}{' '}
                                    <span
                                      aria-hidden="true"
                                      className="inline-block text-[var(--v2-ink-soft)] rtl:rotate-180"
                                    >
                                      →
                                    </span>
                                  </Link>
                                ) : (
                                  feature.title
                                )}
                              </h3>
                              {feature.tag && (
                                <span className="v2-font-mono inline-flex h-5 shrink-0 items-center rounded-[5px] border border-[var(--v2-rule)] bg-[var(--v2-paper-sunk)] px-1.5 text-[11px] leading-[14px] text-[var(--v2-ink-soft)]">
                                  {feature.tag}
                                </span>
                              )}
                            </div>
                            <span
                              data-badge-tone={pillar.tone}
                              className="v2-feature-badge mt-[1px]"
                            >
                              {pillar.label}
                            </span>
                          </div>
                          <p className="v2-font-ui text-[14px] leading-[21px] text-[var(--v2-ink-soft)]">
                            {feature.description}
                          </p>
                        </article>
                      )
                    })}
                  </div>
                </section>
              )
            })
          )}
        </div>
      </div>

      {/* Reassurance stone band: every feature is a toggle */}
      <section
        aria-labelledby="v2-toggle-reassurance-heading"
        className="relative flex w-full justify-center border-t border-[var(--v2-rule)] px-5 py-12 sm:px-8 lg:px-12 lg:py-14"
      >
        <RailCrosshairs />
        <div className="flex w-full flex-col items-start justify-between gap-6 rounded-[20px] bg-[var(--v2-tile)] px-6 py-7 sm:px-9 sm:py-[30px] lg:flex-row lg:items-center lg:gap-10">
          <div className="flex max-w-[560px] flex-col gap-1.5 text-start">
            <h2
              id="v2-toggle-reassurance-heading"
              className="text-[20px] font-semibold leading-[26px] tracking-[-0.02em] text-[var(--v2-ink)]"
            >
              Don’t need all {ALL_FEATURES.length}?
            </h2>
            <p className="v2-font-ui text-[14px] leading-[21px] text-[var(--v2-ink-soft)]">
              {disabledModules.length === 0
                ? 'Every module can be switched off at any time in Settings. Disabled modules disappear cleanly — no empty sidebar rows, no clutter.'
                : `Turn off Calendar, Journal, Inbox, Tasks, Graph, Canvas or AI in Settings. Right now ${disabledModules.join(' and ')} ${disabledModules.length === 1 ? 'stays' : 'stay'} out of your sidebar cleanly.`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {REASSURANCE_TOGGLES.map((item) => {
              const isOn = toggles[item.id]
              return (
                <button
                  key={item.id}
                  type="button"
                  role="switch"
                  aria-checked={isOn}
                  onClick={() => setToggles((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
                  className="inline-flex h-[42px] shrink-0 cursor-pointer items-center gap-3 rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-3.5 transition-colors hover:border-[var(--v2-rule-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                >
                  <span
                    className={`v2-font-ui text-[13px] font-medium leading-4 transition-colors ${
                      isOn ? 'text-[var(--v2-ink)]' : 'text-[var(--v2-ink-faint)]'
                    }`}
                  >
                    {item.label}
                  </span>
                  <span
                    aria-hidden="true"
                    className={`flex h-[18px] w-8 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                      isOn
                        ? 'justify-end bg-[var(--v2-green)]'
                        : 'justify-start bg-[var(--v2-rule-strong)]'
                    }`}
                  >
                    <span className="size-3.5 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.2)]" />
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      </section>

      {/* Missing something? Roadmap, GitHub Issues & Discord */}
      <section
        aria-labelledby="v2-missing-feature-heading"
        className="relative flex w-full justify-center border-t border-[var(--v2-rule)] px-5 py-10 sm:px-8 lg:px-12 lg:py-11"
      >
        <RailCrosshairs />
        <div className="flex w-full flex-col items-start justify-between gap-5 lg:flex-row lg:items-center lg:gap-8">
          <div className="flex max-w-[540px] flex-col gap-1 text-start">
            <h2
              id="v2-missing-feature-heading"
              className="text-[18px] font-semibold leading-6 tracking-[-0.02em] text-[var(--v2-ink)]"
            >
              Missing something?
            </h2>
            <p className="v2-font-ui text-[14px] leading-[21px] text-[var(--v2-ink-soft)]">
              Check the public roadmap to see what’s planned, open a request on GitHub Issues, or
              leave feedback in Discord.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/roadmap"
              className="v2-font-ui inline-flex h-[38px] shrink-0 items-center gap-2 rounded-[10px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-3.5 text-[13px] font-medium text-[var(--v2-ink)] transition-colors hover:border-[var(--v2-rule-strong)] hover:bg-[var(--v2-paper-sunk)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <span>Public roadmap</span>
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="shrink-0 text-[var(--v2-ink-faint)] rtl:rotate-180"
              >
                <path d="M5 12h14" />
                <path d="m12 5 7 7-7 7" />
              </svg>
            </Link>

            <a
              href={`${GITHUB_URL}/issues`}
              target="_blank"
              rel="noopener noreferrer"
              className="v2-font-ui inline-flex h-[38px] shrink-0 items-center gap-2 rounded-[10px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-3.5 text-[13px] font-medium text-[var(--v2-ink)] transition-colors hover:border-[var(--v2-rule-strong)] hover:bg-[var(--v2-paper-sunk)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
                className="shrink-0 text-[var(--v2-ink-soft)]"
              >
                <path d="M12 2A10 10 0 0 0 8.84 21.5c.5.08.66-.23.66-.5v-1.69c-2.77.6-3.36-1.34-3.36-1.34-.46-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.87 1.52 2.34 1.07 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.92 0-1.11.38-2 1.03-2.71-.1-.25-.45-1.29.1-2.64 0 0 .84-.27 2.75 1.02.79-.22 1.65-.33 2.5-.33s1.71.11 2.5.33c1.91-1.29 2.75-1.02 2.75-1.02.55 1.35.2 2.39.1 2.64.65.71 1.03 1.6 1.03 2.71 0 3.82-2.34 4.66-4.57 4.91.36.31.69.92.69 1.85V21c0 .27.16.59.67.5A10 10 0 0 0 12 2Z" />
              </svg>
              <span>GitHub Issues</span>
            </a>

            <a
              href={DISCORD_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="v2-font-ui inline-flex h-[38px] shrink-0 items-center gap-2 rounded-[10px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-3.5 text-[13px] font-medium text-[var(--v2-ink)] transition-colors hover:border-[var(--v2-rule-strong)] hover:bg-[var(--v2-paper-sunk)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
                className="shrink-0 text-[var(--v2-ink-soft)]"
              >
                <path d="M20.32 4.37a19.8 19.8 0 0 0-4.89-1.52.07.07 0 0 0-.08.04c-.21.38-.44.87-.61 1.25a18.27 18.27 0 0 0-5.48 0 12.64 12.64 0 0 0-.62-1.25.08.08 0 0 0-.08-.04 19.74 19.74 0 0 0-4.88 1.52.07.07 0 0 0-.03.03C.53 9.04-.32 13.58.1 18.06a.08.08 0 0 0 .03.06 19.9 19.9 0 0 0 5.99 3.03.08.08 0 0 0 .08-.03c.46-.63.87-1.3 1.23-2a.08.08 0 0 0-.04-.11 13.1 13.1 0 0 1-1.87-.89.08.08 0 0 1-.01-.13c.13-.09.25-.19.37-.29a.07.07 0 0 1 .08-.01c3.93 1.79 8.18 1.79 12.06 0a.07.07 0 0 1 .08.01c.12.1.25.2.37.29a.08.08 0 0 1 0 .13c-.6.35-1.23.65-1.88.89a.08.08 0 0 0-.04.11c.36.7.77 1.37 1.22 2a.08.08 0 0 0 .09.03 19.84 19.84 0 0 0 6-3.03.08.08 0 0 0 .03-.06c.5-5.18-.84-9.68-3.55-13.66a.06.06 0 0 0-.03-.03ZM8.02 15.33c-1.18 0-2.16-1.08-2.16-2.42 0-1.33.96-2.42 2.16-2.42 1.21 0 2.18 1.1 2.16 2.42 0 1.34-.96 2.42-2.16 2.42Zm7.97 0c-1.18 0-2.16-1.08-2.16-2.42 0-1.33.96-2.42 2.16-2.42 1.21 0 2.18 1.1 2.16 2.42 0 1.34-.95 2.42-2.16 2.42Z" />
              </svg>
              <span>Discord</span>
            </a>
          </div>
        </div>
      </section>
    </>
  )
}
