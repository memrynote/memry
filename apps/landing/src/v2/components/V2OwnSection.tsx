import { useEffect, useRef, useState } from 'react'
import { prefersReducedLandingMotion } from '@/lib/smooth-scroll'
import { FEATURE_MODULES, IMPORT_WHEEL_APPS } from '../data/landing-v2-data'
import type { FeatureModuleId } from '../types'
import { BentoTile, ChapterHeading, RailChapter } from './V2Primitives'

type WheelConfig = {
  readonly radius: number
  readonly arcStepDeg: number
  readonly fanStepDeg: number
  readonly anchorX: number
  readonly centerY: number
}

type FinderRow = {
  readonly name: string
  readonly meta: string
  readonly kind: 'folder' | 'file' | 'json'
  readonly active?: boolean
}

const DESKTOP_WHEEL: WheelConfig = {
  radius: 420,
  arcStepDeg: 6.2,
  fanStepDeg: 14.2,
  anchorX: 250,
  centerY: 173
}
const MOBILE_WHEEL: WheelConfig = {
  radius: 275,
  arcStepDeg: 7.0,
  fanStepDeg: 12.0,
  anchorX: 0,
  centerY: 114
}
const WHEEL_CENTER_INDEX = 4
const WHEEL_SLOTS_PER_SECOND = 6 / DESKTOP_WHEEL.fanStepDeg
const INITIAL_CIPHERTEXT = 'x9fK2·a71Qe0·Zt4mR8·vB3n·L0wq7Y·e2Hs9c·Gk1pD·8uTz·Wm5r0·N7qa'
const CIPHER_GROUPS: readonly number[] = [5, 6, 6, 4, 6, 6, 5, 4, 5, 4]
const CIPHER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789'
const SKIPPED_AUTH_PILLS: readonly string[] = ['Sign up', 'Email', 'Password']

const FINDER_ROWS: readonly FinderRow[] = [
  { name: 'travel', meta: '3 items', kind: 'folder', active: true },
  { name: 'journal', meta: '412 items', kind: 'folder' },
  { name: 'Lisbon Notes.md', meta: '4 KB', kind: 'file' },
  { name: '.memry', meta: 'Local databases', kind: 'json' }
]

const SIDEBAR_ICON_PATHS: Record<'home' | FeatureModuleId, string> = {
  home: 'M3 11 12 4l9 7v9H3z',
  inbox: 'M3 13h5l1.5 3h5L16 13h5M5 5h14l2 8v6H3v-6z',
  journal: 'M4 5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2z',
  tasks:
    'M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zm1.5 8 2.5 2.5 4.5-5',
  calendar:
    'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 10h18M8 3v4M16 3v4',
  graph: 'M8 7.5l8 .5M7 8l1.5 7.5',
  canvas:
    'M4.5 4h5A1.5 1.5 0 0 1 11 5.5v4A1.5 1.5 0 0 1 9.5 11h-5A1.5 1.5 0 0 1 3 9.5v-4A1.5 1.5 0 0 1 4.5 4zm10 9h5a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1-1.5 1.5h-5a1.5 1.5 0 0 1-1.5-1.5v-4a1.5 1.5 0 0 1 1.5-1.5zM11 7.5h4.5v5.5'
}

function computeWheelSpoke(index: number, phase: number, config: WheelConfig) {
  const count = IMPORT_WHEEL_APPS.length
  const raw = (((index - WHEEL_CENTER_INDEX + phase) % count) + count) % count
  const offset = raw >= count / 2 ? raw - count : raw
  const arcRad = (offset * config.arcStepDeg * Math.PI) / 180
  const x = config.anchorX - config.radius * (1 - Math.cos(arcRad))
  const y = config.centerY + config.radius * Math.sin(arcRad)
  const opacity = Math.max(0, Math.min(1, 1.3 - Math.abs(offset) * 0.25))
  return {
    transform: `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) rotate(${(offset * config.fanStepDeg).toFixed(1)}deg)`,
    opacity
  }
}

