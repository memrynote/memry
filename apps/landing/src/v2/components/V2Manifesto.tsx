export function V2Manifesto() {
  return (
    <section aria-label="Product principles" className="relative scroll-mt-12">
      <div className="px-5 sm:px-6 py-20 sm:py-24 lg:py-28">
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
          </div>
        </div>
      </div>
    </section>
  )
}
