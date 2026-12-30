import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { Star } from 'lucide-react'
import { trackStar } from '@/lib/analytics'
import { GITHUB_URL } from '@/lib/constants'
import { useStarCount } from '@/lib/use-star-count'

const channels = new Set(['email', 'discord', 'release', 'feedback', 'readme'])

export function StarAppeal({ placement }: { placement: 'home' | 'download' | 'about' }) {
  const { search } = useLocation()
  const channel = new URLSearchParams(search).get('star')
  const source =
    placement === 'about' && channel && channels.has(channel)
      ? 'web_' + channel
      : 'web_' + placement
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    const node = section.current
    if (placement !== 'about' || !channel || !channels.has(channel) || !node) return undefined
    const frame = requestAnimationFrame(() => node.scrollIntoView({ block: 'start' }))
    return () => cancelAnimationFrame(frame)
  }, [placement, channel])
  const [state, setState] = useState<'ask' | 'clicked' | 'thanks'>('ask')
  const stars = useStarCount()
  const goal = stars === null ? null : (Math.floor(stars / 1000) + 1) * 1000
  useEffect(() => {
    const node = section.current
    if (!node || !window.IntersectionObserver) return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting && entry.intersectionRatio >= 0.5)) {
          observer.disconnect()
          trackStar(source, 'shown')
        }
      },
      { threshold: 0.5 }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [source])
  return (
    <section
      id="star"
      ref={section}
      className="scroll-mt-16 border-y border-[var(--v2-rule)] bg-[var(--v2-paper)] px-5 py-10 text-center text-[var(--v2-ink)] sm:py-14"
    >
      <h2 className="text-2xl font-medium tracking-tight sm:text-3xl">
        {placement === 'home' && goal
          ? 'Help us reach ' + goal.toLocaleString('en-US') + ' GitHub stars'
          : 'A small favor from Kaan'}
      </h2>
      <p className="mx-auto mt-3 max-w-[48ch] text-base leading-relaxed">
        I built MemryNote because I wanted to keep my notes on my own devices. A star on GitHub
        helps others who want the same thing find it.
      </p>
      {placement === 'home' && stars !== null && goal && (
        <div className="mx-auto mt-5 max-w-xs text-sm tabular-nums">
          <progress
            className="block h-2 w-full accent-[var(--v2-green)]"
            aria-label="GitHub stars"
            value={stars}
            max={goal}
          />
          {stars.toLocaleString('en-US')} / {goal.toLocaleString('en-US')}
        </div>
      )}
      <div className="mt-5 flex flex-wrap items-center justify-center gap-4" aria-live="polite">
        {state === 'thanks' ? (
          <p>Thanks for supporting MemryNote. — Kaan</p>
        ) : (
          <>
            <a
              className="v2-btn v2-btn-primary"
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                trackStar(source, 'clicked')
                setState('clicked')
              }}
            >
              <Star size={16} aria-hidden="true" />
              Star MemryNote on GitHub
            </a>
            <button
              type="button"
              className="text-sm underline underline-offset-4"
              onClick={() => {
                trackStar(source, state === 'clicked' ? 'reported' : 'already')
                setState('thanks')
              }}
            >
              {state === 'clicked' ? 'I starred it' : 'Already starred'}
            </button>
          </>
        )}
      </div>
    </section>
  )
}
