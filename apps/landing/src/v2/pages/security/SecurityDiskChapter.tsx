import { Lock, Plane, RefreshCw } from 'lucide-react'
import { BentoTile, ChapterHeading, RailChapter } from '@/v2/components/V2Primitives'
import { SECURITY_DISK_TOOLS, SECURITY_KEYCHAIN_ROWS } from './security-data'

function FolderGlyph({ muted = false }: { readonly muted?: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"
        fill={muted ? 'var(--v2-ink-faint)' : '#5AA0E8'}
      />
    </svg>
  )
}

function FileGlyph() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="shrink-0 text-[var(--v2-ink-faint)]"
    >
      <path d="M6 3h9l4 4v14H6z" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M14 3v5h5" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  )
}

export function NoAccountVaultCard() {
  return (
    <div className="flex flex-col gap-3 rounded-[14px] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
      <span className="v2-font-ui text-[12px] leading-4 text-[var(--v2-ink-soft)]">
        Choose a folder for your vault
      </span>
      <div className="flex h-10 shrink-0 items-center gap-2 rounded-[9px] border-[1.5px] border-[var(--v2-green)] px-3">
        <FolderGlyph />
        <span className="v2-font-ui min-w-0 flex-1 truncate text-[13px] leading-4 text-[var(--v2-ink)]">
          ~/Documents/My Vault
        </span>
        <span className="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-[var(--v2-green)] text-white">
          <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="m5 12 5 5 9-10"
              fill="none"
              stroke="currentColor"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
          </svg>
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {['Sign up', 'Email', 'Password'].map((label) => (
          <span
            key={label}
            className="v2-font-ui inline-flex h-6.5 items-center rounded-full bg-[var(--v2-badge-sage-bg)] px-2.5 text-[12px] leading-4 text-[var(--v2-badge-sage-fg)] line-through opacity-80"
          >
            {label}
          </span>
        ))}
      </div>
    </div>
  )
}

