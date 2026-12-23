import { MemryMark } from './V2Primitives'

export function V2Manifesto() {
  return (
    <section aria-label="Product principles" className="relative scroll-mt-12">
      <div className="px-5 pt-28 pb-28 sm:px-6 sm:pt-40 sm:pb-40 lg:pt-48 lg:pb-48">
        <div className="v2-reveal mx-auto w-full max-w-[1080px]">
          <div className="v2-statement mx-auto max-w-[58rem] space-y-[0.9em] text-center text-[var(--v2-ink)]">
            <p className="v2-dim">
              Stop{' '}
              <span className="v2-word" data-tone="red">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="size-[0.72em] shrink-0"
                >
                  <circle cx="12" cy="12" r="10" />
                  <path d="m4.929 4.929 14.142 14.142" />
                </svg>
                <span>renting</span>
              </span>{' '}
              your memory from a server you don’t control.
            </p>

            <p className="v2-dim">
              Notes, tasks, journal and calendar in{' '}
              <span className="v2-word" data-tone="orange">
                <MemryMark width={24} height={20} className="size-[0.72em]" />
                <span>one calm place</span>
              </span>{' '}
              instead of four tabs.
            </p>

            <p className="v2-dim">
              <span className="v2-word" data-tone="green">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="size-[0.72em] shrink-0"
                >
                  <circle cx="12" cy="12" r="10" />
                  <path d="m9 12 2 2 4-4" />
                </svg>
                <span>Free</span>
              </span>{' '}
              on your device,{' '}
              <span className="v2-word" data-tone="blue">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="size-[0.72em] shrink-0"
                >
                  <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
                <span>encrypted</span>
              </span>{' '}
              when it syncs.
            </p>

            <p className="v2-dim">
              Use the{' '}
              <span className="v2-word" data-tone="violet">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="size-[0.72em] shrink-0"
                >
                  <path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z" />
                </svg>
                <span>quiet</span>
              </span>{' '}
              app, or let your own agent in via{' '}
              <span className="v2-word" data-tone="green">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="size-[0.72em] shrink-0"
                >
                  <path d="M12 22v-5" />
                  <path d="M15 8V2" />
                  <path d="M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z" />
                  <path d="M9 8V2" />
                </svg>
                <span>MCP</span>
              </span>{' '}
              read-only.
            </p>
          </div>
        </div>
      </div>
    </section>
  )
}
