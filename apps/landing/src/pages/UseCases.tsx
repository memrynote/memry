import type { ComponentType } from 'react'
import { ArrowRight, Check } from 'lucide-react'
import { PageHead } from '@/components/shared/PageHead'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { V2EyebrowBadge, V2PageHero } from '@/v2/components/V2InnerPrimitives'
import { V2FinalCta } from '@/v2/components/V2ClosingSections'
import { RailChapter } from '@/v2/components/V2Primitives'
import {
  V2_USE_CASE_PERSONAS,
  type UseCasePersonaId,
  type V2UseCasePersona
} from '@/v2/pages/use-cases/use-cases-data'
import {
  AdhdBrainsBento,
  FreelancersBento,
  KnowledgeWorkersBento,
  StudentsBento
} from '@/v2/pages/use-cases/UseCaseTilesA'
import {
  FoundersBento,
  PersonalProductivityBento,
  WritersBento
} from '@/v2/pages/use-cases/UseCaseTilesB'

const PERSONA_BENTO_MAP: Record<UseCasePersonaId, ComponentType> = {
  'knowledge-workers': KnowledgeWorkersBento,
  students: StudentsBento,
  freelancers: FreelancersBento,
  adhd: AdhdBrainsBento,
  writers: WritersBento,
  founders: FoundersBento,
  personal: PersonalProductivityBento
}

function PersonaChapter({ persona }: { readonly persona: V2UseCasePersona }) {
  const Bento = PERSONA_BENTO_MAP[persona.id]
  return (
    <RailChapter id={persona.id} bodyClassName="px-5 sm:px-8 lg:px-12 py-18 sm:py-24 lg:py-28">
      <div className="flex w-full max-w-[1080px] flex-col gap-10 lg:gap-12">
        {/* 2-col Head */}
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[520px_1fr] lg:gap-16">
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-2.5">
              <span className="v2-font-mono text-[13px] font-medium text-[var(--v2-badge-warm-accent)]">
                {persona.number}
              </span>
              <span className="text-[15px] font-semibold text-[var(--v2-ink)]">
                {persona.title}
              </span>
            </div>
            <h2 className="text-[clamp(1.75rem,3.6vw,2.875rem)] font-semibold leading-[1.1] tracking-[-0.04em] text-[var(--v2-ink)]">
              {persona.painStart} <span className="v2-two">{persona.painMuted}</span>
            </h2>
          </div>

          <div className="flex flex-col gap-6 lg:pt-8">
            <p className="text-[16px] leading-[1.62] text-[var(--v2-ink-soft)] sm:text-[17px]">
              {persona.description}
            </p>
            <ul className="flex flex-col gap-2.5">
              {persona.features.map((feat) => (
                <li
                  key={feat}
                  className="flex items-center gap-2.5 text-[15px] leading-5.5 text-[var(--v2-ink)]"
                >
                  <Check
                    className="size-4 shrink-0 text-[var(--v2-green)]"
                    strokeWidth={2.5}
                    aria-hidden="true"
                  />
                  <span>{feat}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* Bento visuals */}
        <Bento />

        {/* Workflow step strip */}
        <div className="flex flex-col gap-3 rounded-[16px] border border-[var(--v2-rule)] px-5 py-4 lg:flex-row lg:flex-wrap lg:items-center lg:gap-3.5 lg:py-3.5">
          <span className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)] lg:pe-1.5">
            Workflow
          </span>
          {persona.workflow.map((step, idx) => (
            <div key={step} className="flex items-center gap-3.5">
              <div className="flex items-center gap-2">
                <span className="v2-font-mono flex size-5.5 shrink-0 items-center justify-center rounded-full border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] text-[11px] text-[var(--v2-badge-warm-accent)]">
                  {idx + 1}
                </span>
                <span className="text-[14px] leading-5 text-[var(--v2-ink)]">{step}</span>
              </div>
              {idx < persona.workflow.length - 1 && (
                <ArrowRight
                  className="hidden size-3.5 shrink-0 text-[var(--v2-ink-faint)] lg:inline-block rtl:rotate-180"
                  aria-hidden="true"
                />
              )}
            </div>
          ))}
        </div>
      </div>
    </RailChapter>
  )
}

export function UseCasesPage() {
  return (
    <>
      <PageHead page="useCases" />
      <V2PageShell>
        <V2PageHero
          badge={<V2EyebrowBadge tone="warm">Use cases</V2EyebrowBadge>}
          line1="One calm workspace,"
          line2="seven ways to use it."
          subtitle="Notes, tasks, a journal, an inbox and a calendar in one app on your device. Find the way you work and see where each part fits."
        >
          <nav
            aria-label="Jump to use case"
            className="mx-auto flex max-w-[660px] flex-wrap items-center justify-center gap-2.5"
          >
            {V2_USE_CASE_PERSONAS.map((persona) => {
              const Icon = persona.icon
              return (
                <a
                  key={persona.id}
                  href={`#${persona.id}`}
                  className="inline-flex h-9.5 items-center gap-2 rounded-[10px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-3.5 text-[14.5px] font-medium text-[var(--v2-ink)] transition-colors hover:border-[var(--v2-badge-warm-border)] hover:bg-[var(--v2-badge-warm-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
                >
                  <Icon
                    className="size-3.75 shrink-0 text-[var(--v2-badge-warm-accent)]"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                  <span>{persona.title}</span>
                </a>
              )
            })}
          </nav>
        </V2PageHero>

        {V2_USE_CASE_PERSONAS.map((persona) => (
          <PersonaChapter key={persona.id} persona={persona} />
        ))}

        <V2FinalCta
          location="usecases-final"
          secondaryAction="pricing"
          line1="Close the other tabs."
          line2="Keep one calm place."
        />
      </V2PageShell>
    </>
  )
}
