import type { Texture } from 'ogl'
import { dayLight } from './day-light'
import { isDark, PACE, shotOf, stopAt, type DayStop } from './day-stops'
import { quadToUnit } from './homography'
import { approach, fullscreenPass, loadTexture, type Stage, type StageScene } from './stage'

const ASSETS = '/hero-v2/room'

const FRAGMENT = `
  uniform vec4 uPlate;
  uniform sampler2D tAlbedo, tSky, tLamp, tScreen, tGlass, tSunA, tSunB;
  uniform sampler2D tFrom, tTo, tPhoneFrom, tPhoneTo;
  uniform vec4 uScales;      // sky, sun, lamp, screen
  uniform vec3 uSky, uSun, uLamp, uGlow;
  uniform vec4 uGrid;        // columns, rows, frame count, texel guard
  uniform vec2 uTexel;
  uniform mat3 uWindow, uPhone;
  uniform float uFrame, uSeconds, uReveal, uFade, uNight;
  uniform bool uPocket;         // the main screen is itself a phone

  float sunTile(float index, vec2 p) {
    float perSheet = uGrid.x * uGrid.y;
    float at = mod(index, perSheet);
    vec2 cell = vec2(mod(at, uGrid.x), floor(at / uGrid.x));
    vec2 inside = clamp(p, uTexel, 1.0 - uTexel);
    vec2 uv = (cell + inside) / uGrid.xy;
    return toLinear(index < perSheet ? texture(tSunA, uv).r : texture(tSunB, uv).r);
  }

  float sunlight(vec2 p) {
    float lower = floor(uFrame);
    float upper = min(lower + 1.0, uGrid.z - 1.0);
    return mix(sunTile(lower, p), sunTile(upper, p), smoothstep(0.0, 1.0, uFrame - lower)) * uScales.y;
  }

  // Highlights roll off like film instead of clipping.
  vec3 shoulder(vec3 c) {
    vec3 over = max(c - 0.72, 0.0);
    return min(c, 0.72) + 0.28 * (1.0 - exp(-over / 0.28));
  }

  vec2 onGlass(mat3 corners, vec2 p) {
    vec3 w = corners * vec3(p, 1.0);
    return w.xy / w.z;
  }

  // One app view turning into the next, from the left edge across.
  vec3 view(sampler2D from, sampler2D to, vec2 uv) {
    float edge = uv.x * 0.86 + uv.y * 0.14;
    float seen = 1.0 - smoothstep(uReveal * 1.35 - 0.35, uReveal * 1.35, edge);
    return mix(toLinear(texture(from, uv).rgb), toLinear(texture(to, uv).rgb), seen);
  }

  // A screen reads like paper by day: the sun falls across it. At night it holds its own.
  vec3 screen(vec3 ui, vec3 light, float lamp) {
    vec3 day = ui * mix(vec3(0.90), min(light * 0.92, vec3(1.2)), 0.34);
    return mix(day, ui * 0.92 + vec3(1.0, 0.55, 0.25) * lamp * 0.012, uNight);
  }

  // The camera cutout, which a screenshot leaves out. uv is the phone's glass.
  float island(vec2 uv) {
    vec2 d = abs((uv - vec2(0.5, 0.0358)) * vec2(1.0, 2.175)) - vec2(0.143, 0.032) + 0.032;
    float edge = length(max(d, 0.0)) - 0.032;
    return 1.0 - smoothstep(0.0, fwidth(edge) * 1.2, edge);
  }

  void main() {
    vec2 p = clamp((vUv - uPlate.xy) / uPlate.zw, 0.0, 1.0);

    // A breeze: the light wanders by a hair, more where it lands far from the glass.
    float t = uSeconds * 0.55;
    vec2 breeze = vec2(
      sin(t + p.y * 9.0) + sin(t * 1.7 + p.x * 13.0 + 1.3),
      cos(t * 0.8 + p.x * 11.0) + sin(t * 1.3 + p.y * 17.0)
    ) * 0.0011;

    vec3 albedo = toLinear(texture(tAlbedo, p).rgb);
    float sky = toLinear(texture(tSky, p).r) * uScales.x;
    float lamp = toLinear(texture(tLamp, p).r) * uScales.z;
    float glow = toLinear(texture(tScreen, p).r) * uScales.w;
    float sun = sunlight(p + breeze);

    vec3 light = sky * uSky + sun * uSun + lamp * uLamp + glow * uGlow;
    vec3 color = albedo * light;

    // Red is the main screen, green the phone in front of it.
    vec2 glass = texture(tGlass, p).rg;
    if (glass.r > 0.0) {
      vec2 uv = onGlass(uWindow, p);
      vec3 ui = view(tFrom, tTo, uv);
      if (uPocket) ui *= 1.0 - island(uv);
      color = mix(color, screen(ui, light, lamp), glass.r);
    }
    if (glass.g > 0.0) {
      vec2 uv = onGlass(uPhone, p);
      vec3 ui = view(tPhoneFrom, tPhoneTo, uv) * (1.0 - island(uv));
      color = mix(color, screen(ui, light, lamp), glass.g);
    }

    color = shoulder(color);
    float grain = hash(gl_FragCoord.xy + fract(uSeconds) * 61.0) - 0.5;
    outColor = vec4(dither(toDisplay(color)) + grain * 0.012, 1.0) * uFade;
  }
`

