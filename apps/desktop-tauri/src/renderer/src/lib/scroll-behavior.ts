/**
 * Behaviour for a programmatic scroll: `'auto'` (jump) under reduced motion,
 * `'smooth'` otherwise.
 *
 * A `behavior` passed in the scroll options overrides the CSS `scroll-behavior`
 * property, so the reduced-motion rules in `assets/base.css` cannot suppress
 * these calls; the preference has to be read in JS. Reduced motion is the OS
 * `prefers-reduced-motion` query or the app's Reduce motion setting, which
 * `hooks/use-theme-sync.ts` mirrors to `data-reduce-motion="on"` on the root
 * element. Read at call time, so a change to either takes effect at the next
 * scroll.
 */
export function scrollBehavior(): ScrollBehavior {
  const reduced =
    document.documentElement.dataset.reduceMotion === 'on' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  return reduced ? 'auto' : 'smooth'
}
