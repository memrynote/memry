import { useState } from 'react'
import { Link } from 'react-router'
import { Lock } from 'lucide-react'
import { PageHead } from '@/components/shared/PageHead'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { V2EyebrowBadge, V2PageHero } from '@/v2/components/V2InnerPrimitives'
import { V2DownloadSplitButton } from '@/v2/components/V2DownloadSplitButton'
import { V2FinalCta } from '@/v2/components/V2ClosingSections'
import { RailChapter } from '@/v2/components/V2Primitives'
import { ENCRYPTED_NOTES_FAQ } from '@/v2/pages/encrypted/encrypted-data'
import { SameNoteVisual } from '@/v2/pages/encrypted/SameNoteVisual'
import {
  EncryptedFallsShortChapter,
  EncryptedKeysChapter,
  EncryptedServerHoldsChapter
} from '@/v2/pages/encrypted/EncryptedChapters'

export function EncryptedNotesAppPage() {
  const [openIndex, setOpenIndex] = useState<number | null>(0)

  return (
    <>
      <PageHead page="encryptedNotesApp" faqs={ENCRYPTED_NOTES_FAQ} />
      <V2PageShell>
        <V2PageHero
          badge={
            <V2EyebrowBadge
              tone="warm"
              icon={
                <Lock className="size-3.5 text-[var(--v2-badge-warm-accent)]" aria-hidden="true" />
              }
            >
              Encrypted notes app
            </V2EyebrowBadge>
          }
          line1="Private notes"
          line2="the server can’t read."
          subtitle="memrynote is a notes app with end-to-end encryption. Your notes are Markdown files on your computer, and sync uploads only ciphertext that we have no key to open."
          actions={
            <>
              <V2DownloadSplitButton location="encrypted-notes-hero" />
              <Link to="/pricing" className="v2-btn v2-btn-ghost">
                Add sync · from $4/mo
              </Link>
            </>
          }
          microcopy="Free on your device. No account needed."
        >
          <SameNoteVisual />
        </V2PageHero>

        <EncryptedServerHoldsChapter />
        <EncryptedKeysChapter />
        <EncryptedFallsShortChapter />

        {/* Ch · FAQ */}
        <RailChapter id="faq" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28">
          <h2 className="v2-h2 pb-12 text-center text-[var(--v2-ink)] sm:pb-16">
            Encryption <span className="v2-two">questions</span>
          </h2>

          <div className="flex w-full max-w-[680px] flex-col border-t border-[var(--v2-rule)]">
            {ENCRYPTED_NOTES_FAQ.map((item, idx) => {
              const isOpen = openIndex === idx
              const panelId = `encrypted-faq-${idx}`
              return (
                <div key={item.question} className="border-b border-[var(--v2-rule)]">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => setOpenIndex(isOpen ? null : idx)}
                    className="flex w-full cursor-pointer items-center justify-between gap-4 py-5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
                  >
                    <span className="text-[17px] font-medium leading-6 text-[var(--v2-ink)] sm:text-[18px]">
                      {item.question}
                    </span>
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                      className={`shrink-0 transition-colors ${
                        isOpen ? 'text-[var(--v2-ink)]' : 'text-[var(--v2-ink-faint)]'
                      }`}
                    >
                      {isOpen ? (
                        <path
                          d="M5 12h14"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                        />
                      ) : (
                        <path
                          d="M12 5v14M5 12h14"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                        />
                      )}
                    </svg>
                  </button>
                  {isOpen && (
                    <div
                      id={panelId}
                      className="-mt-1 max-w-[620px] pb-5 text-[15.5px] leading-[1.65] text-[var(--v2-ink-soft)]"
                    >
                      {item.answer}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </RailChapter>

        <V2FinalCta
          location="encrypted-notes-final"
          line1="Your notes,"
          line2="readable only by you."
          customSecondary={{ label: 'See pricing', to: '/pricing' }}
        />
      </V2PageShell>
    </>
  )
}
