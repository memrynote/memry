import { Link } from 'react-router'
import { Eye, Laptop, Lock, Smartphone } from 'lucide-react'
import { trackLandingEvent } from '@/lib/analytics'
import { V2ArrowRightIcon } from '@/v2/components/V2InnerPrimitives'
import { BentoTile, ChapterHeading, RailChapter } from '@/v2/components/V2Primitives'
import { NoAccountVaultCard } from '@/v2/pages/security/SecurityDiskChapter'
import {
  ENCRYPTED_FALLS_SHORT,
  ENCRYPTED_SERVER_CANNOT_READ,
  ENCRYPTED_SERVER_SEES
} from './encrypted-data'

const RECOVERY_SLOTS = [
  { num: 1, word: 'maple' },
  { num: 2, word: 'orbit' },
  { num: 3, word: 'lantern' },
  { num: 4, width: 'w-10' },
  { num: 5, width: 'w-8.5' },
  { num: 6, width: 'w-11' },
  { num: 7, width: 'w-10' },
  { num: 8, width: 'w-8' },
  { num: 9, width: 'w-11' },
  { num: 10, width: 'w-9.5' },
  { num: 11, width: 'w-8' },
  { num: 12, width: 'w-10.5' }
] as const

export function EncryptedServerHoldsChapter() {
  return (
    <RailChapter
      id="what-the-server-holds"
      bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-36"
    >
      <div className="flex flex-col items-center pb-12 text-center sm:pb-16 lg:pb-18">
        <ChapterHeading line1="What we can see," line2="and what we can’t." className="!pb-0" />
        <p className="mt-5 max-w-[38rem] text-[16px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[18px]">
          A sync service always knows something about your data. This is the full list for
          memrynote, taken from the published sync protocol.
        </p>
      </div>

      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-4.5 lg:grid-cols-2">
        <BentoTile
          title="The server can see."
          description="What it needs to route and store your changes, and to bill your plan."
        >
          <div className="v2-font-ui flex flex-col overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
            {ENCRYPTED_SERVER_SEES.map((row, idx) => (
              <div
                key={row.title}
                className={`flex items-start gap-3 px-4.5 py-3 ${
                  idx < ENCRYPTED_SERVER_SEES.length - 1 ? 'border-b border-[var(--v2-rule)]' : ''
                }`}
              >
                <Eye
                  className="mt-0.5 size-4 shrink-0 text-[var(--v2-badge-sky-fg)]"
                  aria-hidden="true"
                />
                <div className="flex flex-col gap-0.5">
                  <span className="text-[13px] font-medium leading-4.5 text-[var(--v2-ink)]">
                    {row.title}
                  </span>
                  {row.detail && (
                    <span className="text-[11.5px] leading-4 text-[var(--v2-ink-soft)]">
                      {row.detail}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </BentoTile>

        <BentoTile
          title="The server cannot read."
          description="Everything you write. It is encrypted on your device before upload."
        >
          <div className="v2-font-ui flex flex-col overflow-hidden rounded-[16px] bg-[var(--v2-sheet)] shadow-[var(--v2-obj-shadow)]">
            {ENCRYPTED_SERVER_CANNOT_READ.map((item, idx) => (
              <div
                key={item}
                className={`flex items-start gap-3 px-4.5 py-3 ${
                  idx < ENCRYPTED_SERVER_CANNOT_READ.length - 1
                    ? 'border-b border-[var(--v2-rule)]'
                    : ''
                }`}
              >
                <Lock
                  className="mt-0.5 size-3.75 shrink-0 text-[var(--v2-badge-warm-accent)]"
                  aria-hidden="true"
                />
                <span className="text-[13px] font-medium leading-4.5 text-[var(--v2-ink)]">
                  {item}
                </span>
              </div>
            ))}
          </div>
        </BentoTile>
      </div>
    </RailChapter>
  )
}

export function EncryptedKeysChapter() {
  return (
    <RailChapter id="keys" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-36">
      <div className="flex flex-col items-center pb-12 text-center sm:pb-16 lg:pb-18">
        <ChapterHeading line1="Your keys stay" line2="on your devices." className="!pb-0" />
        <p className="mt-5 max-w-[42rem] text-[16px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[18px]">
          Sign-in uses an email code or Google. That unlocks your account, not your notes.
        </p>
      </div>

      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-4.5 lg:grid-cols-3">
        {/* Tile 1: Recovery phrase */}
        <BentoTile
          title="A phrase only you hold."
          description="24 words made on your device. Your keys come from it through Argon2id. We never receive it."
        >
          <div className="flex flex-col gap-2.5 rounded-[16px] bg-[var(--v2-sheet)] p-3.5 shadow-[var(--v2-obj-shadow)]">
            <div className="v2-font-ui flex items-center justify-between">
              <span className="text-[12px] font-semibold text-[var(--v2-ink)]">
                Your recovery phrase
              </span>
              <span className="text-[11px] text-[var(--v2-ink-faint)]">1–12 of 24</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {RECOVERY_SLOTS.map((slot) => (
                <div
                  key={slot.num}
                  className="flex h-6.5 items-center gap-1.5 rounded-[7px] bg-[var(--v2-tile)] px-1.75"
                >
                  <span className="v2-font-mono w-3 shrink-0 text-[9px] text-[var(--v2-ink-faint)]">
                    {slot.num}
                  </span>
                  {'word' in slot ? (
                    <span className="v2-font-mono truncate text-[10px] text-[var(--v2-ink)]">
                      {slot.word}
                    </span>
                  ) : (
                    <span
                      aria-hidden="true"
                      className={`h-1.5 rounded-[3px] bg-[var(--v2-rule-strong)] ${slot.width}`}
                    />
                  )}
                </div>
              ))}
            </div>
            <div className="v2-font-ui flex h-8 items-center justify-center rounded-[8px] bg-[var(--v2-ink)] text-[12px] font-medium text-[var(--v2-ground)]">
              I wrote it down
            </div>
          </div>
        </BentoTile>

        {/* Tile 2: Encrypted before it leaves */}
        <BentoTile
          title="Encrypted before it leaves."
          description="The sync server stores ciphertext. It never sees a word you wrote."
        >
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="v2-font-ui inline-flex h-8.5 items-center gap-1.75 rounded-[9px] bg-[var(--v2-sheet)] px-2.75 text-[12px] font-semibold text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow)]">
                <Laptop
                  className="size-3.5 text-[var(--v2-badge-warm-accent)]"
                  aria-hidden="true"
                />
                Your Mac
              </span>
              <span
                aria-hidden="true"
                className="h-px flex-1 border-t-[1.5px] border-dotted border-[var(--v2-rule-strong)]"
              />
              <span className="v2-font-ui inline-flex h-8.5 items-center gap-1.75 rounded-[9px] bg-[var(--v2-sheet)] px-2.75 text-[12px] font-semibold text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow)]">
                <Smartphone
                  className="size-3.5 text-[var(--v2-badge-warm-accent)]"
                  aria-hidden="true"
                />
                Work PC
              </span>
            </div>

            <div className="flex flex-col gap-1.5 rounded-[12px] bg-[var(--v2-sheet)] p-3 shadow-[var(--v2-obj-shadow)]">
              <div className="flex items-center gap-1.5">
                <Lock className="size-3 text-[var(--v2-badge-sky-fg)]" aria-hidden="true" />
                <span className="v2-font-ui text-[11px] font-semibold text-[var(--v2-badge-sky-fg)]">
                  What the server sees
                </span>
              </div>
              <span className="v2-font-mono break-all text-[11px] leading-4 text-[var(--v2-ink-soft)]">
                x9fK2·a71Qe0·Zt4mR8·vB3n·L0wq7Y·e2Hs9c·Gk1pD·8uTz·Wm5r0·N7qa
              </span>
            </div>

            <span className="v2-font-ui text-center text-[11px] text-[var(--v2-ink-faint)]">
              XChaCha20-Poly1305 · keys stay on your devices
            </span>
          </div>
        </BentoTile>

        {/* Tile 3: No account to start */}
        <BentoTile
          title="No account to start."
          description="The free app runs on your device. No email, no sign up."
        >
          <NoAccountVaultCard />
        </BentoTile>
      </div>

      <div className="pt-10">
        <Link
          to="/security"
          onClick={() => trackLandingEvent('landing_nav_click', 'security:encrypted-notes')}
          className="inline-flex items-center gap-1.5 rounded-sm text-[16px] font-medium text-[var(--v2-badge-warm-accent)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
        >
          <span>Read the security architecture</span>
          <V2ArrowRightIcon className="size-4" />
        </Link>
      </div>
    </RailChapter>
  )
}

export function EncryptedFallsShortChapter() {
  return (
    <RailChapter id="falls-short" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-36">
      <div className="flex flex-col items-center pb-12 text-center sm:pb-16 lg:pb-18">
        <ChapterHeading line1="Where memrynote" line2="falls short." className="!pb-0" />
        <p className="mt-5 max-w-[38rem] text-[16px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[18px]">
          We make memrynote, so here is what it does not do yet.
        </p>
      </div>

      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-7 rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-8 md:grid-cols-2 md:gap-x-12 md:gap-y-9 lg:p-11">
        {ENCRYPTED_FALLS_SHORT.map((item) => (
          <div key={item.num} className="flex items-start gap-4">
            <span className="v2-font-mono flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-[var(--v2-sheet)] text-[11px] font-medium text-[var(--v2-badge-warm-accent)] shadow-[var(--v2-obj-shadow)]">
              {item.num}
            </span>
            <div className="flex flex-col gap-1">
              <h3 className="text-[16.5px] font-medium leading-[1.35] text-[var(--v2-ink)] sm:text-[17px]">
                {item.title}
              </h3>
              <p className="text-[14.5px] leading-[1.58] text-[var(--v2-ink-soft)] sm:text-[15px]">
                {item.text}
              </p>
            </div>
          </div>
        ))}
      </div>

      <p className="mt-9 max-w-[44rem] text-center text-[15.5px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[16px]">
        Comparing apps? Our roundup of{' '}
        <Link
          to="/blog/best-end-to-end-encrypted-notes-apps"
          className="font-medium text-[var(--v2-badge-warm-accent)] hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
        >
          end-to-end encrypted notes apps
        </Link>{' '}
        checks Joplin, Anytype, Notesnook, Standard Notes, Obsidian and Proton Docs the same way,
        including where each falls short.
      </p>
    </RailChapter>
  )
}