function generateCiphertext(tick: number): string {
  let state = (tick * 2654435761 + 1013904223) >>> 0
  return CIPHER_GROUPS.map((len) => {
    let chunk = ''
    for (let i = 0; i < len; i += 1) {
      state = (state * 1664525 + 1013904223) >>> 0
      chunk += CIPHER_ALPHABET.charAt(state % CIPHER_ALPHABET.length)
    }
    return chunk
  }).join('·')
}

function createInitialModules(): Record<FeatureModuleId, boolean> {
  const initial: Record<FeatureModuleId, boolean> = {
    inbox: true,
    journal: true,
    tasks: true,
    calendar: false,
    graph: true,
    canvas: false
  }
  for (const mod of FEATURE_MODULES) initial[mod.id] = mod.defaultEnabled
  return initial
}

function formatDisabledFooter(disabledLabels: readonly string[]): readonly [string, string | null] {
  if (disabledLabels.length === 0) return ['All features on.', null]
  const phrases = disabledLabels.map((label, idx) =>
    idx === 0 ? `No ${label.toLowerCase()}` : `no ${label.toLowerCase()}`
  )
  if (disabledLabels.length === 2) return [`${phrases.join(', ')},`, 'no empty space.']
  return [`${phrases.join(', ')}, no empty space.`, null]
}

function SidebarModuleIcon({ id }: { id: 'home' | FeatureModuleId }) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d={SIDEBAR_ICON_PATHS[id]} />
      {id === 'graph' && (
        <>
          <circle cx="6" cy="6" r="2.5" />
          <circle cx="18" cy="8" r="2.5" />
          <circle cx="9" cy="18" r="2.5" />
        </>
      )}
    </svg>
  )
}

function BlueFolderGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0 text-[var(--v2-word-blue)]"
    >
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </svg>
  )
}

function WheelSpokes({
  config,
  variant,
  setSpokeRef
}: {
  config: WheelConfig
  variant: 'desktop' | 'mobile'
  setSpokeRef: (index: number, el: HTMLDivElement | null) => void
}) {
  const isDesktop = variant === 'desktop'
  return (
    <>
      {IMPORT_WHEEL_APPS.map((app, index) => {
        const initial = computeWheelSpoke(index, 0, config)
        return (
          <div
            key={app.id}
            ref={(el) => setSpokeRef(index, el)}
            style={{
              transform: initial.transform,
              opacity: initial.opacity,
              transformOrigin: '0% 0%'
            }}
            className={`absolute start-0 top-0 flex items-center will-change-transform ${isDesktop ? 'gap-5' : 'gap-3.5'}`}
          >
            <img
              src={app.logoSrc}
              alt=""
              width={isDesktop ? 30 : 26}
              height={isDesktop ? 30 : 26}
              className={`shrink-0 object-contain ${isDesktop ? 'size-[30px] rounded-[7px]' : 'size-[26px] rounded-[6px]'}`}
            />
            <span
              className={`whitespace-nowrap font-medium tracking-[-0.02em] text-[var(--v2-ink)] ${isDesktop ? 'text-[19px] leading-6' : 'text-[16px] leading-5'}`}
            >
              {app.name}
            </span>
          </div>
        )
      })}
    </>
  )
}

