import { ALL_FEATURES, FEATURE_SUMMARY_STATS } from '../data/all-features-data'

export function V2AllFeaturesHero() {
  return (
    <section
      aria-labelledby="v2-all-features-heading"
      className="w-full px-5 pb-14 pt-16 sm:px-8 sm:pb-16 sm:pt-20 lg:px-12 lg:pb-[76px] lg:pt-[92px]"
    >
      <div className="flex flex-col items-start justify-between gap-10 lg:flex-row lg:items-center lg:gap-12">
        <div className="flex max-w-[584px] flex-col items-start text-start">
          <div className="inline-flex h-[30px] shrink-0 items-center gap-[7px] rounded-[9px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] px-3 text-[13px] font-medium leading-4 text-[var(--v2-badge-warm-fg)]">
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--v2-badge-warm-accent)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="shrink-0"
            >
              <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
            </svg>
            <span>All features · A–Z</span>
          </div>

          <h1
            id="v2-all-features-heading"
            className="flex flex-col pt-6 text-[clamp(2.25rem,4vw,3.5rem)] font-semibold leading-[1.09] tracking-[-0.04em]"
          >
            <span className="text-[var(--v2-ink)]">Every tool in the vault.</span>
            <span className="v2-two">Plainly listed, A to Z.</span>
          </h1>

          <p className="max-w-[500px] pt-5 text-[17px] leading-[26px] text-[var(--v2-ink-soft)] sm:text-[18px] sm:leading-[27px]">
            {ALL_FEATURES.length} shipped capabilities across notes, inbox, tasks, journal,
            calendar, canvas and local AI. No plugins — and anything you don’t use turns off
            cleanly.
          </p>
        </div>

        <aside
          aria-label="Product summary"
          className="w-full shrink-0 overflow-hidden rounded-[22px] border border-[var(--v2-rule)] bg-[var(--v2-tile)] lg:w-[374px]"
        >
          <div className="grid grid-cols-2">
            {FEATURE_SUMMARY_STATS.map((stat, index) => {
              const isStartCol = index % 2 === 0
              return (
                <div
                  key={stat.label}
                  className={`flex flex-col gap-1 border-b border-[var(--v2-rule)] px-6 py-[22px] text-start ${
                    isStartCol ? 'border-e border-[var(--v2-rule)]' : ''
                  }`}
                >
                  <span className="text-[32px] font-semibold leading-[38px] tracking-[-0.04em] text-[var(--v2-ink)] tabular-nums sm:text-[34px]">
                    {stat.value}
                  </span>
                  <span className="v2-font-ui text-[12px] leading-4 text-[var(--v2-ink-soft)]">
                    {stat.label}
                  </span>
                </div>
              )
            })}
          </div>
          <div className="flex items-center gap-2 px-6 py-3.5 text-start">
            <span
              aria-hidden="true"
              className="size-[7px] shrink-0 rounded-full bg-[var(--v2-green)]"
            />
            <span className="v2-font-ui text-[12px] leading-4 text-[var(--v2-ink-soft)]">
              Every module is a toggle in Settings
            </span>
          </div>
        </aside>
      </div>
    </section>
  )
}
