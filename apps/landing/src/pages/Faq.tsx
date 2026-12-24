import { useState } from 'react'
import { PageHead } from '@/components/shared/PageHead'
import { DISCORD_URL, FAQ_ITEMS, PRICING_FAQ_ITEMS, REDDIT_URL } from '@/lib/constants'
import { getFaqPageJsonLd } from '@/lib/seo'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { V2PageHero } from '@/v2/components/V2InnerPrimitives'
import { RailChapter } from '@/v2/components/V2Primitives'
import { V2FinalCta } from '@/v2/components/V2ClosingSections'

interface FaqEntry {
  readonly id: string
  readonly question: string
  readonly answer: string
}

interface FaqGroup {
  readonly id: string
  readonly label: string
  readonly items: readonly FaqEntry[]
}

const FAQ_GROUPS: readonly FaqGroup[] = [
  {
    id: 'basics',
    label: 'Basics',
    items: [
      { id: 'free', question: FAQ_ITEMS[0].question, answer: FAQ_ITEMS[0].answer },
      { id: 'without-sync', question: FAQ_ITEMS[1].question, answer: FAQ_ITEMS[1].answer },
      { id: 'platforms', question: FAQ_ITEMS[8].question, answer: FAQ_ITEMS[8].answer },
      { id: 'open-source', question: FAQ_ITEMS[11].question, answer: FAQ_ITEMS[11].answer }
    ]
  },
  {
    id: 'your-data',
    label: 'Your data',
    items: [
      { id: 'storage', question: FAQ_ITEMS[3].question, answer: FAQ_ITEMS[3].answer },
      { id: 'format', question: FAQ_ITEMS[9].question, answer: FAQ_ITEMS[9].answer },
      { id: 'nas', question: FAQ_ITEMS[4].question, answer: FAQ_ITEMS[4].answer },
      { id: 'import', question: FAQ_ITEMS[10].question, answer: FAQ_ITEMS[10].answer }
    ]
  },
  {
    id: 'privacy-sync',
    label: 'Privacy and sync',
    items: [
      { id: 'secure', question: FAQ_ITEMS[5].question, answer: FAQ_ITEMS[5].answer },
      {
        id: 'server-visibility',
        question: 'What can your server see?',
        answer: PRICING_FAQ_ITEMS[2].answer
      },
      { id: 'sync', question: FAQ_ITEMS[6].question, answer: FAQ_ITEMS[6].answer },
      { id: 'cancel-sync', question: FAQ_ITEMS[7].question, answer: FAQ_ITEMS[7].answer }
    ]
  },
  {
    id: 'ai',
    label: 'AI',
    items: [
      { id: 'byo-ai', question: FAQ_ITEMS[2].question, answer: FAQ_ITEMS[2].answer },
      {
        id: 'other-tools',
        question: 'Can my other tools read my vault?',
        answer:
          'Yes. Your notes are plain Markdown files in a folder you choose, and memrynote ships with a local MCP server and CLI so tools like Claude Desktop, Cursor, or your own scripts can work with your vault locally.'
      },
      {
        id: 'ai-privacy',
        question: 'Does AI send my notes anywhere?',
        answer:
          'AI stays off until you turn it on. With a local model through Ollama, LM Studio, or llama.cpp, nothing leaves your machine. If you connect a cloud provider or CLI using your own account or API key, only the context you include in that turn is sent to that provider.'
      }
    ]
  },
  {
    id: 'billing',
    label: 'Billing',
    items: [
      {
        id: 'refund',
        question: PRICING_FAQ_ITEMS[3].question,
        answer: PRICING_FAQ_ITEMS[3].answer
      },
      {
        id: 'tax',
        question: PRICING_FAQ_ITEMS[7].question,
        answer: PRICING_FAQ_ITEMS[7].answer
      },
      {
        id: 'payment-methods',
        question: PRICING_FAQ_ITEMS[8].question,
        answer: PRICING_FAQ_ITEMS[8].answer
      }
    ]
  }
] as const