function ImportWheelTile() {
  const desktopSpokesRef = useRef<(HTMLDivElement | null)[]>([])
  const mobileSpokesRef = useRef<(HTMLDivElement | null)[]>([])
  const pausedRef = useRef(false)
  const phaseRef = useRef(0)

  useEffect(() => {
    if (prefersReducedLandingMotion()) return undefined
    let frameId = 0
    let lastTime = performance.now()

    const step = (now: number) => {
      const dtSec = Math.min((now - lastTime) / 1000, 0.1)
      lastTime = now
      if (!pausedRef.current) {
        phaseRef.current =
          (phaseRef.current + dtSec * WHEEL_SLOTS_PER_SECOND) % IMPORT_WHEEL_APPS.length
        for (let i = 0; i < IMPORT_WHEEL_APPS.length; i += 1) {
          const desktopEl = desktopSpokesRef.current[i]
          if (desktopEl) {
            const pos = computeWheelSpoke(i, phaseRef.current, DESKTOP_WHEEL)
            desktopEl.style.transform = pos.transform
            desktopEl.style.opacity = String(pos.opacity)
          }
          const mobileEl = mobileSpokesRef.current[i]
          if (mobileEl) {
            const pos = computeWheelSpoke(i, phaseRef.current, MOBILE_WHEEL)
            mobileEl.style.transform = pos.transform
            mobileEl.style.opacity = String(pos.opacity)
          }
        }
      }
      frameId = window.requestAnimationFrame(step)
    }

    frameId = window.requestAnimationFrame(step)
    return () => window.cancelAnimationFrame(frameId)
  }, [])

  return (
    <div
      data-tone="green"
      onPointerEnter={() => {
        pausedRef.current = true
      }}
      onPointerLeave={() => {
        pausedRef.current = false
      }}
      className="relative flex h-[520px] w-full max-w-[1080px] flex-col overflow-hidden rounded-[28px] bg-[var(--v2-tile)] lg:block lg:h-[380px]"
    >
      <div className="relative h-[260px] w-full shrink-0 overflow-hidden [mask-image:linear-gradient(transparent,#000_16%,#000_84%,transparent)] lg:hidden">
        <div className="absolute inset-y-0 start-[calc(50%-72px)]">
          <WheelSpokes
            config={MOBILE_WHEEL}
            variant="mobile"
            setSpokeRef={(i, el) => {
              mobileSpokesRef.current[i] = el
            }}
          />
        </div>
      </div>

      <div className="pointer-events-none absolute inset-0 hidden [mask-image:linear-gradient(transparent,#000_16%,#000_84%,transparent)] lg:block">
        <WheelSpokes
          config={DESKTOP_WHEEL}
          variant="desktop"
          setSpokeRef={(i, el) => {
            desktopSpokesRef.current[i] = el
          }}
        />
      </div>

      <div className="relative flex flex-1 flex-col items-center justify-center gap-2 px-7 pb-8 pt-2 text-center lg:absolute lg:end-[84px] lg:top-[108px] lg:w-[360px] lg:items-start lg:p-0 lg:text-start">
        <div className="text-[4.5rem] font-medium leading-[0.9] tracking-[-0.045em] text-[var(--v2-word-green)] tabular-nums sm:text-[6.5rem]">
          17
        </div>
        <div className="mt-1 text-[16px] font-medium tracking-[-0.01em] text-[var(--v2-ink)] sm:text-[19px]">
          apps and formats to import from
        </div>
        <p className="max-w-[300px] text-[14px] leading-[21px] text-[var(--v2-ink-soft)] lg:max-w-none lg:text-[15px] lg:leading-[22px]">
          Notes, tasks, journals and bookmarks keep their folders, tags and dates.
        </p>
      </div>
    </div>
  )
}

