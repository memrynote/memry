import { useCallback, useState } from 'react'
import { V2HeroLightbox, type HeroLightboxImage } from '../components/V2HeroLightbox'
import { useV2ReducedMotion } from '../reduced-motion'

/** The screenshots' own sizes. */
const SHOT = {
  desktop: { width: 1700, height: 1050 },
  phone: { width: 600, height: 1305 }
}

/**
 * Makes the app view inside a scene clickable. Place it in an element that covers the plate:
 * `quad` is the view's four corners in plate units, clockwise from the top left.
 */
export function ZoomView({
  quad,
  src,
  alt,
  label,
  device
}: {
  quad: readonly (readonly number[])[]
  src: string
  alt: string
  label: string
  device: keyof typeof SHOT
}) {
  const reducedMotion = useV2ReducedMotion()
  const [image, setImage] = useState<HeroLightboxImage | null>(null)
  // Closing hands focus back here, and Esc makes the browser draw a focus ring even for someone
  // who has only used the mouse. Their ring stays off until focus moves on.
  const [byPointer, setByPointer] = useState(false)
  const close = useCallback(() => setImage(null), [])
  const xs = quad.map(([x]) => x)
  const ys = quad.map(([, y]) => y)
  const [left, top] = [Math.min(...xs), Math.min(...ys)]

  return (
    <>
      <button
        type="button"
        aria-label={`Open full-size preview of ${label}${device === 'phone' ? ' on iPhone' : ''}`}
        onClick={(event) => {
          // A click made with Enter or Space has no pointer clicks behind it.
          setByPointer(event.detail > 0)
          setImage({ src, alt, label: alt, ...SHOT[device] })
        }}
        onBlur={() => {
          if (!image) setByPointer(false)
        }}
        className={`pointer-events-auto absolute cursor-zoom-in rounded-[1cqw] ${
          byPointer
            ? 'outline-none'
            : 'focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--v2-accent)]'
        }`}
        style={{
          left: `${left * 100}%`,
          top: `${top * 100}%`,
          width: `${(Math.max(...xs) - left) * 100}%`,
          height: `${(Math.max(...ys) - top) * 100}%`
        }}
      />
      <V2HeroLightbox image={image} reducedMotion={reducedMotion} onClose={close} />
    </>
  )
}
