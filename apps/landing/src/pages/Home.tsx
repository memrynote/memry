import '@/v2/v2.css'
import '@/home/home.css'
import { StarAppeal } from '@/components/StarAppeal'

import { useRef } from 'react'
import { motion } from 'motion/react'
import { Helmet } from 'react-helmet-async'
import { PageHead } from '@/components/shared/PageHead'
import { scrollToLandingTarget } from '@/lib/smooth-scroll'
import type { DemoSceneId } from '@/v2/types'
import { useV2Theme, V2_GOOGLE_FONTS_HREF } from '@/v2/lib/use-v2-theme'
import { V2Nav } from '@/v2/components/V2Nav'
import { HERO_EDGE, V2Hero, type V2HeroHandle } from '@/v2/hero/V2Hero'
import { useRoomClose } from '@/v2/hero/use-room-close'
import { V2Manifesto } from '@/v2/components/V2Manifesto'
import { V2NotesSection } from '@/v2/components/V2NotesSection'
import { V2PlanSection } from '@/v2/components/V2PlanSection'
import { V2JournalSection } from '@/v2/components/V2JournalSection'
import { V2AgentSection } from '@/v2/components/V2AgentSection'
import { V2MobileSection } from '@/v2/components/V2MobileSection'
import { V2Testimonials } from '@/v2/components/V2Testimonials'
import { V2PricingSection } from '@/v2/components/V2PricingSection'
import { V2Faq } from '@/v2/components/V2ClosingSections'
import { V2Footer } from '@/v2/components/V2Footer'
import {
  HomeClosingSection,
  HomeFeatureToggleSection,
  HomeHeroQuote,
  HomeImportSection,
  HomeInboxSection,
  HomeVaultSection
} from '@/home/HomeSections'

export function Home() {
  const { theme, toggleTheme } = useV2Theme()
  const heroRef = useRef<V2HeroHandle>(null)
  const { room, bar } = useRoomClose(HERO_EDGE)

  const handleJumpToDemo = (scene: DemoSceneId) => {
    heroRef.current?.show(scene)
    scrollToLandingTarget('top', { offset: 0 })
  }

  return (
    <>
      <PageHead page="home" jsonLd />
      <Helmet>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href={V2_GOOGLE_FONTS_HREF} />
      </Helmet>

      <div className="v2-root home-root" data-v2-theme={theme}>
        <a
          href="#v2-content"
          className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-[var(--v2-ink)] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-[var(--v2-ground)] focus:outline-none focus:ring-2 focus:ring-[var(--v2-accent)]"
        >
          Skip to content
        </a>

        <V2Nav theme={theme} onToggleTheme={toggleTheme} barStyle={bar} />

        <div id="v2-content" tabIndex={-1} className="focus:outline-none">
          <motion.div style={room} className="origin-bottom overflow-hidden">
            <V2Hero ref={heroRef} theme={theme} />
          </motion.div>

          <div className="mx-auto w-full max-w-[1176px] sm:px-6">
            <div className="v2-lines [container-type:inline-size] flex w-full flex-col">
              <HomeHeroQuote />
              <V2Manifesto />
              <HomeInboxSection onJumpToDemo={handleJumpToDemo} />
              <V2NotesSection onJumpToDemo={handleJumpToDemo} />
              <HomeVaultSection />
              <V2PlanSection onJumpToDemo={handleJumpToDemo} />
              <V2JournalSection onJumpToDemo={handleJumpToDemo} />
              <V2AgentSection onJumpToDemo={handleJumpToDemo} />
              <HomeFeatureToggleSection />
              <V2MobileSection theme={theme} />
              <HomeImportSection />
              <V2Testimonials preview />
              <StarAppeal placement="home" />
              <V2PricingSection />
              <V2Faq />
              <HomeClosingSection />
            </div>
          </div>

          <V2Footer />
        </div>
      </div>
    </>
  )
}