export function SecurityDiskChapter() {
  return (
    <RailChapter id="on-your-disk" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-36">
      <ChapterHeading
        line1="Your notes are files."
        line2="On your disk."
        className="pb-12 sm:pb-16 lg:pb-18"
      />

      <div className="flex w-full max-w-[1080px] flex-col gap-4.5">
        {/* Row 1: 3 columns */}
        <div className="grid grid-cols-1 gap-4.5 lg:grid-cols-3">
          {/* Files in a folder */}
          <BentoTile
            title="Files in a folder."
            description="Plain Markdown you can open in any editor, back up, or take with you."
          >
            <div className="flex flex-col overflow-hidden rounded-[14px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
              <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-[var(--v2-rule)] px-3">
                <span className="size-2.25 rounded-full bg-[var(--v2-rule-strong)]" />
                <span className="size-2.25 rounded-full bg-[var(--v2-rule-strong)]" />
                <span className="size-2.25 rounded-full bg-[var(--v2-rule-strong)]" />
                <div className="flex flex-1 items-center justify-center gap-1.25">
                  <FolderGlyph />
                  <span className="v2-font-ui text-[11px] font-medium text-[var(--v2-ink-soft)]">
                    My Vault
                  </span>
                </div>
              </div>
              <div className="v2-font-ui flex flex-col p-1.5 text-[12.5px]">
                <div className="flex h-8 items-center gap-2 rounded-[7px] px-2.5">
                  <FolderGlyph />
                  <span className="flex-1 font-medium text-[var(--v2-ink)]">travel</span>
                  <span className="text-[11px] text-[var(--v2-ink-faint)]">3 items</span>
                </div>
                <div className="flex h-8 items-center gap-2 rounded-[7px] bg-[var(--v2-badge-sky-bg)] ps-7 pe-2.5">
                  <FileGlyph />
                  <span className="flex-1 truncate font-semibold text-[var(--v2-ink)]">
                    Lisbon Notes.md
                  </span>
                  <span className="text-[11px] text-[var(--v2-ink-soft)]">4 KB</span>
                </div>
                <div className="flex h-8 items-center gap-2 rounded-[7px] ps-7 pe-2.5">
                  <FileGlyph />
                  <span className="flex-1 truncate font-medium text-[var(--v2-ink)]">
                    Lisbon weekend.md
                  </span>
                  <span className="text-[11px] text-[var(--v2-ink-faint)]">2 KB</span>
                </div>
                <div className="flex h-8 items-center gap-2 rounded-[7px] px-2.5">
                  <FolderGlyph />
                  <span className="flex-1 font-medium text-[var(--v2-ink)]">journal</span>
                  <span className="text-[11px] text-[var(--v2-ink-faint)]">412 items</span>
                </div>
                <div className="flex h-8 items-center gap-2 rounded-[7px] px-2.5">
                  <FolderGlyph muted />
                  <span className="flex-1 font-medium text-[var(--v2-ink)]">.memry</span>
                  <span className="text-[11px] text-[var(--v2-ink-faint)]">databases</span>
                </div>
              </div>
            </div>
          </BentoTile>

          {/* No account to start */}
          <BentoTile
            title="No account to start."
            description="The free app runs on your device. No email, no sign up."
          >
            <NoAccountVaultCard />
          </BentoTile>

          {/* Lock the disk too */}
          <BentoTile
            title="Lock the disk too."
            description="memrynote does not encrypt files on disk. Your system does that well."
          >
            <div className="v2-font-ui flex flex-col rounded-[16px] bg-[var(--v2-sheet)] px-4 py-1.5 shadow-[var(--v2-obj-shadow)]">
              <div className="pt-2.5 pb-1">
                <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--v2-ink-faint)]">
                  System disk encryption
                </span>
              </div>
              {SECURITY_DISK_TOOLS.map((tool, idx) => (
                <div
                  key={tool.name}
                  className={`flex items-center justify-between py-2.75 ${
                    idx < SECURITY_DISK_TOOLS.length - 1 ? 'border-b border-[var(--v2-rule)]' : ''
                  }`}
                >
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
                      {tool.name}
                    </span>
                    <span className="text-[11px] leading-3.5 text-[var(--v2-ink-soft)]">
                      {tool.platform}
                    </span>
                  </div>
                  <div
                    aria-hidden="true"
                    className="relative h-5 w-8.5 shrink-0 rounded-full bg-[var(--v2-green)]"
                  >
                    <span className="absolute top-0.5 end-0.5 size-4 rounded-full bg-white" />
                  </div>
                </div>
              ))}
            </div>
          </BentoTile>
        </div>

        {/* Row 2: 2fr + 1fr */}
        <div className="grid grid-cols-1 gap-4.5 lg:grid-cols-[2fr_1fr]">
          {/* Keys in your keychain */}
          <BentoTile
            title="Keys in your keychain."
            description="Your master key and sign-in tokens live in the system keychain, not in a file. The vault key is never written down."
          >
            <div className="flex flex-col gap-3">
              <div className="flex flex-col overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
                <div className="flex items-center justify-between border-b border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-4.5 py-3">
                  <span className="v2-font-ui text-[12px] font-semibold text-[var(--v2-ink)]">
                    Keychain
                  </span>
                  <span className="v2-font-mono text-[11px] text-[var(--v2-ink-soft)]">
                    com.memry.sync
                  </span>
                </div>
                {SECURITY_KEYCHAIN_ROWS.map((row, idx) => (
                  <div
                    key={row.key}
                    className={`flex flex-col gap-1 px-4.5 py-3 sm:flex-row sm:items-center sm:gap-3 ${
                      idx < SECURITY_KEYCHAIN_ROWS.length - 1
                        ? 'border-b border-[var(--v2-rule)]'
                        : ''
                    }`}
                  >
                    <div className="flex items-center gap-2.5 sm:w-48 sm:shrink-0">
                      <Lock
                        className="size-3.5 shrink-0 text-[var(--v2-badge-sky-fg)]"
                        aria-hidden="true"
                      />
                      <span className="v2-font-mono text-[12px] text-[var(--v2-ink)]">
                        {row.key}
                      </span>
                    </div>
                    <span className="v2-font-ui text-[12px] text-[var(--v2-ink-soft)]">
                      {row.desc}
                    </span>
                  </div>
                ))}
              </div>

              <div className="flex flex-col gap-1 rounded-[12px] border-[1.5px] border-dashed border-[var(--v2-rule-strong)] px-4.5 py-2.75 sm:flex-row sm:items-center sm:gap-3">
                <span className="v2-font-mono text-[12px] text-[var(--v2-ink-soft)] sm:w-52 sm:shrink-0">
                  vault-key
                </span>
                <span className="v2-font-ui text-[12px] text-[var(--v2-ink-soft)]">
                  Never saved. Derived in memory when needed.
                </span>
              </div>
            </div>
          </BentoTile>

          {/* Works offline */}
          <BentoTile
            title="Works offline."
            description="On a plane, in a tunnel, in a cabin. Changes sync when you’re back."
          >
            <div className="v2-font-ui flex flex-col gap-2.5">
              <div className="flex items-center gap-3 rounded-[14px] bg-[var(--v2-sheet)] p-3.5 shadow-[var(--v2-obj-shadow)]">
                <div className="flex size-8.5 shrink-0 items-center justify-center rounded-[10px] bg-[var(--v2-tile)] text-[var(--v2-ink)]">
                  <Plane className="size-4" aria-hidden="true" />
                </div>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
                    Offline
                  </span>
                  <span className="text-[11px] leading-4 text-[var(--v2-ink-soft)]">
                    Everything still opens and saves
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-3 rounded-[14px] bg-[var(--v2-sheet)] p-3.5 shadow-[var(--v2-obj-shadow)]">
                <div className="flex size-8.5 shrink-0 items-center justify-center rounded-[10px] bg-[var(--v2-badge-peach-bg)] text-[var(--v2-badge-peach-fg)]">
                  <RefreshCw className="size-4" aria-hidden="true" />
                </div>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
                    14 changes waiting
                  </span>
                  <span className="text-[11px] leading-4 text-[var(--v2-ink-soft)]">
                    Merged in when you reconnect
                  </span>
                </div>
              </div>
            </div>
          </BentoTile>
        </div>
      </div>
    </RailChapter>
  )
}
