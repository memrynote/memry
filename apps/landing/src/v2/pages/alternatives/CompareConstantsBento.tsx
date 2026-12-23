import { RailChapter } from '@/v2/components/V2Primitives'

export function CompareConstantsBento() {
  return (
    <RailChapter
      id="compare-constants"
      bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-36"
    >
      <div className="flex w-full max-w-[1080px] flex-col items-center">
        <h2 className="v2-h2 mx-auto flex max-w-[44rem] flex-col items-center text-center">
          <span className="text-[var(--v2-ink)]">Whatever you use now,</span>
          <span className="v2-two block">these three stay true.</span>
        </h2>
        <p className="mt-5 max-w-[35rem] text-center text-[16px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[18px]">
          The same in every comparison, on macOS, Windows and Linux.
        </p>

        <div className="mt-12 grid w-full grid-cols-1 gap-3.5 md:grid-cols-3 lg:mt-16">
          {/* Card 1: Files in a folder */}
          <div className="flex min-w-0 flex-col justify-between gap-7 rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-7">
            <h3 className="text-[20px] font-medium leading-[1.3] tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[21px]">
              Files in a folder.{' '}
              <span className="text-[var(--v2-ink-soft)]">
                Plain Markdown you can open in any editor, back up, or take with you.
              </span>
            </h3>

            <div className="flex flex-col overflow-hidden rounded-[14px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
              <div className="flex h-8 items-center gap-1.5 border-b border-[var(--v2-rule)] px-3">
                <span className="size-2 rounded-full bg-[var(--v2-rule-strong)]" />
                <span className="size-2 rounded-full bg-[var(--v2-rule-strong)]" />
                <span className="size-2 rounded-full bg-[var(--v2-rule-strong)]" />
                <div className="v2-font-ui flex flex-1 items-center justify-center gap-1.5 text-[11px] font-medium text-[var(--v2-ink-soft)]">
                  <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"
                      fill="#5AA0E8"
                    />
                  </svg>
                  <span>My Vault</span>
                </div>
              </div>
              <div className="v2-font-ui flex flex-col p-1.5 text-[12.5px]">
                <div className="flex h-8 items-center gap-2 rounded-[7px] px-2.5 font-medium text-[var(--v2-ink)]">
                  <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"
                      fill="#5AA0E8"
                    />
                  </svg>
                  <span className="flex-1">travel</span>
                  <span className="text-[11px] font-normal text-[var(--v2-ink-faint)]">
                    3 items
                  </span>
                </div>
                <div className="flex h-8 items-center gap-2 rounded-[7px] bg-[color-mix(in_oklab,var(--v2-word-blue)_14%,transparent)] pe-2.5 ps-7 font-semibold text-[var(--v2-ink)]">
                  <span className="text-[11px] text-[var(--v2-ink-faint)]">.md</span>
                  <span className="flex-1 truncate">Lisbon Notes.md</span>
                  <span className="text-[11px] font-normal text-[var(--v2-ink-faint)]">4 KB</span>
                </div>
                <div className="flex h-8 items-center gap-2 rounded-[7px] pe-2.5 ps-7 font-medium text-[var(--v2-ink)]">
                  <span className="text-[11px] text-[var(--v2-ink-faint)]">.md</span>
                  <span className="flex-1 truncate">Lisbon weekend.md</span>
                  <span className="text-[11px] font-normal text-[var(--v2-ink-faint)]">2 KB</span>
                </div>
                <div className="flex h-8 items-center gap-2 rounded-[7px] px-2.5 font-medium text-[var(--v2-ink)]">
                  <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"
                      fill="#5AA0E8"
                    />
                  </svg>
                  <span className="flex-1">journal</span>
                  <span className="text-[11px] font-normal text-[var(--v2-ink-faint)]">
                    412 items
                  </span>
                </div>
                <div className="flex h-8 items-center gap-2 rounded-[7px] px-2.5 font-medium text-[var(--v2-ink-soft)]">
                  <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"
                      fill="var(--v2-ink-faint)"
                    />
                  </svg>
                  <span className="flex-1">.memry</span>
                  <span className="text-[11px] font-normal text-[var(--v2-ink-faint)]">
                    databases
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Card 2: Encrypted before it leaves */}
          <div className="flex min-w-0 flex-col justify-between gap-7 rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-7">
            <h3 className="text-[20px] font-medium leading-[1.3] tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[21px]">
              Encrypted before it leaves.{' '}
              <span className="text-[var(--v2-ink-soft)]">
                The sync server stores ciphertext. It never sees a word you wrote.
              </span>
            </h3>

            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <div className="v2-font-ui inline-flex h-8.5 items-center gap-1.5 rounded-[9px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2.5 text-[12px] font-semibold text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow)]">
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    aria-hidden="true"
                    className="text-[var(--v2-badge-warm-accent)]"
                  >
                    <rect x="4" y="5" width="16" height="11" rx="1.5" />
                    <path d="M2 19h20" />
                  </svg>
                  <span>Your Mac</span>
                </div>
                <span className="h-px flex-1 border-t border-dashed border-[var(--v2-rule-strong)]" />
                <div className="v2-font-ui inline-flex h-8.5 items-center gap-1.5 rounded-[9px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2.5 text-[12px] font-semibold text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow)]">
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    aria-hidden="true"
                    className="text-[var(--v2-badge-warm-accent)]"
                  >
                    <rect x="7" y="3" width="10" height="18" rx="2" />
                  </svg>
                  <span>Work PC</span>
                </div>
              </div>

              <div className="flex flex-col gap-1.5 rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-3 shadow-[var(--v2-obj-shadow)]">
                <span className="v2-font-ui inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--v2-word-blue)]">
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    aria-hidden="true"
                  >
                    <rect x="4" y="11" width="16" height="10" rx="2" />
                    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                  </svg>
                  What the server sees
                </span>
                <p className="v2-font-mono break-all text-[11px] leading-4 text-[var(--v2-ink-soft)]">
                  x9fK2·a71Qe0·Zt4mR8·vB3n·L0wq7Y·e2Hs9c·Gk1pD·8uTz·Wm5r0·N7qa
                </p>
              </div>

              <p className="v2-font-ui text-center text-[11px] text-[var(--v2-ink-faint)]">
                XChaCha20-Poly1305 · keys stay on your devices
              </p>
            </div>
          </div>

          {/* Card 3: No account to start */}
          <div className="flex min-w-0 flex-col justify-between gap-7 rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-7">
            <h3 className="text-[20px] font-medium leading-[1.3] tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[21px]">
              No account to start.{' '}
              <span className="text-[var(--v2-ink-soft)]">
                The free app runs on your device. No email, no sign up.
              </span>
            </h3>

            <div className="flex flex-col gap-3 rounded-[14px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
              <span className="v2-font-ui text-[12px] text-[var(--v2-ink-faint)]">
                Choose a folder for your vault
              </span>
              <div className="flex h-10 items-center gap-2 rounded-[9px] border-[1.5px] border-[var(--v2-green)] px-3">
                <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"
                    fill="#5AA0E8"
                  />
                </svg>
                <span className="v2-font-ui min-w-0 flex-1 truncate text-[13px] text-[var(--v2-ink)]">
                  ~/Documents/My Vault
                </span>
                <span className="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-[var(--v2-green)] text-white">
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3.5"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="m5 12 5 5 9-10" />
                  </svg>
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {['Sign up', 'Email', 'Password'].map((pill) => (
                  <span
                    key={pill}
                    className="v2-feature-badge line-through opacity-80"
                    data-badge-tone="sage"
                  >
                    {pill}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </RailChapter>
  )
}
