import { useState, type ReactNode } from 'react'
import type { DemoSceneId } from '../types'

const MEMRY_MARK_PATH =
  'M637.44 648L1.28 304.64C5.207 223.285 40.015 146.493 98.597 89.907C157.18 33.32 235.144 1.204 316.571 0.104C398.013 -1 476.811 28.995 536.904 83.973C596.997 138.952 633.863 214.776 639.992 296C646.154 215.041 682.856 139.453 742.669 84.547C802.481 29.64 880.936 -0.48 962.123 0.296C1043.31 1.067 1121.18 32.676 1179.92 88.712C1238.68 144.748 1273.94 221.024 1278.56 302.085L637.44 648ZM0 650.239V1031.04H1280V650.239H0Z'

export function MemryMark({
  width = 22,
  height = 18,
  className = ''
}: {
  width?: number
  height?: number
  className?: string
}) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 1280 1032"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <path d={MEMRY_MARK_PATH} fill="#FF671A" />
    </svg>
  )
}

export function DownloadGlyph({ width = 15, height = 15 }: { width?: number; height?: number }) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 20h14" />
    </svg>
  )
}

export function RailCrosshairs() {
  return (
    <>
      <span aria-hidden="true" className="v2-cross -top-[5px] -start-[5px] max-sm:hidden" />
      <span aria-hidden="true" className="v2-cross -top-[5px] -end-[5px] max-sm:hidden" />
    </>
  )
}

export function RailChapter({
  id,
  className = '',
  bodyClassName = 'px-5 sm:px-6 pt-20 sm:pt-28 lg:pt-32 pb-28 sm:pb-40 lg:pb-48',
  children
}: {
  id?: string
  className?: string
  bodyClassName?: string
  children: ReactNode
}) {
  return (
    <section
      id={id}
      className={`relative w-full scroll-mt-12 border-t border-[var(--v2-rule)] ${className}`}
    >
      <RailCrosshairs />
      <div className={bodyClassName}>
        <div className="v2-reveal mx-auto flex w-full max-w-[1080px] flex-col items-center">
          {children}
        </div>
      </div>
    </section>
  )
}

export function ChapterHeading({
  line1,
  line2,
  className = ''
}: {
  line1: string
  line2: string
  className?: string
}) {
  return (
    <h2
      className={`v2-h2 mx-auto flex max-w-[46rem] flex-col items-center pb-16 text-center sm:pb-24 lg:pb-32 ${className}`}
    >
      <span className="text-[var(--v2-ink)]">{line1}</span>
      <span className="v2-two block">{line2}</span>
    </h2>
  )
}

export function DemoJumpButton({
  label,
  scene,
  onJump
}: {
  label: string
  scene: DemoSceneId
  onJump: (scene: DemoSceneId) => void
}) {
  return (
    <div className="flex pt-9 lg:pt-[52px]">
      <button type="button" onClick={() => onJump(scene)} className="v2-btn v2-btn-ghost v2-btn-sm">
        <span>{label}</span>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          aria-hidden="true"
          className="size-3.5 shrink-0"
        >
          <path
            d="M12 19V5M5 12l7-7 7 7"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </div>
  )
}

export function BentoTile({
  title,
  description,
  titleMaxWidthClass = '',
  tone,
  className = '',
  children
}: {
  title: string
  description: string
  titleMaxWidthClass?: string
  tone?: 'violet' | 'blue' | 'orange' | 'green' | 'red' | 'ink'
  className?: string
  children: ReactNode
}) {
  return (
    <div
      data-tone={tone}
      className={`flex min-w-0 flex-col justify-between gap-6 overflow-hidden rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-8 ${className}`}
    >
      <h3
        className={`text-[19px] font-medium leading-[1.28] tracking-[-0.022em] text-pretty text-[var(--v2-ink)] sm:text-[21px] ${titleMaxWidthClass}`}
      >
        {title} <span className="text-[var(--v2-ink-soft)]">{description}</span>
      </h3>
      {children}
    </div>
  )
}

export function CopyLinkButton({
  label = 'Send this page to your computer',
  className = '',
  showIcon = true
}: {
  label?: string
  className?: string
  showIcon?: boolean
}) {
  const [copied, setCopied] = useState(false)

  const handleCopy = () => {
    const url = globalThis.window ? globalThis.window.location.href : 'https://memrynote.com'
    const clipboard = globalThis.navigator?.clipboard
    if (clipboard) {
      void clipboard
        .writeText(url)
        .then(() => {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 2400)
        })
        .catch(() => {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 2400)
        })
      return
    }
    setCopied(true)
    globalThis.window?.setTimeout(() => setCopied(false), 2400)
  }

  return (
    <button type="button" onClick={handleCopy} className={`v2-btn v2-btn-primary ${className}`}>
      {showIcon && (
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          aria-hidden="true"
          className="size-3.5 shrink-0"
        >
          <rect
            x="9"
            y="9"
            width="12"
            height="12"
            rx="2"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M5 15V5a2 2 0 0 1 2-2h10"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
      <span>{copied ? 'Download link copied' : label}</span>
    </button>
  )
}

export function TaskStatusGlyph({
  variant,
  size = 14
}: {
  variant: 'todo' | 'overdue' | 'progress-amber' | 'progress-blue' | 'done'
  size?: number
}) {
  if (variant === 'done') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" className="shrink-0">
        <circle cx="8" cy="8" r="6.5" fill="#2F8F55" />
        <path
          d="m5 8.2 2 2 4-4.2"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }

  if (variant === 'progress-amber' || variant === 'progress-blue') {
    const color = variant === 'progress-amber' ? '#F59E0B' : '#3B82F6'
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" className="shrink-0">
        <circle cx="8" cy="8" r="6" fill="none" stroke={color} strokeWidth="1.6" />
        <path d="M8 4a4 4 0 0 1 0 8z" fill={color} />
      </svg>
    )
  }

  const stroke = variant === 'overdue' ? '#EF4444' : '#B5B5B5'
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" className="shrink-0">
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke={stroke}
        strokeWidth="1.4"
        strokeDasharray="2 2"
      />
    </svg>
  )
}

export function PriorityBarsGlyph({ level }: { level: 'high' | 'medium' | 'low' }) {
  const c1 = level === 'high' ? '#F97316' : level === 'medium' ? '#3A3A3A' : '#D4D4D4'
  const c2 = level === 'high' ? '#F97316' : '#D4D4D4'
  const c3 = level === 'high' ? '#F97316' : '#D4D4D4'

  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="shrink-0">
      <rect x="1" y="7" width="2" height="4" rx="0.5" fill={c1} />
      <rect x="5" y="4" width="2" height="7" rx="0.5" fill={c2} />
      <rect x="9" y="1" width="2" height="10" rx="0.5" fill={c3} />
    </svg>
  )
}
