import { PageHead } from '@/components/shared/PageHead'
import { Hero2 } from '@/deprecated/components/site/Hero2'
import { EverythingRow } from '@/deprecated/components/site/EverythingRow'
import { SplitVsOne } from '@/deprecated/components/site/SplitVsOne'
import { UseCasesGallery } from '@/deprecated/components/site/UseCasesGallery'
import { Features } from '@/deprecated/components/sections/Features'
import { ConnectedShowcase } from '@/deprecated/components/site/ConnectedShowcase'
import { IosBetaShowcase } from '@/deprecated/components/site/IosBetaShowcase'
import { PrivacyShowcase } from '@/deprecated/components/site/PrivacyShowcase'
import { FinalCta } from '@/deprecated/components/site/FinalCta'
import { NewsletterSignup } from '@/components/site/NewsletterSignup'
import { FeatureChip, SectionRule } from '@/deprecated/components/site/primitives'
import { Faq } from '@/deprecated/components/site/Faq'
import { FAQ_ITEMS } from '@/lib/constants'
import { ArrowRight } from 'lucide-react'

export function Home() {
  return (
    <>
      <PageHead page="home" jsonLd />
      <Hero2 />

      {/* Everything below the hero sits inside the page grid: two dashed rails run down
          the sides and carry on through the footer, with a dashed seam between sections. */}
      <div className="page-rails home-sections">
        <EverythingRow />
        <SectionRule />
        <SplitVsOne />
        <SectionRule />
        <Features />
        <SectionRule />
        <ConnectedShowcase />
        <SectionRule />
        <UseCasesGallery />
        <SectionRule />
        <IosBetaShowcase />
        <SectionRule />
        <PrivacyShowcase />
        <SectionRule />
        <Faq
          className="border-t-0"
          title={
            <>
              Common <em className="text-terracotta">questions.</em>
            </>
          }
          sub={
            <>
              <span className="block">The short answers. The full list lives on its own page.</span>
              <FeatureChip
                label="All questions"
                href="/faq"
                trailingIcon={<ArrowRight className="h-4 w-4" />}
                className="mt-6"
              />
            </>
          }
          items={FAQ_ITEMS.slice(0, 6)}
        />
        <SectionRule />
        <FinalCta
          title={
            <>
              One window for your <em className="text-terracotta">whole day.</em>
            </>
          }
          sub="Free to start. Private by default. Yours forever."
          location="home-final"
          secondary={{ label: 'See pricing', to: '/pricing', event: 'pricing:home-final' }}
        >
          <NewsletterSignup location="home-final" />
        </FinalCta>
      </div>
    </>
  )
}
