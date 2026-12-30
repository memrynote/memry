import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2FinalCta } from '@/v2/components/V2ClosingSections'
import { V2DownloadSplitButton } from '@/v2/components/V2DownloadSplitButton'
import {
  V2ArrowRightIcon,
  V2EyebrowBadge,
  V2PageHero,
  V2ShowcaseFrame,
  V2TwoColFaq,
  V2WorksWithStrip
} from '@/v2/components/V2InnerPrimitives'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { AIAgentBentoSections } from '@/v2/pages/ai-agent/AIAgentBentoSections'
import { AI_AGENT_FAQ, AI_AGENT_WORKS_WITH } from '@/v2/pages/ai-agent/ai-agent-data'

function SparkleBadgeIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
      <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
    </svg>
  )
}

export function AIAgentFeaturePage() {
  return (
    <>
      <PageHead page="aiAgent" faqs={AI_AGENT_FAQ} />
      <V2PageShell contentId="v2-ai-agent-content">
        {({ theme }) => (
          <>
            <V2PageHero
              badge={
                <V2EyebrowBadge tone="warm" icon={<SparkleBadgeIcon />}>
                  AI agent · optional, off until you turn it on
                </V2EyebrowBadge>
              }
              line1="Ask your vault."
              line2="Approve what it changes."
              subtitle="The agent uses the Claude Code, Codex or Antigravity login you already have, or a model on your own machine. It reads your notes, tasks and calendar, and asks before it changes them."
              actions={
                <>
                  <V2DownloadSplitButton location="v2-ai-agent-hero" />
                  <Link to="/features" className="v2-btn v2-btn-ghost">
                    <span>All features</span>
                    <V2ArrowRightIcon />
                  </Link>
                </>
              }
              microcopy="Works on the Free plan. No memrynote AI server in between."
            >
              <V2ShowcaseFrame
                theme={theme}
                lightSrc="/hero-v2/light/agent.webp"
                darkSrc="/hero-v2/dark/agent.webp"
                alt="memrynote AI Agent answering a vault question with cited notes and approval controls"
                caption="AI Agent — cited vault answers and approval-gated writes"
              />
            </V2PageHero>

            <AIAgentBentoSections />

            <V2WorksWithStrip
              heading="Works with the rest."
              headingMuted="Same vault."
              items={AI_AGENT_WORKS_WITH}
            />

            <V2TwoColFaq
              id="ai-agent-faq"
              eyebrow="FAQ"
              title="AI agent, answered."
              subtitle="Something else? Email hey@memrynote.com."
              items={AI_AGENT_FAQ}
            />

            <V2FinalCta location="v2-ai-agent-closing" secondaryAction="pricing" />
          </>
        )}
      </V2PageShell>
    </>
  )
}
