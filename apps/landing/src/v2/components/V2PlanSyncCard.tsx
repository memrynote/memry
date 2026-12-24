import { useEffect, useState } from 'react'

const SYNC_STEPS = [
  'Saved to local vault',
  'Encrypted with XChaCha20',
  'Pushed to Google & CalDAV',
  'Live on all your devices'
] as const

const TICK_MS = 1050
const MAX_TICK = 7

export function V2PlanSyncCard() {
  const [tick, setTick] = useState(6)

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return undefined
    }
    const timer = window.setInterval(() => {
      if (document.hidden) return
      setTick((prev) => (prev >= MAX_TICK ? 0 : prev + 1))
    }, TICK_MS)
    return () => window.clearInterval(timer)
  }, [])

  const doneCount = Math.min(tick, SYNC_STEPS.length)
  const isSynced = doneCount === SYNC_STEPS.length

  return (
    <div className="v2-obj p-4 text-start sm:p-5">
      <div className="flex items-center gap-3">
        <div
          aria-hidden="true"
          className="flex size-10 shrink-0 flex-col overflow-hidden rounded-[8px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)]"
        >
          <span className="flex h-[14px] items-center justify-center bg-[var(--v2-accent)] text-[8px] font-bold tracking-[0.06em] text-white">
            FRI
          </span>
          <span className="flex flex-1 items-center justify-center text-[15px] font-bold leading-none text-[var(--v2-ink)] tabular-nums">
            7
          </span>
        </div>

        <p className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium text-[var(--v2-ink)]">
            Dinner with Mina
          </span>
          <span className="block truncate text-[13px] text-[var(--v2-ink-soft)]">
            Fri 8:00 PM · Google &amp; CalDAV
          </span>
        </p>

        <span
          data-tone={isSynced ? 'green' : 'ink'}
          className={`v2-pill ${isSynced ? 'v2-pill-solid' : ''}`}
        >
          {isSynced ? 'Synced' : 'Syncing'}
        </span>
      </div>

      <ol className="mt-5 flex flex-col">
        {SYNC_STEPS.map((step, index) => {
          const isStepDone = index < doneCount
          const isStepActive = index === doneCount
          const isLineFilled = index < doneCount - 1

          return (
            <li key={step} className="relative flex items-center gap-3 pb-3.5 last:pb-0">
              {index < SYNC_STEPS.length - 1 && (
                <span
                  aria-hidden="true"
                  className="absolute top-[22px] bottom-[1px] start-[10px] w-px bg-[var(--v2-rule-strong)]"
                >
                  <span
                    style={{ transform: `scaleY(${isLineFilled ? 1 : 0})` }}
                    className="block size-full origin-top bg-[var(--v2-green)] transition-transform duration-500 ease-[var(--v2-ease-spring)]"
                  />
                </span>
              )}

              <span
                className={`flex size-[21px] shrink-0 items-center justify-center rounded-full transition-colors duration-300 ${
                  isStepDone
                    ? 'bg-[var(--v2-green)] text-white'
                    : !isStepActive
                      ? 'shadow-[inset_0_0_0_1.5px_var(--v2-rule-strong)]'
                      : ''
                }`}
              >
                {isStepDone ? (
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
                    <path d="M20 6 9 17l-5-5" />
                  </svg>
                ) : isStepActive ? (
                  <svg
                    width="17"
                    height="17"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    aria-hidden="true"
                    className="animate-spin text-[var(--v2-ink-soft)]"
                  >
                    <path d="M21 12a9 9 0 1 1-6.219-8.56" />
                  </svg>
                ) : null}
              </span>

              <span
                className={`text-[15px] transition-colors duration-300 ${
                  index <= doneCount ? 'text-[var(--v2-ink)]' : 'text-[var(--v2-ink-faint)]'
                }`}
              >
                {step}
              </span>
            </li>
          )
        })}
      </ol>

      <p
        className={`mt-4 flex min-h-11 items-center rounded-[10px] px-3 py-2 text-[13px] leading-tight transition-colors duration-300 ${
          isSynced
            ? 'bg-[color-mix(in_oklab,var(--v2-green)_12%,transparent)]'
            : 'bg-[color-mix(in_oklab,var(--v2-ink)_5%,transparent)] text-[var(--v2-ink-soft)]'
        }`}
      >
        {isSynced ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--v2-word-green)]">
            <span>Synced across all your devices · 0 conflicts</span>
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
              className="shrink-0"
            >
              <path d="M7 17 17 7M7 7h10v10" />
            </svg>
          </span>
        ) : (
          'Syncing changes across your calendars...'
        )}
      </p>
    </div>
  )
}
