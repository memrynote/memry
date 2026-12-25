import '@/v2/v2.css'

import { Helmet } from 'react-helmet-async'
import { PageHead } from '@/components/shared/PageHead'
import { V2AllFeaturesDirectory } from '@/v2/components/V2AllFeaturesDirectory'
import { V2AllFeaturesHero } from '@/v2/components/V2AllFeaturesHero'
import { V2FinalCta } from '@/v2/components/V2ClosingSections'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme, V2_GOOGLE_FONTS_HREF } from '@/v2/lib/use-v2-theme'

export function FeaturesPage() {
  const { theme, toggleTheme } = useV2Theme()

  return (
    <>
      <PageHead page="features" />
      <Helmet>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href={V2_GOOGLE_FONTS_HREF} />
      </Helmet>

      <div className="v2-root" data-v2-theme={theme}>
        <a
          href="#v2-features-content"
          className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-[var(--v2-ink)] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-[var(--v2-ground)] focus:outline-none focus:ring-2 focus:ring-[var(--v2-accent)]"
        >
          Skip to content
        </a>

        <V2Nav theme={theme} onToggleTheme={toggleTheme} />

        <div id="v2-features-content" tabIndex={-1} className="focus:outline-none">
          <div className="mx-auto w-full max-w-[1176px] sm:px-6">
            <div className="flex w-full flex-col sm:border-x sm:border-[var(--v2-rule)]">
              <V2AllFeaturesHero />
              <V2AllFeaturesDirectory />
              <V2FinalCta location="v2-features-closing" secondaryAction="pricing" />
            </div>
          </div>

          <V2Footer />
        </div>
      </div>
    </>
  )
}