export interface RoomGeometry {
  readonly aspect: number
  readonly window: number[][]
  readonly phone?: number[][]
  readonly scales: Readonly<Record<'sky' | 'lamp' | 'screen' | 'sun', number>>
  readonly tile: number[]
  readonly grid: number[]
  readonly frames: number
  readonly hours: number[]
  readonly ledge: number
}

/**
 * `duo` is the desk: the app on a big screen, an iPhone leaning on it. `portrait` is the big screen
 * alone, for tablets held upright. `pocket` is the iPhone alone, for phones.
 */
export type RoomFraming = 'duo' | 'portrait' | 'pocket'

export interface RoomControls {
  /** Move the sun over some seconds, or let it follow the hand when that is zero. */
  travel: (hour: number, seconds: number) => void
}

export function buildRoomScene(
  stage: Stage,
  geometry: RoomGeometry,
  framing: RoomFraming,
  stops: readonly DayStop[],
  start: { hour: number; target: number; still: boolean },
  onHour: (hour: number) => void
): StageScene & { controls: RoomControls } {
  const { scales, grid, frames, hours, tile } = geometry
  const uniforms = {
    uPlate: { value: [0, 0, 1, 1] },
    tAlbedo: { value: null as Texture | null },
    tSky: { value: null as Texture | null },
    tLamp: { value: null as Texture | null },
    tScreen: { value: null as Texture | null },
    tGlass: { value: null as Texture | null },
    tSunA: { value: null as Texture | null },
    tSunB: { value: null as Texture | null },
    tFrom: { value: null as Texture | null },
    tTo: { value: null as Texture | null },
    tPhoneFrom: { value: null as Texture | null },
    tPhoneTo: { value: null as Texture | null },
    uScales: { value: [scales.sky, scales.sun, scales.lamp, scales.screen] },
    uSky: { value: [0, 0, 0] },
    uSun: { value: [0, 0, 0] },
    uLamp: { value: [0, 0, 0] },
    uGlow: { value: [0, 0, 0] },
    uGrid: { value: [grid[0], grid[1], frames, 0] },
    uTexel: { value: [1.5 / tile[0], 1.5 / tile[1]] },
    uWindow: { value: quadToUnit(geometry.window) },
    uPhone: { value: quadToUnit(geometry.phone ?? geometry.window) },
    uPocket: { value: framing === 'pocket' },
    uFrame: { value: 0 },
    uSeconds: { value: 0 },
    uReveal: { value: 1 },
    uFade: { value: start.still ? 1 : 0 },
    uNight: { value: 0 }
  }
  const pass = fullscreenPass(stage, FRAGMENT, uniforms)
  const views = new Map<string, Promise<Texture>>()
  let disposed = false
  let ready = false
  let hour = start.still ? start.target : start.hour
  let trip = { from: start.hour, to: start.target, seconds: PACE.arrive, spent: 0 }
  let shown: DayStop | null = null
  let shownDark = false

  const view = (src: string) => {
    const known = views.get(src)
    if (known) return known
    const loading = loadTexture(stage, src, { mipmaps: true })
    views.set(src, loading)
    return loading
  }

  /** Both screens of a stop, so they always turn over in the same frame. */
  const screensAt = (stop: DayStop, dark: boolean) => {
    const main = view(shotOf(stop.view, dark))
    return Promise.all([main, geometry.phone && stop.phone ? view(shotOf(stop.phone, dark)) : main])
  }

  const present = (stop: DayStop, dark: boolean) => {
    if (stop === shown && dark === shownDark) return
    shown = stop
    shownDark = dark
    void screensAt(stop, dark).then(([main, phone]) => {
      if (disposed || shown !== stop || shownDark !== dark) return
      if (uniforms.uReveal.value > 0.5) {
        uniforms.tFrom.value = uniforms.tTo.value
        uniforms.tPhoneFrom.value = uniforms.tPhoneTo.value
      }
      uniforms.tFrom.value ??= main
      uniforms.tPhoneFrom.value ??= phone
      uniforms.tTo.value = main
      uniforms.tPhoneTo.value = phone
      uniforms.uReveal.value = start.still ? 1 : 0
      stage.wake()
    })
  }

  const gray = ['sky', 'lamp', 'screen', 'sun-0', 'sun-1'].map((name) =>
    loadTexture(stage, `${ASSETS}/${framing}-${name}.webp`, { gray: true })
  )
  void Promise.all([
    loadTexture(stage, `${ASSETS}/${framing}-albedo.webp`),
    // One view needs one channel. Loaded in colour, a grey matte would claim a phone as well.
    loadTexture(stage, `${ASSETS}/${framing}-glass.webp`, { gray: !geometry.phone }),
    Promise.all(gray),
    screensAt(stopAt(stops, hour), isDark(hour))
  ])
    .then(([albedo, glass, passes, [main, phone]]) => {
      if (disposed) return
      uniforms.tAlbedo.value = albedo
      uniforms.tGlass.value = glass
      ;[
        uniforms.tSky.value,
        uniforms.tLamp.value,
        uniforms.tScreen.value,
        uniforms.tSunA.value,
        uniforms.tSunB.value
      ] = passes
      shown = stopAt(stops, hour)
      shownDark = isDark(hour)
      uniforms.tFrom.value = main
      uniforms.tTo.value = main
      uniforms.tPhoneFrom.value = phone
      uniforms.tPhoneTo.value = phone
      ready = true
      stage.wake()
      // The arrival crosses these; have them decoded before the sun gets there.
      for (const stop of stops) {
        if (stop.hour > hour && stop.hour < trip.to + 1) void screensAt(stop, isDark(stop.hour))
      }
    })
    .catch((error: unknown) => {
      console.warn('[hero] room assets failed to load', error)
    })

  return {
    controls: {
      travel: (next, seconds) => {
        if (next === trip.to) return
        trip = { from: hour, to: next, seconds, spent: 0 }
        stage.wake()
      }
    },
    resize: ({ width, height }) => {
      // Fills the box from the ledge up, as `.hero-plate` does for the elements on top of it.
      const across = Math.max(1, (height * geometry.aspect) / width)
      const down = (across * width) / geometry.aspect / height
      uniforms.uPlate.value = [(1 - across) / 2, 1 - down, across, down]
    },
    frame: (seconds, delta) => {
      if (!ready) return false
      const ease = (from: number, to: number, speed: number) =>
        start.still ? to : approach(from, to, speed, delta)
      if (start.still) hour = trip.to
      else if (trip.seconds === 0) hour = approach(hour, trip.to, 9, delta)
      else {
        trip.spent = Math.min(trip.spent + delta / trip.seconds, 1)
        const t = trip.spent
        hour = trip.from + (trip.to - trip.from) * t * t * t * (t * (6 * t - 15) + 10)
      }
      // The app keeps up with the day, so crossing it shows every view on the way.
      present(stopAt(stops, hour), isDark(hour))
      uniforms.uFade.value = ease(uniforms.uFade.value, 1, 3)
      uniforms.uReveal.value = ease(uniforms.uReveal.value, 1, 4.4)
      uniforms.uSeconds.value = start.still ? 0 : seconds

      const light = dayLight(hour)
      uniforms.uSky.value = light.sky
      uniforms.uSun.value = light.sun
      uniforms.uLamp.value = light.lamp
      uniforms.uGlow.value = light.glow
      uniforms.uNight.value = light.night
      const along = (hour - hours[0]) / (hours[1] - hours[0])
      uniforms.uFrame.value = Math.min(Math.max(along, 0), 1) * (frames - 1)
      onHour(hour)

      stage.renderer.render({ scene: pass })
      return !start.still
    },
    dispose: () => {
      disposed = true
    }
  }
}