export function FaqPage() {
  const [activeGroupId, setActiveGroupId] = useState<string>(FAQ_GROUPS[0].id)
  const [openItemId, setOpenItemId] = useState<string | null>(FAQ_GROUPS[0].items[0].id)

  const handleSelectGroup = (groupId: string) => {
    setActiveGroupId(groupId)
    if (typeof document === 'undefined') return
    const target = document.getElementById(`faq-${groupId}`)
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <>
      <PageHead page="faq" pageJsonLd={getFaqPageJsonLd()} />
      <V2PageShell>
        <V2PageHero
          compact
          line1="Before you move in."
          line2="Questions, answered."
          subtitle="What’s free, what works offline, where your files live, and what we can and can’t see."
        />

        {/* Mobile category chips matching Paper 599-0 */}
        <div className="sticky top-12 z-30 border-t border-[var(--v2-rule)] bg-[color-mix(in_oklab,var(--v2-paper)_90%,transparent)] px-4 py-2.5 backdrop-blur-md lg:hidden">
          <nav
            aria-label="FAQ categories"
            className="flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {FAQ_GROUPS.map((group) => {
              const active = activeGroupId === group.id
              return (
                <button
                  key={group.id}
                  type="button"
                  onClick={() => handleSelectGroup(group.id)}
                  className={`inline-flex h-8.5 shrink-0 cursor-pointer items-center rounded-[10px] px-3.5 text-[14px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                    active
                      ? 'bg-[var(--v2-ink)] text-[var(--v2-paper)]'
                      : 'bg-[var(--v2-tile)] text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                  }`}
                >
                  {group.label}
                </button>
              )
            })}
          </nav>
        </div>

        <RailChapter bodyClassName="px-5 sm:px-8 lg:px-12 py-12 sm:py-16 lg:py-20">
          <div className="grid w-full max-w-[1030px] grid-cols-1 gap-10 lg:grid-cols-[240px_1fr] lg:gap-16">
            {/* Desktop sticky category nav matching Paper 538-0 */}
            <aside className="hidden flex-col gap-0.5 lg:sticky lg:top-20 lg:flex lg:self-start">
              <nav aria-label="FAQ categories" className="flex flex-col gap-0.5">
                {FAQ_GROUPS.map((group) => {
                  const active = activeGroupId === group.id
                  return (
                    <button
                      key={group.id}
                      type="button"
                      onClick={() => handleSelectGroup(group.id)}
                      className={`flex h-10 w-full cursor-pointer items-center justify-between rounded-[10px] px-3.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                        active
                          ? 'bg-[var(--v2-tile)] font-semibold text-[var(--v2-ink)]'
                          : 'text-[var(--v2-ink-soft)] hover:bg-[color-mix(in_oklab,var(--v2-ink)_4%,transparent)] hover:text-[var(--v2-ink)]'
                      }`}
                    >
                      <span className="text-[15px] leading-4.5">{group.label}</span>
                      <span className="text-[13px] tabular-nums text-[var(--v2-ink-faint)]">
                        {group.items.length}
                      </span>
                    </button>
                  )
                })}
              </nav>

              <StillStuckBox className="mt-7" />
            </aside>

            {/* Grouped interactive accordions */}
            <div className="flex w-full flex-col gap-12 sm:gap-14">
              {FAQ_GROUPS.map((group) => (
                <section key={group.id} id={`faq-${group.id}`} className="scroll-mt-28 text-start">
                  <h2 className="pb-3 text-[24px] font-semibold leading-8 tracking-[-0.03em] text-[var(--v2-ink)] sm:text-[28px]">
                    {group.label}
                  </h2>

                  <div className="border-b border-[var(--v2-rule)]">
                    {group.items.map((item) => {
                      const isOpen = openItemId === item.id
                      const panelId = `faq-panel-${item.id}`
                      return (
                        <div key={item.id} className="border-t border-[var(--v2-rule)]">
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            aria-controls={panelId}
                            onClick={() => {
                              setActiveGroupId(group.id)
                              setOpenItemId(isOpen ? null : item.id)
                            }}
                            className="flex w-full cursor-pointer items-center justify-between gap-4 py-5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
                          >
                            <span className="text-[17px] font-medium leading-6 text-[var(--v2-ink)] sm:text-[18.5px]">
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
                                  strokeWidth="1.9"
                                  strokeLinecap="round"
                                />
                              ) : (
                                <path
                                  d="M5 12h14M12 5v14"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="1.9"
                                  strokeLinecap="round"
                                />
                              )}
                            </svg>
                          </button>
                          {isOpen && (
                            <div
                              id={panelId}
                              className="-mt-1 max-w-[620px] pb-5.5 text-[15.5px] leading-[1.65] text-[var(--v2-ink-soft)]"
                            >
                              {item.answer}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </section>
              ))}

              <StillStuckBox className="lg:hidden" />
            </div>
          </div>
        </RailChapter>

        <V2FinalCta location="faq-final" secondaryAction="pricing" />
      </V2PageShell>
    </>
  )
}

function StillStuckBox({ className = '' }: { className?: string }) {
  return (
    <div
      className={`flex flex-col gap-2 rounded-[16px] bg-[var(--v2-tile)] p-4.5 text-start ${className}`}
    >
      <p className="text-[15px] font-semibold leading-5 text-[var(--v2-ink)]">Still stuck?</p>
      <p className="text-[14px] leading-5.5 text-[var(--v2-ink-soft)]">
        Ask on{' '}
        <a
          href={DISCORD_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-[var(--v2-accent-warm)] underline-offset-2 hover:underline"
        >
          Discord
        </a>
        ,{' '}
        <a
          href={REDDIT_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-[var(--v2-accent-warm)] underline-offset-2 hover:underline"
        >
          r/MemryNote
        </a>{' '}
        or email{' '}
        <a
          href="mailto:hey@memrynote.com"
          className="font-medium text-[var(--v2-accent-warm)] underline-offset-2 hover:underline"
        >
          hey@memrynote.com
        </a>
        . A person answers.
      </p>
    </div>
  )
}
