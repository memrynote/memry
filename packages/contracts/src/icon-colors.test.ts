import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ICON_COLOR,
  ICON_COLORS,
  ICON_COLOR_IDS,
  ICON_COLOR_ROWS,
  getIconColorCss,
  getIconSwatchCss,
  isIconColorId,
  normalizeIconColor,
  resolveIconColor
} from './icon-colors'

function hexChannels(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexChannels(hex).map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

describe('icon-colors palette', () => {
  it('defines 18 unique colors arranged in 3 rows of 6', () => {
    expect(ICON_COLOR_IDS).toHaveLength(18)
    expect(ICON_COLOR_ROWS).toHaveLength(3)
    for (const row of ICON_COLOR_ROWS) {
      expect(row).toHaveLength(6)
    }
    expect(ICON_COLOR_ROWS.flat()).toEqual([...ICON_COLOR_IDS])
    expect(new Set(ICON_COLOR_IDS).size).toBe(18)
  })

  it.each(ICON_COLOR_IDS)(
    'clears WCAG AA (>= 4.5:1) for %s foreground on background in both light and dark themes',
    (id) => {
      const config = ICON_COLORS[id]
      expect(config.id).toBe(id)
      const lightContrast = contrastRatio(config.light.fg, config.light.bg)
      const darkContrast = contrastRatio(config.dark.fg, config.dark.bg)
      expect(lightContrast, `${id} light contrast`).toBeGreaterThanOrEqual(4.5)
      expect(darkContrast, `${id} dark contrast`).toBeGreaterThanOrEqual(4.5)
    }
  )

  it.each(ICON_COLOR_IDS)(
    'clears WCAG AA (>= 4.5:1) for %s swatch check mark on swatch background in both themes',
    (id) => {
      const config = ICON_COLORS[id]
      expect(contrastRatio(config.light.swatchCheck, config.light.swatchBg)).toBeGreaterThanOrEqual(
        4.5
      )
      expect(contrastRatio(config.dark.swatchCheck, config.dark.swatchBg)).toBeGreaterThanOrEqual(
        4.5
      )
    }
  )
})

describe('icon-colors helpers', () => {
  it('validates known icon color ids', () => {
    expect(isIconColorId('default')).toBe(true)
    expect(isIconColorId('orange')).toBe(true)
    expect(isIconColorId('unknown')).toBe(false)
    expect(isIconColorId('')).toBe(false)
    expect(isIconColorId(null)).toBe(false)
    expect(isIconColorId(42)).toBe(false)
  })

  it('normalizes default, empty, nullish, and unknown values to null', () => {
    expect(normalizeIconColor(null)).toBeNull()
    expect(normalizeIconColor(undefined)).toBeNull()
    expect(normalizeIconColor('')).toBeNull()
    expect(normalizeIconColor(DEFAULT_ICON_COLOR)).toBeNull()
    expect(normalizeIconColor('future-color')).toBeNull()
    expect(normalizeIconColor('coral')).toBe('coral')
    expect(normalizeIconColor('teal')).toBe('teal')
  })

  it('resolves unknown or nullish values gracefully to the default config', () => {
    expect(resolveIconColor(null)).toBe(ICON_COLORS.default)
    expect(resolveIconColor(undefined)).toBe(ICON_COLORS.default)
    expect(resolveIconColor('default')).toBe(ICON_COLORS.default)
    expect(resolveIconColor('future-color')).toBe(ICON_COLORS.default)
    expect(resolveIconColor('amber')).toBe(ICON_COLORS.amber)
  })

  it('builds CSS light-dark() rules for badges and swatches', () => {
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
    expect(getIconSwatchCss('teal')).toEqual({
      backgroundColor: `light-dark(${ICON_COLORS.teal.light.swatchBg}, ${ICON_COLORS.teal.dark.swatchBg})`,
      borderColor: `light-dark(${ICON_COLORS.teal.light.swatchBorder}, ${ICON_COLORS.teal.dark.swatchBorder})`,
      color: `light-dark(${ICON_COLORS.teal.light.swatchCheck}, ${ICON_COLORS.teal.dark.swatchCheck})`
    })
  })
})
