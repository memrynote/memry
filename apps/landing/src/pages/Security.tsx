import { useState } from 'react'
import { Link } from 'react-router'
import { EyeOff, FileText, KeyRound, Shield } from 'lucide-react'
import { PageHead } from '@/components/shared/PageHead'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { V2EyebrowBadge, V2PageHero } from '@/v2/components/V2InnerPrimitives'
import { V2FinalCta } from '@/v2/components/V2ClosingSections'
import { RailChapter } from '@/v2/components/V2Primitives'
import { SECURITY_FAQ_ITEMS, SECURITY_PRINCIPLES } from '@/v2/pages/security/security-data'
import { SecurityDiskChapter } from '@/v2/pages/security/SecurityDiskChapter'
import { SecurityCryptoChapter } from '@/v2/pages/security/SecurityCryptoChapter'
import {
  SecurityDevicesChapter,
  SecurityOpenSourceChapter,
  SecurityWhatElseLeavesChapter
} from '@/v2/pages/security/SecurityDevicesAndMore'

const PRINCIPLE_ICONS = {
  'zero-knowledge': EyeOff,
  'plain-files': FileText,
  'keys-on-device': KeyRound
} as const

export function SecurityPage() {
  const [openFaqId, setOpenFaqId] = useState<string | null>(SECURITY_FAQ_ITEMS[0]?.id ?? null)

  return (
    <>
      <PageHead page="security" />
      <V2PageShell>
        <V2PageHero
          badge={
            <V2EyebrowBadge
              tone="warm"
              icon={
                <Shield
                  className="size-3.5 text-[var(--v2-badge-warm-accent)]"
                  aria-hidden="true"
                />
              }
            >
              Security and privacy
            </V2EyebrowBadge>
          }
          line1="Your data is yours."
          line2="Even when it syncs."
          subtitle="memrynote keeps your notes on your device as plain files, encrypts them before they sync, and publishes its code, so you can check every claim on this page."
        >
          <div className="mx-auto grid w-full max-w-[1030px] grid-cols-1 gap-6 pt-4 text-start sm:grid-cols-3 sm:gap-10">
            {SECURITY_PRINCIPLES.map((item) => {
              const Icon = PRINCIPLE_ICONS[item.id]
              return (
                <div
                  key={item.id}
                  className="flex flex-row items-start gap-3.5 sm:flex-col sm:gap-2.5"
                >
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--v2-tile)] text-[var(--v2-badge-warm-accent)]">
                    <Icon className="size-4.5" strokeWidth={1.8} aria-hidden="true" />
                  </div>
                  <div className="flex flex-col gap-1">
                    <h2 className="text-[17px] font-medium leading-6 text-[var(--v2-ink)] sm:text-[18px]">
                      {item.title}
                    </h2>
                    <p className="text-[14.5px] leading-[1.58] text-[var(--v2-ink-soft)] sm:text-[15px]">
                      {item.text}
                    </p>
                  </div>
                </div>
              )
            })}
          </div>
        </V2PageHero>

        <SecurityDiskChapter />
        <SecurityCryptoChapter />
        <SecurityDevicesChapter />
        <SecurityWhatElseLeavesChapter />
        <SecurityOpenSourceChapter />

        {/* Ch · FAQ */}
        <RailChapter id="faq" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28">
          <h2 className="v2-h2 pb-12 text-center text-[var(--v2-ink)] sm:pb-16">Questions</h2>
          <div className="flex w-full max-w-[680px] flex-col border-t border-[var(--v2-rule)]">
            {SECURITY_FAQ_ITEMS.map((item) => {
              const id = item.id ?? item.question
              const isOpen = openFaqId === id
              const panelId = `security-faq-${id}`

              return (
                <div key={id} className="border-b border-[var(--v2-rule)]">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => setOpenFaqId(isOpen ? null : id)}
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
          <p className="mt-8 text-center text-[14.5px] text-[var(--v2-ink-soft)]">
            Want the side-by-side breakdown of what the server sees? Read{' '}
            <Link
              to="/encrypted-notes-app"
              className="font-medium text-[var(--v2-badge-warm-accent)] hover:underline"
            >
              how memrynote encrypts your notes
            </Link>
            .
          </p>
        </RailChapter>

        <V2FinalCta
          location="security-final"
          secondaryAction="pricing"
          line1="Keep your notes yours."
          line2="Start free. No account."
        />
      </V2PageShell>
    </>
  )
}
