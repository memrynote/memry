import { PageHead } from '@/components/shared/PageHead'
import type { AlternativeConfig } from '@/lib/alternatives'
import { BASE_URL, PAGE_META } from '@/lib/seo'
import { V2FinalCta } from '@/v2/components/V2ClosingSections'
import { V2TwoColFaq } from '@/v2/components/V2InnerPrimitives'
import { V2PageShell } from '@/v2/components/V2PageShell'
import {
  AlternativeDetails,
  AlternativePricing,
  AlternativeRelatedComparisons,
  AlternativeSwitchSteps
} from './AlternativeLowerSections'
import { AlternativeHero, AlternativeMatrix, AlternativeWhySwitch } from './AlternativeSections'
import { getAlternativeEnhancement } from './enhancements'
import type { AlternativeEnhancement } from './types'

function buildMigrationHowToJsonLd(
  config: AlternativeConfig,
  enhancement: AlternativeEnhancement
): string {
  const canonical = `${BASE_URL}${PAGE_META[config.pageKey].path}`
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'HowTo',
    '@id': `${canonical}#migration`,
    name: `${enhancement.migrationHeading} in three steps`,
    description: enhancement.migrationNote,
    step: enhancement.migrationSteps.map((step, index) => ({
      '@type': 'HowToStep',
      position: index + 1,
      name: step.title,
      text: `${step.title} ${step.description}`
    }))
  })
}

export function AlternativePageV2({ config }: { config: AlternativeConfig }) {
  const enhancement = getAlternativeEnhancement(config.pageKey)
  const mergedFaqs = [...config.faqs, ...enhancement.extraFaqs]
  const howToJsonLd = buildMigrationHowToJsonLd(config, enhancement)

  return (
    <>
      <PageHead page={config.pageKey} faqs={mergedFaqs} pageJsonLd={howToJsonLd} />

      <V2PageShell contentId={`v2-${config.pageKey}-content`}>
        {({ theme }) => (
          <>
            <AlternativeHero config={config} enhancement={enhancement} />
            <AlternativeMatrix config={config} enhancement={enhancement} />
            <AlternativeWhySwitch enhancement={enhancement} theme={theme} />
            <AlternativeDetails config={config} enhancement={enhancement} />
            <AlternativePricing config={config} enhancement={enhancement} />
            <AlternativeSwitchSteps enhancement={enhancement} />
            <V2TwoColFaq
              id="faq"
              eyebrow="FAQ"
              title={`${config.competitor} alternative FAQ.`}
              subtitle={`Straight answers on switching from ${config.competitor} to memrynote.`}
              items={mergedFaqs}
              moreLink={{ label: 'More answers on the FAQ page', to: '/faq' }}
            />
            <AlternativeRelatedComparisons enhancement={enhancement} />
            <V2FinalCta
              location={`${config.pageKey}-final`}
              secondaryAction="discover"
              customSecondary={{ to: '/features', label: 'Explore features' }}
              line1={enhancement.finalCta.line1}
              line2={enhancement.finalCta.line2}
              footnote={
                enhancement.finalCta.footnote ??
                'Also for Windows, Linux and iPhone beta · Free on your device, no account'
              }
            />
          </>
        )}
      </V2PageShell>
    </>
  )
}
