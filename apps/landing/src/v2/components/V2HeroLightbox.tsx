import { useEffect, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'

export type HeroLightboxImage = {
  readonly src: string
  readonly alt: string
  readonly label: string
  readonly width: number
  readonly height: number
}

function subscribeNoop() {
  return () => {}
}

function getIsClientSnapshot() {
  return true
}

function getIsServerSnapshot() {
  return false
}

export function V2HeroLightbox({
  image,
  reducedMotion,
  onClose
}: {
  image: HeroLightboxImage | null
  reducedMotion: boolean
  onClose: () => void
}) {
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const isClient = useSyncExternalStore(subscribeNoop, getIsClientSnapshot, getIsServerSnapshot)

  useEffect(() => {
    if (!image) return undefined

    const previousActive =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = previousOverflow
      previousActive?.focus()
    }
  }, [image, onClose])

  if (!isClient) return null

  const aspectRatio = image ? image.width / image.height : 1

  return createPortal(
    <AnimatePresence>
      {image && (
        <motion.dialog
          open
          aria-modal="true"
          aria-label={image.label}
          initial={reducedMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={reducedMotion ? undefined : { opacity: 0 }}
          transition={reducedMotion ? { duration: 0 } : { duration: 0.18, ease: 'easeOut' }}
          onClick={onClose}
          className="fixed inset-0 z-[80] m-0 flex h-dvh w-screen max-h-none max-w-none items-center justify-center border-0 bg-black/82 p-4 backdrop-blur-md sm:p-8"
        >
          <button
            ref={closeButtonRef}
            type="button"
            aria-label="Close image preview"
            onClick={(event) => {
              event.stopPropagation()
              onClose()
            }}
            className="fixed end-4 top-4 z-[81] inline-flex size-10 cursor-pointer items-center justify-center rounded-full border border-white/20 bg-black/65 text-white shadow-lg backdrop-blur-md transition-[background-color,transform] duration-150 hover:bg-black/85 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:end-6 sm:top-6"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>

          <motion.img
            key={image.src}
            src={image.src}
            alt={image.alt}
            width={image.width}
            height={image.height}
            style={{
              width: `min(92vw, calc(88dvh * ${aspectRatio}))`,
              height: 'auto'
            }}
            initial={reducedMotion ? false : { opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={reducedMotion ? undefined : { opacity: 0, scale: 0.97 }}
            transition={
              reducedMotion ? { duration: 0 } : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }
            }
            onClick={(event) => event.stopPropagation()}
            className="max-h-[88dvh] max-w-[92vw] rounded-[14px] object-contain shadow-[0_32px_90px_-16px_rgb(0_0_0/0.7)] ring-1 ring-white/15"
          />
        </motion.dialog>
      )}
    </AnimatePresence>,
    document.body
  )
}
