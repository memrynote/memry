import '@/v2/v2.css'

import { useState } from 'react'
import { Helmet } from 'react-helmet-async'
import { scrollToLandingTarget } from '@/lib/smooth-scroll'
import type { DemoSceneId } from '@/v2/types'
import { useV2Theme, V2_GOOGLE_FONTS_HREF } from '@/v2/lib/use-v2-theme'
import { V2Nav } from '@/v2/components/V2Nav'
import { V2Hero } from '@/v2/components/V2Hero'
import { V2Manifesto } from '@/v2/components/V2Manifesto'
import { V2CaptureSection } from '@/v2/components/V2CaptureSection'
import { V2TriageSection } from '@/v2/components/V2TriageSection'
import { V2NotesSection } from '@/v2/components/V2NotesSection'
import { V2PlanSection } from '@/v2/components/V2PlanSection'
import { V2JournalSection } from '@/v2/components/V2JournalSection'
import { V2AgentSection } from '@/v2/components/V2AgentSection'
import { V2MobileSection } from '@/v2/components/V2MobileSection'
import { V2OwnSection } from '@/v2/components/V2OwnSection'
import { V2Testimonials } from '@/v2/components/V2Testimonials'
import { V2PricingSection } from '@/v2/components/V2PricingSection'
import { V2ClosingSections } from '@/v2/components/V2ClosingSections'
import { V2Footer } from '@/v2/components/V2Footer'

export function LandingV2Page() {
  const { theme, toggleTheme } = useV2Theme()
  const [activeScene, setActiveScene] = useState<DemoSceneId>('notes')
  const [demoSelectionTick, setDemoSelectionTick] = useState(0)

  const handleSelectScene = (scene: DemoSceneId) => {
    setActiveScene(scene)
  }

  const handleJumpToDemo = (scene: DemoSceneId) => {
    setActiveScene(scene)
    setDemoSelectionTick((prev) => prev + 1)
    scrollToLandingTarget('#v2-hero-demo', { offset: -76 })
  }

  return (
    <>
      <Helmet>
        <title>memrynote — Notes, tasks &amp; journal in one calm, private place</title>
        <meta
          name="description"
          content="A local-first desktop app for notes, tasks, journal, inbox and calendar. Free on your device, encrypted before it syncs."
        />
        <meta name="robots" content="noindex, nofollow" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href={V2_GOOGLE_FONTS_HREF} />
      </Helmet>

      <div className="v2-root" data-v2-theme={theme}>
        <a
          href="#v2-content"
          className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-[var(--v2-ink)] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-[var(--v2-ground)] focus:outline-none focus:ring-2 focus:ring-[var(--v2-accent)]"
        >
          Skip to content
        </a>

        <V2Nav theme={theme} onToggleTheme={toggleTheme} />

        <div id="v2-content" tabIndex={-1} className="focus:outline-none">
          <div className="mx-auto w-full max-w-[1176px] sm:px-6">
            <V2Hero
              theme={theme}
              activeScene={activeScene}
              onSelectScene={handleSelectScene}
              demoSelectionTick={demoSelectionTick}
            />

            <div className="v2-lines [container-type:inline-size] flex w-full flex-col">
              <V2Manifesto />
              <V2CaptureSection onJumpToDemo={handleJumpToDemo} />
              <V2TriageSection onJumpToDemo={handleJumpToDemo} />
              <V2NotesSection onJumpToDemo={handleJumpToDemo} />
              <V2PlanSection onJumpToDemo={handleJumpToDemo} />
              <V2JournalSection onJumpToDemo={handleJumpToDemo} />
              <V2AgentSection onJumpToDemo={handleJumpToDemo} />
              <V2MobileSection theme={theme} />
              <V2OwnSection />
              <V2Testimonials preview />
              <V2PricingSection />
              <V2ClosingSections />
            </div>
          </div>

          <V2Footer />
        </div>
      </div>
    </>
  )
}