function CiphertextCardContent() {
  const [ciphertext, setCiphertext] = useState(INITIAL_CIPHERTEXT)

  useEffect(() => {
    if (prefersReducedLandingMotion()) return undefined
    let tick = 1
    const id = window.setInterval(() => {
      setCiphertext(generateCiphertext(tick))
      tick += 1
    }, 1000)
    return () => window.clearInterval(id)
  }, [])

  return (
    <div className="mt-6 flex min-h-0 flex-1 flex-col justify-end">
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <p className="v2-obj flex h-10 shrink-0 items-center gap-2 !rounded-[12px] px-3 text-[14px] font-medium whitespace-nowrap text-[var(--v2-ink)]">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="size-4 shrink-0 text-[var(--v2-word-orange)]"
            >
              <path d="M18 5a2 2 0 0 1 2 2v8.526a2 2 0 0 0 .212.897l1.068 2.127a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45l1.068-2.127A2 2 0 0 0 4 15.526V7a2 2 0 0 1 2-2z" />
              <path d="M20.054 15.987H3.946" />
            </svg>
            <span>Laptop</span>
          </p>
          <span
            aria-hidden="true"
            className="h-0 min-w-4 flex-1 border-t-[1.5px] border-dashed border-[color-mix(in_oklab,var(--v2-word-orange)_50%,transparent)]"
          />
          <p className="v2-obj flex h-10 shrink-0 items-center gap-2 !rounded-[12px] px-3 text-[14px] font-medium whitespace-nowrap text-[var(--v2-ink-faint)]">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="size-4 shrink-0"
            >
              <rect width="12" height="18" x="6" y="3" rx="2" />
              <path d="M12 18h.01" />
            </svg>
            <span>Phone</span>
          </p>
        </div>

        <div className="v2-obj flex flex-col gap-1.5 !rounded-[14px] p-3">
          <div className="flex items-center gap-1.5">
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="size-3.5 shrink-0 text-[var(--v2-word-orange)]"
            >
              <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
            <span className="text-[12px] font-medium leading-4 text-[var(--v2-ink-soft)]">
              What the server sees
            </span>
          </div>
          <div className="v2-font-mono break-words text-[11px] leading-4 text-[var(--v2-ink-faint)]">
            {ciphertext}
          </div>
        </div>

        <p className="flex items-center justify-center gap-1.5 text-[12.5px] text-[var(--v2-ink-faint)]">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="size-3.5 shrink-0"
          >
            <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
            <path d="m9 12 2 2 4-4" />
          </svg>
          <span>XChaCha20-Poly1305 · keys stay on your devices</span>
        </p>
      </div>
    </div>
  )
}

