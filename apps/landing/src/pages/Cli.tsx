import { useState } from 'react'
import { PageHead } from '@/components/shared/PageHead'
import { V2FinalCta } from '@/v2/components/V2ClosingSections'
import { V2DownloadSplitButton } from '@/v2/components/V2DownloadSplitButton'
import {
  V2ArrowRightIcon,
  V2EyebrowBadge,
  V2PageHero,
  V2TwoColFaq,
  V2WorksWithStrip
} from '@/v2/components/V2InnerPrimitives'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { CliBentoSections } from '@/v2/pages/cli/CliBentoSections'
import { CLI_FAQ, CLI_WORKS_WITH, DOCS_CLI_URL, HERO_TERMINAL_TABS } from '@/v2/pages/cli/cli-data'

function TerminalBadgeIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="m4 17 6-6-6-6M12 19h8" />
    </svg>
  )
}

function HeroInteractiveTerminal() {
  const [activeTabId, setActiveTabId] = useState(HERO_TERMINAL_TABS[0].id)
  const [copied, setCopied] = useState(false)

  const activeTab =
    HERO_TERMINAL_TABS.find((tab) => tab.id === activeTabId) ?? HERO_TERMINAL_TABS[0]

  const handleCopy = () => {
    void globalThis.navigator?.clipboard?.writeText(activeTab.copyCommand).catch((err: unknown) => {
      console.warn('[cli] clipboard copy unavailable', err)
    })
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <div className="mx-auto w-full max-w-[1030px] overflow-hidden rounded-[14px] border border-[#2A2622] bg-[#161412] text-start shadow-[0_1px_2px_rgb(20_18_16/0.1),0_30px_80px_-30px_rgb(20_18_16/0.45)]">
      {/* Titlebar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2A2622] bg-[#1E1B18] px-3.5">
        <div className="flex items-center gap-3.5">
          <div className="flex items-center gap-2 py-3">
            <span className="size-3 rounded-full bg-[#FF5F57]" />
            <span className="size-3 rounded-full bg-[#FEBC2E]" />
            <span className="size-3 rounded-full bg-[#28C840]" />
          </div>

          <div role="tablist" aria-label="CLI examples" className="flex items-stretch">
            {HERO_TERMINAL_TABS.map((tab) => {
              const isSelected = tab.id === activeTab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => {
                    setActiveTabId(tab.id)
                    setCopied(false)
                  }}
                  className={`v2-font-ui flex h-10 cursor-pointer items-center gap-2 border-b-2 px-3.5 text-[12.5px] font-medium transition-colors ${
                    isSelected
                      ? 'border-[var(--v2-accent)] bg-[#161412] text-[#E8E4DE]'
                      : 'border-transparent text-[#8F8982] hover:text-[#CFC9C1]'
                  }`}
                >
                  <TerminalBadgeIcon />
                  <span>{tab.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="v2-font-ui my-1.5 inline-flex h-7 cursor-pointer items-center rounded-[6px] border border-white/12 bg-white/5 px-2.5 text-[11.5px] font-medium text-[#D6D0C8] transition-colors hover:bg-white/10"
        >
          {copied ? 'Copied' : 'Copy command'}
        </button>
      </div>

      {/* Session body */}
      <div className="overflow-x-auto px-5 py-5 sm:px-6.5">
        <pre className="v2-font-mono text-[13px] leading-[1.65] sm:text-[14px]">
          {activeTab.lines.map((line, idx) => (
            // oxlint-disable-next-line react/no-array-index-key -- ordered terminal output transcript
            <div key={`${activeTab.id}-${idx}`} className="whitespace-pre">
              {line.kind === 'prompt' ? (
                <>
                  <span className="text-[#FF8A4C]">~ $ </span>
                  <span className="text-[#F3EFE9]">{line.text}</span>
                </>
              ) : line.kind === 'err' ? (
                <span className="text-[#F0A49B]">{line.text}</span>
              ) : (
                <span className="text-[#A39D95]">{line.text}</span>
              )}
            </div>
          ))}
        </pre>
      </div>
    </div>
  )
}

export function CliPage() {
  return (
    <>
      <PageHead page="cli" faqs={CLI_FAQ} />
      <V2PageShell contentId="v2-cli-content">
        <V2PageHero
          badge={
            <V2EyebrowBadge tone="warm" icon={<TerminalBadgeIcon />}>
              Command line · ships with the desktop app
            </V2EyebrowBadge>
          }
          line1="Your vault,"
          line2="from the terminal."
          subtitle="The memrynote command works on the same vault as the app: notes, tasks, journal, inbox, calendar and more. It prints JSON, so it fits into scripts and jq."
          actions={
            <>
              <V2DownloadSplitButton location="v2-cli-hero" />
              <a
                href={DOCS_CLI_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="v2-btn v2-btn-ghost"
              >
                <span>Read the CLI docs</span>
                <V2ArrowRightIcon />
              </a>
            </>
          }
          microcopy="macOS, Windows and Linux. No package manager needed."
        >
          <HeroInteractiveTerminal />
        </V2PageHero>

        <CliBentoSections />

        <V2WorksWithStrip
          heading="Works with the rest."
          headingMuted="Same vault."
          items={CLI_WORKS_WITH}
        />

        <V2TwoColFaq
          id="cli-faq"
          eyebrow="FAQ"
          title="Command line, answered."
          subtitle="Something else? Email hey@memrynote.com."
          items={CLI_FAQ}
        />

        <V2FinalCta location="v2-cli-closing" secondaryAction="pricing" />
      </V2PageShell>
    </>
  )
}
