import './hero.css'

import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref
} from 'react'
import { Link } from 'react-router'
import { trackLandingEvent } from '@/lib/analytics'
import { platformForOS, useDetectedOS } from '@/lib/download'
import { cssVars } from '@/lib/utils'
import { OSBrandGlyph } from '../components/V2DownloadSplitButton'
import { primaryDownloadForOS } from '../data/download-options'
import { useV2ReducedMotion } from '../reduced-motion'
import type { DemoSceneId, V2Theme } from '../types'
import { DAY_END, DAY_START, NIGHTFALL } from './day-light'
import { DESK_DAY, isDark, PACE, POCKET_DAY, shotOf, stopAt } from './day-stops'
import duo from './geometry/duo.json'
import pocket from './geometry/pocket.json'
import portrait from './geometry/portrait.json'
import {
  buildRoomScene,
  type RoomControls,
  type RoomFraming,
  type RoomGeometry
} from './room-scene'
import type { Stage } from './stage'
import { StageCanvas } from './StageCanvas'
import { useFraming } from './use-framing'
import { ZoomView } from './ZoomView'

/** The hero's side margin. The nav starts out on it too, so the wordmark sits over the headline. */
export const HERO_EDGE = 'clamp(2rem, 3.4vw, 6rem)'

const GEOMETRY: Readonly<Record<RoomFraming, RoomGeometry>> = { duo, portrait, pocket }

const leftOf = (quad: readonly (readonly number[])[]) => Math.min(...quad.map(([x]) => x))

/** Where things are in each render. `hero.css` picks a framing and does the layout. */
const PLATES = cssVars({
  '--edge': HERO_EDGE,
  '--duo-aspect': duo.aspect,
  '--duo-ledge': duo.ledge,
  '--duo-screen': leftOf(duo.window),
  '--duo-phone': leftOf(duo.phone),
  '--portrait-aspect': portrait.aspect,
  '--portrait-ledge': portrait.ledge,
  '--pocket-aspect': pocket.aspect,
  '--pocket-ledge': pocket.ledge
})

/** What the still picture shows when there is no WebGL to move the sun. */
const STILL_HOUR: Readonly<Record<V2Theme, number>> = { light: 13.95, dark: 20.6 }

let visitHour: number | null = null

/** The visitor's own clock, read once so the light does not jump between renders. */
function readVisitHour(): number {
  if (visitHour === null) {
    const now = new Date()
    visitHour = now.getHours() + now.getMinutes() / 60
  }
  return visitHour
}

const subscribeNever = () => () => {}

/** Their hour, kept on the side of dusk that matches the page theme. */
function arrivalHour(theme: V2Theme, clock: number): number {
  if (theme === 'dark') return clock > NIGHTFALL + 0.6 ? Math.min(clock, DAY_END - 0.3) : 20.6
  return Math.min(Math.max(clock, 7.4), 18.3)
}