export function V2OwnSection() {
  const [enabledModules, setEnabledModules] =
    useState<Record<FeatureModuleId, boolean>>(createInitialModules)

  const toggleModule = (id: FeatureModuleId) => {
    setEnabledModules((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const activeModules = FEATURE_MODULES.filter((mod) => enabledModules[mod.id])
  const disabledLabels = FEATURE_MODULES.filter((mod) => !enabledModules[mod.id]).map(
    (mod) => mod.label
  )
  const [footerLine1, footerLine2] = formatDisabledFooter(disabledLabels)

  return (
    <RailChapter id="v2-own">
      <ChapterHeading line1="Bring everything." line2="Leave nothing behind." />
      <ImportWheelTile />

      <ChapterHeading
        line1="Your vault lives"
        line2="on your device."
        className="pt-20 sm:pt-28 lg:pt-32"
      />

      <div className="flex w-full max-w-[1080px] flex-col gap-4">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <BentoTile
            tone="blue"
            title="Files in a folder."
            description="Plain Markdown you can open in any editor, back up, or take with you."
          >
            <div className="mt-6 flex min-h-0 flex-1 flex-col justify-end">
              <div className="v2-obj overflow-hidden">
                <div className="relative flex h-10 items-center justify-center border-b border-[var(--v2-rule)] px-4 text-[13px] text-[var(--v2-ink-soft)]">
                  <span className="absolute start-3.5 flex gap-1.5" aria-hidden="true">
                    <span className="size-[10px] rounded-full bg-[color-mix(in_oklab,var(--v2-ink)_15%,transparent)]" />
                    <span className="size-[10px] rounded-full bg-[color-mix(in_oklab,var(--v2-ink)_15%,transparent)]" />
                    <span className="size-[10px] rounded-full bg-[color-mix(in_oklab,var(--v2-ink)_15%,transparent)]" />
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <BlueFolderGlyph size={14} />
                    <span>My Vault</span>
                  </span>
                </div>
                <ul className="p-1.5 text-[14px]">
                  {FINDER_ROWS.map((row) => (
                    <li
                      key={row.name}
                      className={`flex items-center gap-2.5 rounded-[8px] px-2.5 py-2 ${
                        row.active
                          ? 'bg-[color-mix(in_oklab,var(--v2-word-blue)_10%,transparent)]'
                          : ''
                      }`}
                    >
                      {row.kind === 'folder' ? (
                        <BlueFolderGlyph size={16} />
                      ) : row.kind === 'json' ? (
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.75"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                          className="size-4 shrink-0 text-[var(--v2-ink-faint)]"
                        >
                          <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
                          <path d="M14 2v5a1 1 0 0 0 1 1h5" />
                          <path d="M10 12a1 1 0 0 0-1 1v1a1 1 0 0 1-1 1 1 1 0 0 1 1 1v1a1 1 0 0 0 1 1" />
                          <path d="M14 18a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1 1 1 0 0 1-1-1v-1a1 1 0 0 0-1-1" />
                        </svg>
                      ) : (
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.75"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                          className="size-4 shrink-0 text-[var(--v2-ink-faint)]"
                        >
                          <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
                          <path d="M14 2v4a2 2 0 0 0 2 2h4" />
                          <path d="M10 9H8M16 13H8M16 17H8" />
                        </svg>
                      )}
                      <span className="truncate font-medium text-[var(--v2-ink)]">{row.name}</span>
                      <span className="ms-auto shrink-0 text-[13px] text-[var(--v2-ink-soft)]">
                        {row.meta}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </BentoTile>

          <BentoTile
            tone="orange"
            title="Encrypted before it leaves."
            description="The sync server stores ciphertext. It never sees a word you wrote."
          >
            <CiphertextCardContent />
          </BentoTile>

          <BentoTile
            tone="green"
            title="No account to start."
            description="The free app runs on your device. No email, no sign up."
          >
            <div className="mt-6 flex min-h-0 flex-1 flex-col justify-end">
              <div className="v2-obj p-4">
                <p className="flex items-center gap-1.5 text-[13px] text-[var(--v2-ink-soft)]">
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    className="size-3.5 shrink-0"
                  >
                    <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
                  </svg>
                  <span>Vault folder</span>
                </p>

                <p className="v2-font-mono mt-2 flex h-10 items-center justify-between gap-2 rounded-[10px] bg-[color-mix(in_oklab,var(--v2-ink)_5%,transparent)] px-3 text-[13px] tracking-[0.02em] text-[var(--v2-ink)] shadow-[inset_0_0_0_1.5px_var(--v2-green)]">
                  <span className="truncate">~/Documents/My Vault</span>
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--v2-green)] text-white">
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      className="size-3"
                    >
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  </span>
                </p>

                <p className="mt-3 flex flex-wrap gap-1.5">
                  {SKIPPED_AUTH_PILLS.map((pill) => (
                    <span key={pill} className="v2-pill !text-[var(--v2-ink-faint)]">
                      <span className="v2-strike">{pill}</span>
                    </span>
                  ))}
                </p>
              </div>
            </div>
          </BentoTile>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[714fr_348fr]">
          <BentoTile
            title="Turn off what you don’t use."
            description="No calendar habit? Switch it off and it leaves no gap behind."
            titleMaxWidthClass="lg:max-w-[620px]"
          >
            <div className="flex flex-col gap-3.5 sm:flex-row">
              <div className="v2-obj flex flex-1 flex-col px-4 pb-1.5 pt-3.5">
                <div className="v2-font-ui text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
                  Features
                </div>
                <div className="v2-font-ui pb-2 pt-0.5 text-[11px] leading-[14px] text-[var(--v2-ink-soft)]">
                  Turn parts of the app on or off
                </div>
                {FEATURE_MODULES.map((mod) => {
                  const isOn = enabledModules[mod.id]
                  return (
                    <div
                      key={mod.id}
                      className="flex h-11 shrink-0 items-center gap-[10px] border-t border-[var(--v2-rule)] px-1"
                    >
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span
                          className={`v2-font-ui text-[13px] font-medium leading-4 ${isOn ? 'text-[var(--v2-ink)]' : 'text-[var(--v2-ink-faint)]'}`}
                        >
                          {mod.label}
                        </span>
                        <span className="v2-font-ui hidden text-[11px] leading-[14px] text-[var(--v2-ink-soft)] lg:block">
                          {mod.description}
                        </span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={isOn}
                        aria-label={`Toggle ${mod.label}`}
                        onClick={() => toggleModule(mod.id)}
                        className={`flex h-[19px] w-8 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-1 ${
                          isOn
                            ? 'justify-end bg-[var(--v2-green)]'
                            : 'justify-start bg-[var(--v2-rule-strong)]'
                        }`}
                      >
                        <span className="h-[15px] w-[15px] shrink-0 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.2)]" />
                      </button>
                    </div>
                  )
                })}
              </div>

              <div className="flex w-full shrink-0 flex-col gap-0.5 rounded-[18px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-2.5 py-3.5 sm:w-[190px]">
                <div className="v2-font-ui px-2 pb-1.5 text-[11px] leading-[14px] text-[var(--v2-ink-faint)]">
                  Your sidebar
                </div>
                <div className="flex h-7 shrink-0 items-center gap-2 px-2 text-[var(--v2-ink-soft)]">
                  <SidebarModuleIcon id="home" />
                  <span className="v2-font-ui text-[12px] leading-4 text-[var(--v2-ink)]">
                    Home
                  </span>
                </div>
                {activeModules.map((mod) => (
                  <div
                    key={mod.id}
                    className="flex h-7 shrink-0 items-center gap-2 px-2 text-[var(--v2-ink-soft)]"
                  >
                    <SidebarModuleIcon id={mod.id} />
                    <span className="v2-font-ui text-[12px] leading-4 text-[var(--v2-ink)]">
                      {mod.label}
                    </span>
                  </div>
                ))}
                <div className="v2-font-ui flex flex-col gap-0.5 px-2 pt-[10px] text-[11px] leading-[14px] text-[var(--v2-ink-faint)]">
                  <span>{footerLine1}</span>
                  {footerLine2 && <span>{footerLine2}</span>}
                </div>
              </div>
            </div>
          </BentoTile>

          <BentoTile
            tone="orange"
            title="Works offline."
            description="On a plane, in a tunnel, in a cabin. Changes sync when you’re back."
          >
            <div className="flex flex-col gap-2.5">
              <div className="v2-obj flex items-center gap-3 !rounded-[16px] p-3.5">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-[color-mix(in_oklab,var(--v2-ink)_6%,transparent)] text-[var(--v2-ink)]">
                  <svg
                    width="17"
                    height="17"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z" />
                  </svg>
                </div>
                <div className="flex flex-1 flex-col">
                  <span className="v2-font-ui text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
                    Offline
                  </span>
                  <span className="v2-font-ui text-[11.5px] leading-4 text-[var(--v2-ink-soft)]">
                    Everything still opens and saves
                  </span>
                </div>
              </div>

              <div className="v2-obj flex items-center gap-3 !rounded-[16px] p-3.5">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-[color-mix(in_oklab,var(--v2-word-orange)_14%,transparent)] text-[var(--v2-word-orange)]">
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5" />
                  </svg>
                </div>
                <div className="flex flex-1 flex-col">
                  <span className="v2-font-ui text-[13px] font-semibold leading-4 text-[var(--v2-ink)]">
                    14 changes waiting
                  </span>
                  <span className="v2-font-ui text-[11.5px] leading-4 text-[var(--v2-ink-soft)]">
                    Merged in when you reconnect
                  </span>
                </div>
              </div>
            </div>
          </BentoTile>
        </div>
      </div>
    </RailChapter>
  )
}
