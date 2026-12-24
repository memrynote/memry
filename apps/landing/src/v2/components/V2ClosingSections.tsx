import { useState } from 'react'
import { Link } from 'react-router'
import { DOCS_URL, REDDIT_URL, TWITTER_DEV_URL } from '@/lib/constants'
import { V2_FAQ_ITEMS } from '../data/landing-v2-data'
import { V2DownloadSplitButton } from './V2DownloadSplitButton'
import { MemryMark, RailChapter } from './V2Primitives'

type FooterLinkItem =
  | { readonly label: string; readonly to: string; readonly external?: false }
  | { readonly label: string; readonly href: string; readonly external: true }

type FooterColumn = {
  readonly heading: string
  readonly links: readonly FooterLinkItem[]
}

const FOOTER_COLUMNS: readonly FooterColumn[] = [
  {
    heading: 'Product',
    links: [
      { label: 'All features', to: '/features' },
      { label: 'Notes', to: '/features/notes' },
      { label: 'Inbox', to: '/features/inbox' },
      { label: 'Tasks', to: '/features/tasks' },
      { label: 'Journal', to: '/features/journal' },
      { label: 'Calendar', to: '/features/calendar' },
      { label: 'AI Agent', to: '/features/ai-agent' },
      { label: 'Web Clipper', to: '/features/web-clipper' }
    ]
  },
  {
    heading: 'Get it',
    links: [
      { label: 'Download', to: '/download' },
      { label: 'Pricing', to: '/pricing' },
      { label: 'CLI', to: '/cli' },
      { label: 'iOS Beta', to: '/ios-beta' },
      { label: 'Changelog', to: '/changelog' },
      { label: 'Roadmap', to: '/roadmap' },
      { label: 'Docs', href: DOCS_URL, external: true }
    ]
  },
  {
    heading: 'Resources',
    links: [
      { label: 'Security', to: '/security' },
      { label: 'Encrypted notes', to: '/encrypted-notes-app' },
      { label: 'Compare apps', to: '/compare' },
      { label: 'Use cases', to: '/use-cases' },
      { label: 'Blog', to: '/blog' },
      { label: 'FAQ', to: '/faq' },
      { label: 'About', to: '/about' }
    ]
  },
  {
    heading: 'Account & Legal',
    links: [
      { label: 'Log in', to: '/login' },
      { label: 'Kaan on X', href: TWITTER_DEV_URL, external: true },
      { label: 'Feedback', href: REDDIT_URL, external: true },
      { label: 'Terms', to: '/terms' },
      { label: 'Privacy', to: '/privacy' },
      { label: 'Refunds', to: '/refund' }
    ]
  }
]

