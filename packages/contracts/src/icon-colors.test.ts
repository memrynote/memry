import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ICON_COLOR,
  ICON_COLOR_IDS,
  ICON_COLOR_ROWS,
  ICON_COLORS,
  getIconColorCss,
  getIconSwatchCss,
  isIconColorId,
  normalizeIconColor,
  resolveIconColor
} from './icon-colors'

type Rgb = [number, number, number]

function hexToRgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function linearChannel(c: number): number {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b)
}

function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(hexToRgb(a))
  const lb = relativeLuminance(hexToRgb(b))
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

describe('icon-colors', () => {
  it('defines a 3x6 grid of 18 unique icon color ids', () => {
    expect(ICON_COLOR_ROWS).toHaveLength(3)
    for (const row of ICON_COLOR_ROWS) {
      expect(row).toHaveLength(6)
    }

    const flattened = ICON_COLOR_ROWS.flat()
    expect(flattened).toEqual([...ICON_COLOR_IDS])
    expect(new Set(ICON_COLOR_IDS).size).toBe(18)
    expect(Object.keys(ICON_COLORS)).toEqual([...ICON_COLOR_IDS])
  })

  it('meets WCAG AA >= 4.5:1 contrast for every light and dark fg/bg and swatch check pair', () => {
    const hexPattern = /^#[0-9A-F]{6}$/i
    for (const id of ICON_COLOR_IDS) {
      const config = ICON_COLORS[id]
      expect(config.id).toBe(id)

      for (const theme of ['light', 'dark'] as const) {
        const tone = config[theme]
        for (const hex of [
          tone.bg,
          tone.border,
          tone.fg,
          tone.swatchBg,
          tone.swatchBorder,
          tone.swatchCheck
        ]) {
          expect(hex, `${id}.${theme} hex ${hex}`).toMatch(hexPattern)
        }

        expect(
          contrastRatio(tone.fg, tone.bg),
          `${id}.${theme} fg (${tone.fg}) on bg (${tone.bg})`
        ).toBeGreaterThanOrEqual(4.5)

        expect(
          contrastRatio(tone.swatchCheck, tone.swatchBg),
          `${id}.${theme} swatchCheck (${tone.swatchCheck}) on swatchBg (${tone.swatchBg})`
        ).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('validates and normalizes color ids with default collapsing to null', () => {
    expect(isIconColorId('default')).toBe(true)
    expect(isIconColorId('orange')).toBe(true)
    expect(isIconColorId('future-color')).toBe(false)
    expect(isIconColorId(null)).toBe(false)
    expect(isIconColorId(42)).toBe(false)

    expect(normalizeIconColor(null)).toBeNull()
    expect(normalizeIconColor(undefined)).toBeNull()
    expect(normalizeIconColor('')).toBeNull()
    expect(normalizeIconColor(DEFAULT_ICON_COLOR)).toBeNull()
    expect(normalizeIconColor('unknown-color')).toBeNull()
    expect(normalizeIconColor('orange')).toBe('orange')
    expect(normalizeIconColor('teal')).toBe('teal')
  })

  it('resolves unknown or null colors to the default gray palette entry', () => {
    expect(resolveIconColor(null)).toBe(ICON_COLORS.default)
    expect(resolveIconColor(undefined)).toBe(ICON_COLORS.default)
    expect(resolveIconColor('default')).toBe(ICON_COLORS.default)
    expect(resolveIconColor('future-hue')).toBe(ICON_COLORS.default)
    expect(resolveIconColor('coral')).toBe(ICON_COLORS.coral)
  })

  it('formats theme-aware light-dark CSS values for badges and swatches', () => {
    expect(getIconColorCss(null)).toEqual({
      backgroundColor: `light-dark(${ICON_COLORS.default.light.bg}, ${ICON_COLORS.default.dark.bg})`,
      borderColor: `light-dark(${ICON_COLORS.default.light.border}, ${ICON_COLORS.default.dark.border})`,
      color: `light-dark(${ICON_COLORS.default.light.fg}, ${ICON_COLORS.default.dark.fg})`
    })

    expect(getIconColorCss('orange')).toEqual({
      backgroundColor: `light-dark(${ICON_COLORS.orange.light.bg}, ${ICON_COLORS.orange.dark.bg})`,
      borderColor: `light-dark(${ICON_COLORS.orange.light.border}, ${ICON_COLORS.orange.dark.border})`,
      color: `light-dark(${ICON_COLORS.orange.light.fg}, ${ICON_COLORS.orange.dark.fg})`
    })

    expect(getIconSwatchCss('indigo')).toEqual({
      backgroundColor: `light-dark(${ICON_COLORS.indigo.light.swatchBg}, ${ICON_COLORS.indigo.dark.swatchBg})`,
      borderColor: `light-dark(${ICON_COLORS.indigo.light.swatchBorder}, ${ICON_COLORS.indigo.dark.swatchBorder})`,
      color: `light-dark(${ICON_COLORS.indigo.light.swatchCheck}, ${ICON_COLORS.indigo.dark.swatchCheck})`
    })
  })
})