function clockText(hour: number): string {
  const minutes = Math.round(hour * 60)
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

const alongDay = (hour: number) =>
  `${(((hour - DAY_START) / (DAY_END - DAY_START)) * 100).toFixed(2)}%`

/** For the rest of the page: move the day to the hour that shows a view. */
export interface V2HeroHandle {
  show: (scene: DemoSceneId) => void
}

/**
 * A quiet room through one day. The sun crosses it, and the app on the screen and the iPhone
 * beside it turn to what people open at that hour.
 */
export function V2Hero({ theme, ref }: { theme: V2Theme; ref?: Ref<V2HeroHandle> }) {
  const controls = useRef<RoomControls | null>(null)
  const knobRef = useRef<HTMLDivElement>(null)
  const clockRef = useRef<HTMLSpanElement>(null)
  const still = useV2ReducedMotion()
  const framing = useFraming()
  const os = useDetectedOS()
  // Null on the server and while its markup is adopted: only the browser knows the hour, the
  // theme and the screen, and a scene built before that would load the wrong room.
  const clock = useSyncExternalStore(subscribeNever, readVisitHour, () => null)
  const [chosen, setChosen] = useState<{ hour: number; pace: number } | null>(null)
  const [litFor, setLitFor] = useState(theme)
  const [failed, setFailed] = useState(false)

  const geometry = GEOMETRY[framing]
  const stops = framing === 'pocket' ? POCKET_DAY : DESK_DAY
  const primary = primaryDownloadForOS(os)

  // Changing the theme takes the sun with it, whatever hour was chosen before.
  if (litFor !== theme) {
    setLitFor(theme)
    setChosen(null)
  }
  const arrival = clock === null ? STILL_HOUR.light : arrivalHour(theme, clock)
  const hour = failed ? STILL_HOUR[theme] : (chosen?.hour ?? arrival)
  const pace = chosen?.pace ?? PACE.arrive
  const active = stopAt(stops, hour)
  const dark = isDark(hour)
  const daybreak = theme === 'dark' ? 16.5 : DAY_START
  const goTo = (next: number, nextPace: number) => setChosen({ hour: next, pace: nextPace })

  useEffect(() => controls.current?.travel(hour, pace), [hour, pace])

  useImperativeHandle(ref, () => ({
    show: (scene) => {
      const stop = stops.find((candidate) => candidate.id === scene)
      if (stop) goTo(stop.hour, PACE.name)
    }
  }))

  const build = (stage: Stage) => {
    const scene = buildRoomScene(
      stage,
      geometry,
      framing,
      stops,
      { hour: daybreak, target: hour, still },
      (now) => {
        knobRef.current?.style.setProperty('--at', alongDay(now))
        if (clockRef.current) clockRef.current.textContent = clockText(now)
      }
    )
    controls.current = scene.controls
    return scene
  }

  return (
    <section
      aria-label="memrynote through one day"
      data-night={clock === null ? undefined : dark}
      className="hero-room"
      style={PLATES}
    >
      {clock !== null && !failed && (
        <StageCanvas key={`${framing}-${still}`} build={build} onFail={() => setFailed(true)} />
      )}
      {failed && <div aria-hidden="true" className="hero-plate hero-still" />}

      <div className="hero-copy">
        <h1 className="hero-title">
          <span className="hero-line">
            <span>One quiet place</span>
          </span>{' '}
          <span className="hero-line">
            <span>for the whole day.</span>
          </span>
        </h1>
        <p className="hero-text hero-rise">
          Journal in the morning, tasks at noon, the note you remember at night. memrynote keeps
          them together and private
          <span className="hero-desk-only">, at your desk and in your pocket</span>.
        </p>
        <div className="hero-action hero-rise">
          <Link
            to={primary.to}
            onClick={() => {
              const platform = platformForOS(os)
              trackLandingEvent(
                platform ? 'landing_download_click' : 'landing_nav_click',
                `download:${platform ?? os ?? 'all'}:v2-hero`
              )
            }}
            className="v2-btn v2-btn-primary"
          >
            <OSBrandGlyph kind={primary.logo} />
            <span>{primary.label}</span>
          </Link>
          <span className="hero-note">Free on your device. iOS in beta.</span>
        </div>
      </div>

      {!failed && (
        <div className="hero-day">
          <div
            ref={knobRef}
            className="hero-day-bar"
            style={cssVars({ '--at': alongDay(daybreak) })}
          >
            <span aria-hidden="true" className="hero-day-track" />
            <span aria-hidden="true" className="hero-day-knob">
              <span ref={clockRef} className="hero-day-clock">
                {clockText(daybreak)}
              </span>
            </span>
            <input
              type="range"
              aria-label="Time of day"
              aria-valuetext={`${clockText(hour)}, ${active.view.label}`}
              min={DAY_START}
              max={DAY_END}
              step={0.05}
              value={hour}
              onChange={(event) => goTo(event.currentTarget.valueAsNumber, PACE.drag)}
            />
          </div>
          <div className="relative h-7">
            {stops.map((stop) => (
              <button
                key={stop.id}
                type="button"
                aria-pressed={stop === active}
                onClick={() => goTo(stop.hour, PACE.name)}
                style={{ insetInlineStart: alongDay(stop.hour) }}
                className="hero-day-stop"
              >
                {stop.view.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {clock !== null && (
        <div className="hero-plate pointer-events-none">
          <ZoomView
            quad={geometry.window}
            src={shotOf(active.view, dark)}
            alt={active.view.alt}
            label={active.view.label}
            device={framing === 'pocket' ? 'phone' : 'desktop'}
          />
          {geometry.phone && active.phone && (
            <ZoomView
              quad={geometry.phone}
              src={shotOf(active.phone, dark)}
              alt={active.phone.alt}
              label={active.phone.label}
              device="phone"
            />
          )}
        </div>
      )}
      <p className="sr-only" aria-live="polite">
        {active.view.alt}
      </p>
    </section>
  )
}