export function V2ClosingSections() {
  const [openFaqId, setOpenFaqId] = useState<string | null>(V2_FAQ_ITEMS[0]?.id ?? null)

  return (
    <>
      {/* FAQ */}
      <RailChapter id="v2-faq">
        <h2 className="v2-h2 pb-16 text-center text-[var(--v2-ink)] sm:pb-24 lg:pb-32">
          Questions
        </h2>

        <div className="flex w-full max-w-[680px] flex-col border-t border-[var(--v2-rule)]">
          {V2_FAQ_ITEMS.map((item) => {
            const isOpen = openFaqId === item.id
            const panelId = `v2-faq-panel-${item.id}`

            return (
              <div key={item.id} className="border-b border-[var(--v2-rule)]">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => setOpenFaqId(isOpen ? null : item.id)}
                  className="flex w-full cursor-pointer items-center justify-between gap-4 py-5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
                >
                  <span className="text-[17px] font-medium leading-6 text-[var(--v2-ink)]">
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
                    className="-mt-2 max-w-[620px] pb-5 text-[15px] leading-[24px] text-[var(--v2-ink-soft)]"
                  >
                    {item.link && item.answer.includes(item.link.label) ? (
                      <>
                        {item.answer.slice(0, item.answer.indexOf(item.link.label))}
                        <Link
                          to={item.link.to}
                          className="font-medium text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-[3px] transition-colors hover:text-[var(--v2-accent)] hover:decoration-[var(--v2-accent)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
                        >
                          {item.link.label}
                        </Link>
                        {item.answer.slice(
                          item.answer.indexOf(item.link.label) + item.link.label.length
                        )}
                      </>
                    ) : (
                      item.answer
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </RailChapter>

      {/* Founder letter */}
      <RailChapter
        id="v2-founder"
        bodyClassName="px-5 sm:px-6 pt-28 sm:pt-40 lg:pt-48 pb-28 sm:pb-40 lg:pb-48"
      >
        <div className="flex w-full max-w-[780px] flex-col items-center gap-7 lg:gap-9">
          <p className="w-full text-start text-[clamp(1.375rem,2.6vw,2.25rem)] font-medium leading-[1.35] tracking-[-0.03em] text-[var(--v2-ink)] lg:text-center">
            I built memrynote because my day lived in four apps, and none of them were mine. Inbox
            in one, calendar in another, notes in a third, all on servers I’d never see.
          </p>
          <p className="v2-two w-full text-start text-[clamp(1.375rem,2.6vw,2.25rem)] font-medium leading-[1.35] tracking-[-0.03em] lg:text-center">
            So I made one calm place that runs on my own machine, encrypts before it syncs, and lets
            the agent I already pay for read my notes.
          </p>
          <p className="v2-two w-full text-start text-[clamp(1.375rem,2.6vw,2.25rem)] font-medium leading-[1.35] tracking-[-0.03em] lg:text-center">
            It’s free on your device. Pay only if you want sync, and if you stop, your notes stay.
          </p>

          <div className="flex flex-col items-center pt-3 text-[clamp(1.75rem,3.2vw,2.75rem)] font-medium leading-[1.15] tracking-[-0.035em] text-[var(--v2-ink)]">
            <div className="flex items-center gap-2.5 lg:gap-3.5">
              <span>Let</span>
              <MemryMark
                width={42}
                height={34}
                className="h-[26px] w-[32px] lg:h-[34px] lg:w-[42px]"
              />
              <span>memrynote</span>
            </div>
            <div>hold the thread.</div>
          </div>

          <V2FounderSignoff />
        </div>
      </RailChapter>

      {/* Final CTA */}
      <V2FinalCta location="v2-closing" secondaryAction="discover" />
    </>
  )
}

export function V2FounderSignoff() {
  return (
    <div className="flex w-full max-w-[540px] flex-col items-center justify-between gap-8 pt-4 sm:flex-row sm:items-end sm:gap-10">
      <div className="flex flex-col items-center gap-4 sm:items-start">
        <div className="flex flex-col items-center sm:items-start">
          <span className="v2-font-hand text-[22px] leading-6 text-[var(--v2-ink-soft)]">
            Cheers,
          </span>
          <span className="v2-font-hand text-[44px] font-semibold leading-[0.95] text-[var(--v2-ink)]">
            Kaan
          </span>
        </div>

        <a
          href={TWITTER_DEV_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-3 rounded-full pe-3 transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
        >
          <img
            src="/founder-h4yfans.jpg"
            alt="Kaan (@h4yfans), founder of memrynote"
            width={44}
            height={44}
            className="size-11 shrink-0 rounded-full object-cover ring-1 ring-[var(--v2-rule-strong)]"
          />
          <span className="flex flex-col text-start">
            <span className="flex items-center gap-1.5">
              <span className="text-[15px] font-semibold leading-5 text-[var(--v2-ink)]">Kaan</span>
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="shrink-0 text-[var(--v2-ink-soft)]"
              >
                <path
                  d="M17.7 3h3.1l-6.8 7.8L22 21h-6.3l-4.9-6.4L5.2 21H2.1l7.3-8.3L1.8 3h6.4l4.4 5.9zM16.6 19.2h1.7L7.3 4.7H5.5z"
                  fill="currentColor"
                />
              </svg>
              <span className="text-[14px] leading-5 text-[var(--v2-ink-soft)]">@h4yfans</span>
            </span>
            <span className="text-[13.5px] leading-[18px] text-[var(--v2-ink-faint)]">
              Founder, memrynote
            </span>
          </span>
        </a>
      </div>

      <figure className="group relative w-[164px] shrink-0 -rotate-[3.5deg] rounded-[3px] bg-[#FAF8F4] p-2.5 pb-3.5 shadow-[0_14px_32px_-10px_rgb(0_0_0/0.32),0_1px_3px_rgb(0_0_0/0.12)] ring-1 ring-black/10 transition-transform duration-300 ease-out hover:rotate-0">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-2.5 start-1/2 h-5 w-14 -translate-x-1/2 rotate-[1.5deg] rounded-[1px] bg-[color-mix(in_oklab,var(--v2-ink)_13%,transparent)] shadow-[inset_0_0_0_1px_rgb(0_0_0/0.05)] backdrop-blur-[1px] rtl:translate-x-1/2"
        />
        <div className="aspect-square w-full overflow-hidden rounded-[2px] bg-[#1D2521]">
          <img
            src="/founder-zeytin.webp"
            alt="Zeytin, Kaan's black cat with bright green eyes"
            width={280}
            height={280}
            loading="lazy"
            decoding="async"
            className="size-full object-cover"
          />
        </div>
        <figcaption className="v2-font-hand pt-2 text-center text-[21px] font-semibold leading-6 text-[#1B1B19]">
          Zeytin, intern
        </figcaption>
      </figure>
    </div>
  )
}

const FINAL_CTA_SECONDARY = {
  discover: { to: '/features', label: 'Discover product' },
  pricing: { to: '/pricing', label: 'Add sync · from $4/mo' }
} as const

export function V2FinalCta({
  location,
  secondaryAction = 'discover',
  line1 = 'Close the other tabs.',
  line2 = 'Keep one calm place.',
  customSecondary,
  footnote = 'macOS, Windows, Linux and iOS · Free on your device, no account'
}: {
  location: string
  secondaryAction?: keyof typeof FINAL_CTA_SECONDARY
  line1?: string
  line2?: string
  customSecondary?: { readonly to: string; readonly label: string }
  footnote?: string
}) {
  const secondary = customSecondary ?? FINAL_CTA_SECONDARY[secondaryAction]
  return (
    <RailChapter
      id="v2-cta"
      bodyClassName="px-5 sm:px-6 pt-28 sm:pt-40 lg:pt-48 pb-28 sm:pb-40 lg:pb-48"
    >
      <h2 className="flex flex-col items-center text-center text-[clamp(2rem,4.8vw,4rem)] font-medium leading-[1.06] tracking-[-0.04em]">
        <span className="text-[var(--v2-ink)]">{line1}</span>
        <span className="v2-two">{line2}</span>
      </h2>

      {/* CTAs */}
      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-9">
        <V2DownloadSplitButton location={location} menuSide="top" />
        <Link to={secondary.to} className="v2-btn v2-btn-ghost">
          <span>{secondary.label}</span>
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
            className="size-3.5 shrink-0 rtl:rotate-180"
          >
            <path d="M5 12h14" />
            <path d="m12 5 7 7-7 7" />
          </svg>
        </Link>
      </div>
      <p className="pt-4 text-center text-[13px] leading-[18px] text-[var(--v2-ink-soft)]">
        {footnote}
      </p>
    </RailChapter>
  )
}

export function V2Footer() {
  return (
    <footer className="relative flex w-full flex-col overflow-hidden border-t border-[var(--v2-rule)] bg-[#141210]">
      <div
        aria-hidden="true"
        className="pointer-events-none select-none overflow-hidden px-4 pt-12 text-center text-[min(76px,19.5vw)] font-semibold leading-[0.88] tracking-[-0.06em] text-[#221E1A] lg:pt-16 lg:text-[min(272px,18.8vw)]"
      >
        memrynote
      </div>

      {/* Footer links */}
      <div className="relative z-10 mx-auto w-full max-w-[1176px] sm:px-6">
        <div className="-mt-4 flex w-full flex-col gap-9 px-5 pb-14 pt-6 sm:px-6 lg:-mt-16 lg:flex-row lg:justify-between lg:gap-0 lg:pb-20 lg:pt-0">
          <div className="flex flex-col gap-[10px] lg:w-[260px] lg:shrink-0">
            <div className="flex items-center gap-2">
              <MemryMark width={20} height={16} />
              <span className="text-[17px] font-semibold leading-[22px] text-[#F5F0EA]">
                memrynote
              </span>
            </div>
            <p className="max-w-[300px] text-[15px] leading-[22px] text-[#8A8279] lg:max-w-none lg:text-[14px] lg:leading-5">
              Notes, tasks, journal and calendar. On your device, encrypted when it syncs.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-x-7 gap-y-9 lg:contents">
            {FOOTER_COLUMNS.map((col) => (
              <div key={col.heading} className="flex flex-col gap-3 lg:w-[150px] lg:shrink-0">
                <h3 className="text-[13px] font-semibold leading-4 tracking-[0.02em] text-[#6F6A65] lg:pb-1.5 lg:text-[24px] lg:font-medium lg:leading-8 lg:tracking-[-0.02em] lg:text-[#F5F0EA]">
                  {col.heading}
                </h3>
                {col.links.map((item) =>
                  item.external ? (
                    <a
                      key={item.label}
                      href={item.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[15px] leading-5 text-[#A39E98] transition-colors hover:text-[#F5F0EA] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] lg:leading-[18px] lg:text-[#CFC7BD]"
                    >
                      {item.label}
                    </a>
                  ) : (
                    <Link
                      key={item.label}
                      to={item.to}
                      className="text-[15px] leading-5 text-[#A39E98] transition-colors hover:text-[#F5F0EA] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] lg:leading-[18px] lg:text-[#CFC7BD]"
                    >
                      {item.label}
                    </Link>
                  )
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </footer>
  )
}
