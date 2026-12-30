import { ArrowRight, Check, KeyRound, Lock, X } from 'lucide-react'
import { BentoTile, ChapterHeading, RailChapter } from '@/v2/components/V2Primitives'
import { SECURITY_SIGNATURE_ROWS, SECURITY_SYNC_ITEM_ROWS } from './security-data'

function StepArrow() {
  return (
    <div className="hidden shrink-0 items-center justify-center lg:flex">
      <ArrowRight className="size-4 text-[var(--v2-ink-faint)] rtl:rotate-180" aria-hidden="true" />
    </div>
  )
}

export function SecurityCryptoChapter() {
  return (
    <RailChapter id="encryption" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-36">
      <ChapterHeading
        line1="Locked on your device."
        line2="Before anything syncs."
        className="pb-12 sm:pb-16 lg:pb-18"
      />

      <div className="flex w-full max-w-[1080px] flex-col gap-4.5">
        {/* Full-width 5-step Key flow tile */}
        <BentoTile
          title="From phrase to ciphertext."
          description="Every key starts with a recovery phrase that only you hold, and none of them leaves your devices in the clear."
          titleMaxWidthClass="max-w-[39rem]"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:items-stretch lg:gap-2">
            {/* Step 01 */}
            <div className="flex flex-1 flex-col justify-between gap-4 rounded-[16px] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
              <div className="flex flex-col gap-3">
                <span className="v2-font-mono text-[10px] leading-3 text-[var(--v2-ink-faint)]">
                  01
                </span>
                <div className="v2-font-mono flex flex-wrap gap-1.25 text-[10px]">
                  <span className="rounded-[6px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] px-1.75 py-1 text-[var(--v2-badge-warm-fg)]">
                    1 maple
                  </span>
                  <span className="rounded-[6px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] px-1.75 py-1 text-[var(--v2-badge-warm-fg)]">
                    2 orbit
                  </span>
                  <span className="rounded-[6px] border border-[var(--v2-rule)] bg-[var(--v2-tile)] px-1.75 py-1 text-[var(--v2-ink-soft)]">
                    3 •••••
                  </span>
                  <span className="rounded-[6px] border border-[var(--v2-rule)] bg-[var(--v2-tile)] px-1.75 py-1 text-[var(--v2-ink-soft)]">
                    4 •••••
                  </span>
                  <span className="rounded-[6px] border border-[var(--v2-rule)] bg-[var(--v2-tile)] px-1.75 py-1 text-[var(--v2-ink-soft)]">
                    … 24
                  </span>
                </div>
              </div>
              <div className="v2-font-ui flex flex-col gap-1">
                <span className="text-[13px] font-semibold leading-4.25 text-[var(--v2-ink)]">
                  Recovery phrase
                </span>
                <span className="text-[11px] leading-3.75 text-[var(--v2-ink-soft)]">
                  24 words, made on your device. We never receive them.
                </span>
              </div>
            </div>

            <StepArrow />

            {/* Step 02 */}
            <div className="flex flex-1 flex-col justify-between gap-4 rounded-[16px] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
              <div className="flex flex-col gap-3">
                <span className="v2-font-mono text-[10px] leading-3 text-[var(--v2-ink-faint)]">
                  02
                </span>
                <div className="flex flex-col items-start gap-1.5">
                  <span className="v2-font-mono rounded-[7px] bg-[var(--v2-badge-sky-bg)] px-2.25 py-1 text-[11px] font-medium text-[var(--v2-badge-sky-fg)]">
                    Argon2id
                  </span>
                  <span className="v2-font-mono text-[10px] text-[var(--v2-ink-soft)]">
                    64 MiB · 3 passes
                  </span>
                </div>
              </div>
              <div className="v2-font-ui flex flex-col gap-1">
                <span className="text-[13px] font-semibold leading-4.25 text-[var(--v2-ink)]">
                  Master key
                </span>
                <span className="text-[11px] leading-3.75 text-[var(--v2-ink-soft)]">
                  Stretched from the phrase. Kept in your keychain.
                </span>
              </div>
            </div>

            <StepArrow />

            {/* Step 03 */}
            <div className="flex flex-1 flex-col justify-between gap-4 rounded-[16px] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
              <div className="flex flex-col gap-3">
                <span className="v2-font-mono text-[10px] leading-3 text-[var(--v2-ink-faint)]">
                  03
                </span>
                <div className="flex flex-col items-start gap-1.5">
                  <KeyRound
                    className="size-5 text-[var(--v2-badge-warm-accent)]"
                    aria-hidden="true"
                  />
                  <span className="v2-font-mono text-[10px] text-[var(--v2-ink-soft)]">
                    BLAKE2b key derivation
                  </span>
                </div>
              </div>
              <div className="v2-font-ui flex flex-col gap-1">
                <span className="text-[13px] font-semibold leading-4.25 text-[var(--v2-ink)]">
                  Vault key
                </span>
                <span className="text-[11px] leading-3.75 text-[var(--v2-ink-soft)]">
                  Derived from the master key. Held in memory only.
                </span>
              </div>
            </div>

            <StepArrow />

            {/* Step 04 */}
            <div className="flex flex-1 flex-col justify-between gap-4 rounded-[16px] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)]">
              <div className="flex flex-col gap-3">
                <span className="v2-font-mono text-[10px] leading-3 text-[var(--v2-ink-faint)]">
                  04
                </span>
                <div className="flex items-center gap-1.5">
                  <KeyRound className="size-5 text-[var(--v2-word-blue)]" aria-hidden="true" />
                  <KeyRound className="size-5 text-[var(--v2-word-green)]" aria-hidden="true" />
                  <KeyRound className="size-5 text-[var(--v2-word-violet)]" aria-hidden="true" />
                </div>
              </div>
              <div className="v2-font-ui flex flex-col gap-1">
                <span className="text-[13px] font-semibold leading-4.25 text-[var(--v2-ink)]">
                  Item keys
                </span>
                <span className="text-[11px] leading-3.75 text-[var(--v2-ink-soft)]">
                  A fresh random key for every item, wrapped by the vault key.
                </span>
              </div>
            </div>

            <StepArrow />

            {/* Step 05 */}
            <div className="flex flex-1 flex-col justify-between gap-4 rounded-[16px] bg-[var(--v2-sheet)] p-4 shadow-[var(--v2-obj-shadow)] sm:col-span-2 lg:col-span-1">
              <div className="flex flex-col gap-3">
                <span className="v2-font-mono text-[10px] leading-3 text-[var(--v2-ink-faint)]">
                  05
                </span>
                <div className="flex flex-col items-start gap-1.5">
                  <span className="v2-font-mono rounded-[7px] bg-[var(--v2-badge-sky-bg)] px-2.25 py-1 text-[11px] font-medium text-[var(--v2-badge-sky-fg)]">
                    XChaCha20-Poly1305
                  </span>
                  <span className="v2-font-mono rounded-[7px] bg-[var(--v2-badge-sage-bg)] px-2.25 py-1 text-[11px] font-medium text-[var(--v2-badge-sage-fg)]">
                    Ed25519
                  </span>
                </div>
              </div>
              <div className="v2-font-ui flex flex-col gap-1">
                <span className="text-[13px] font-semibold leading-4.25 text-[var(--v2-ink)]">
                  Encrypted and signed
                </span>
                <span className="text-[11px] leading-3.75 text-[var(--v2-ink-soft)]">
                  Then it uploads. The server gets ciphertext.
                </span>
              </div>
            </div>
          </div>
        </BentoTile>

        {/* Row 2: What the server sees + Signed by each device */}
        <div className="grid grid-cols-1 gap-4.5 lg:grid-cols-2">
          <BentoTile
            title="What the server sees."
            description="Item metadata lives in D1 and encrypted payloads in R2. Tag names and folder paths act as IDs, while the note itself is ciphertext."
          >
            <div className="flex flex-col rounded-[16px] bg-[var(--v2-sheet)] px-4.5 py-3.5 shadow-[var(--v2-obj-shadow)]">
              <div className="flex items-center justify-between pb-2">
                <div className="flex items-center gap-1.5">
                  <Lock className="size-3 text-[var(--v2-badge-sky-fg)]" aria-hidden="true" />
                  <span className="v2-font-ui text-[11px] font-semibold text-[var(--v2-badge-sky-fg)]">
                    What the server sees
                  </span>
                </div>
                <span className="v2-font-ui text-[11px] text-[var(--v2-ink-faint)]">
                  sync_items · 1 row
                </span>
              </div>
              {SECURITY_SYNC_ITEM_ROWS.map((row, idx) => (
                <div
                  key={row.field}
                  className={`v2-font-mono flex gap-3 py-1.75 text-[11px] leading-4 ${
                    idx < SECURITY_SYNC_ITEM_ROWS.length - 1
                      ? 'border-b border-[var(--v2-rule)]'
                      : ''
                  }`}
                >
                  <span className="w-18 shrink-0 text-[var(--v2-ink-faint)] sm:w-22">
                    {row.field}
                  </span>
                  <span
                    className={`min-w-0 flex-1 break-all ${
                      row.muted ? 'text-[var(--v2-ink-soft)]' : 'text-[var(--v2-ink)]'
                    }`}
                  >
                    {row.value}
                  </span>
                </div>
              ))}
            </div>
          </BentoTile>

          <BentoTile
            title="Signed by each device."
            description="Every device signs what it uploads with its own Ed25519 key. Change one byte and the signature fails."
          >
            <div className="v2-font-ui flex flex-col gap-2.5">
              {SECURITY_SIGNATURE_ROWS.map((row) => (
                <div
                  key={row.title}
                  className="flex items-center gap-3 rounded-[16px] bg-[var(--v2-sheet)] px-4 py-3.5 shadow-[var(--v2-obj-shadow)]"
                >
                  <span
                    aria-hidden="true"
                    className={`flex size-7.5 shrink-0 items-center justify-center rounded-[9px] ${
                      row.valid
                        ? 'bg-[var(--v2-badge-sage-bg)] text-[var(--v2-badge-sage-fg)]'
                        : 'bg-[var(--v2-badge-rose-bg)] text-[var(--v2-badge-rose-fg)]'
                    }`}
                  >
                    {row.valid ? <Check className="size-4" /> : <X className="size-4" />}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-[13px] font-semibold leading-4.25 text-[var(--v2-ink)]">
                      {row.title}
                    </span>
                    <span className="text-[11px] leading-3.75 text-[var(--v2-ink-soft)]">
                      {row.detail}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </BentoTile>
        </div>
      </div>
    </RailChapter>
  )
}
