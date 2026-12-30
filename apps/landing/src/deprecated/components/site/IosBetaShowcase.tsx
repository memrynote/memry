import type { ComponentType } from 'react'
import { motion } from 'motion/react'
import { Link } from 'react-router'
import {
  ArrowRight,
  AudioLines,
  BookOpen,
  CalendarDays,
  CircleCheck,
  FileText,
  Inbox,
  Lock
} from 'lucide-react'
import { HomeSection } from '@/deprecated/components/site/primitives'
import { trackLandingEvent } from '@/lib/analytics'
import { IOS_SCREENSHOTS } from '@/deprecated/lib/ios-screenshots'

const EASE = [0.16, 1, 0.3, 1] as const

/** What the beta ships today, matching the /ios-beta page copy. */
const FEATURES: readonly { icon: ComponentType<{ className?: string }>; label: string }[] = [
  { icon: FileText, label: 'Notes with tags, properties and images' },
  { icon: CircleCheck, label: 'Tasks, projects and due dates' },
  { icon: BookOpen, label: 'Your journal, one page a day' },
  { icon: CalendarDays, label: 'Calendar with events and tasks together' },
  { icon: Inbox, label: 'Share links, photos and files to your inbox' },
  { icon: AudioLines, label: 'Voice memos that become text on the phone' },
  { icon: Lock, label: 'End-to-end encrypted sync with your desktop' }
]

/**
 * Home teaser for the iPhone TestFlight beta: the pitch and the invite link on the start
 * side, real beta screens rising from the card's bottom edge on the end side. The strip
 * scrolls sideways and runs off the card's end edge, so it reads as "there is more".
 */
export function IosBetaShowcase() {
  return (
    <HomeSection id="ios">
      <motion.div
        initial={{ opacity: 0, y: 24 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, margin: '-80px' }}
        transition={{ duration: 0.8, ease: EASE }}
        className="mx-auto grid w-full max-w-7xl overflow-hidden rounded-3xl border border-ink/5 bg-tint-peach lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)]"
      >
        <div className="flex flex-col px-6 pt-12 sm:px-10 lg:py-14 lg:ps-12 lg:pe-4">
          <h2 className="display-section text-ink text-balance">
            memrynote for <em className="text-terracotta">iPhone.</em>
          </h2>
          <p className="section-sub mt-4">
            The same vault as your desktop, in your pocket. Now in beta on TestFlight.
          </p>

          <ul className="mt-8 space-y-3">
            {FEATURES.map(({ icon: Icon, label }) => (
              <li key={label} className="flex items-start gap-3 text-[15px] leading-snug text-ink">
                <Icon className="mt-px size-[18px] shrink-0 text-terracotta" aria-hidden />
                {label}
              </li>
            ))}
          </ul>

          <div className="mt-10 flex flex-col items-start gap-3 lg:mt-auto lg:pt-10">
            <Link
              to="/ios-beta"
              onClick={() => trackLandingEvent('landing_nav_click', 'ios-beta:home-ios')}
              className="inline-flex min-h-[52px] items-center gap-5 rounded-[16px] bg-terracotta py-[5px] ps-5 pe-1.5 shadow-[0_6px_20px_rgb(255_103_26/0.25)] transition-colors duration-200 hover:bg-terracotta-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 focus-visible:ring-offset-2"
            >
              <span className="text-[14px] font-semibold text-white">Join the TestFlight beta</span>
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white text-terracotta">
                <ArrowRight
                  className="h-[18px] w-[18px] rtl:-scale-x-100"
                  strokeWidth={2.2}
                  aria-hidden
                />
              </span>
            </Link>
            <p className="text-[13px] text-muted">Needs iOS 26 or later.</p>
          </div>
        </div>

        <ul
          aria-label="iPhone beta screens"
          className="scrollbar-hide mt-10 flex snap-x snap-mandatory items-end gap-4 overflow-x-auto scroll-ps-6 px-6 sm:scroll-ps-10 sm:px-10 lg:mt-0 lg:scroll-ps-4 lg:ps-4 lg:pe-12 lg:pt-14 motion-safe:scroll-smooth"
        >
          {IOS_SCREENSHOTS.map((shot, i) => (
            <motion.li
              key={shot.src}
              initial={{ opacity: 0, y: 40 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: '-40px' }}
              transition={{ duration: 0.8, delay: 0.1 + i * 0.07, ease: EASE }}
              className="h-[420px] w-[220px] shrink-0 snap-start overflow-hidden rounded-t-[30px] border-x-[6px] border-t-[6px] border-ink/90 bg-white shadow-[0_-8px_30px_rgb(43_61_78/0.12)] sm:h-[480px] sm:w-[240px]"
            >
              <img
                src={shot.src}
                alt={shot.alt}
                width={640}
                height={1391}
                loading="lazy"
                decoding="async"
                className="block h-auto w-full"
              />
            </motion.li>
          ))}
        </ul>
      </motion.div>
    </HomeSection>
  )
}
