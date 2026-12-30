export type Rgb = [number, number, number]

export const DAY_START = 6.5
export const DAY_END = 21.6
/** Past this hour the lamp is on, the text turns light and the app shows its dark theme. */
export const NIGHTFALL = 19.3

export interface DayLight {
  readonly sky: Rgb
  readonly sun: Rgb
  readonly lamp: Rgb
  readonly glow: Rgb
  readonly night: number
}

type Key = readonly [hour: number, r: number, g: number, b: number]

const SKY: readonly Key[] = [
  [6.5, 0.46, 0.46, 0.53],
  [8, 0.86, 0.845, 0.84],
  [12, 0.9, 0.885, 0.87],
  [16, 0.82, 0.8, 0.78],
  [18, 0.62, 0.575, 0.57],
  [19.3, 0.24, 0.215, 0.27],
  [20.4, 0.034, 0.036, 0.05],
  [21.6, 0.026, 0.028, 0.041]
]

const SUN: readonly Key[] = [
  [6.5, 0.5, 0.26, 0.15],
  [7.6, 1.0, 0.72, 0.48],
  [10, 1.16, 0.95, 0.73],
  [13, 1.16, 1.0, 0.82],
  [16, 1.2, 0.93, 0.64],
  [18.2, 1.16, 0.66, 0.34],
  [18.9, 0.7, 0.28, 0.12],
  [19.5, 0, 0, 0]
]

function between(keys: readonly Key[], hour: number): Rgb {
  const next = keys.findIndex((key) => key[0] > hour)
  if (next === 0) return [keys[0][1], keys[0][2], keys[0][3]]
  const last = keys[keys.length - 1]
  if (next === -1) return [last[1], last[2], last[3]]
  const from = keys[next - 1]
  const to = keys[next]
  const t = (hour - from[0]) / (to[0] - from[0])
  return [
    from[1] + (to[1] - from[1]) * t,
    from[2] + (to[2] - from[2]) * t,
    from[3] + (to[3] - from[3]) * t
  ]
}

function ramp(from: number, to: number, value: number): number {
  const t = Math.min(Math.max((value - from) / (to - from), 0), 1)
  return t * t * (3 - 2 * t)
}

/** The colour of every light in the room at an hour of the day. */
export function dayLight(hour: number): DayLight {
  const lamp = ramp(18.7, 20.1, hour)
  const night = ramp(19, 20.2, hour)
  return {
    sky: between(SKY, hour),
    sun: between(SUN, hour),
    lamp: [1.9 * lamp, 1.04 * lamp, 0.47 * lamp],
    glow: [0.05 * night, 0.045 * night, 0.042 * night],
    night
  }
}
