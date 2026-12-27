/**
 * Five canonical PDF highlight colors from Paper A4, B3, F6, and H2.
 *
 * Light-paper tones use Paper's exact swatch/fill hex values with `mix-blend-multiply`
 * so PDF ink stays sharp over white pages. Night-paper tones (dark theme + adaptToTheme)
 * sit outside the inverted PDF canvas with Paper F6's deep translucent fills and bright
 * accent borders so inverted light text remains legible at >= 4.5:1 contrast.
 */

import { PDF_HIGHLIGHT_COLORS, type PdfHighlightColor } from '@memry/contracts/pdf-highlights-api'

export { PDF_HIGHLIGHT_COLORS }
export type { PdfHighlightColor }

export interface PdfHighlightColorTokens {
  readonly id: PdfHighlightColor
  readonly labelKey: `pdfAnnotations.colors.${PdfHighlightColor}`
  /** Circular swatch fill shown in selection toolbar and popover (Paper A4 / B3). */
  readonly swatch: string
  /** Translucent fill over a light PDF page (`mix-blend-multiply`). */
  readonly lightFill: string
  /** Stronger fill when hovered or selected on a light PDF page. */
  readonly lightActiveFill: string
  /** Focus / active outline ring on a light PDF page. */
  readonly lightRing: string
  /** Translucent fill over an inverted dark/night PDF page (Paper F6). */
  readonly nightFill: string
  /** Stronger fill when hovered or selected on a dark/night PDF page. */
  readonly nightActiveFill: string
  /** High-contrast border/accent on a dark/night PDF page (Paper F6 `#F7DE91` family). */
  readonly nightAccent: string
  /** Margin comment badge background on a light page (Paper B3 `#FFF7D9`). */
  readonly lightBadgeBg: string
  /** Margin comment badge border on a light page (Paper B3 `#DCC783`). */
  readonly lightBadgeBorder: string
  /** Margin comment badge icon stroke on a light page (Paper B3 `#765C1F`). */
  readonly lightBadgeIcon: string
  /** Margin comment badge background on a night page. */
  readonly nightBadgeBg: string
  /** Margin comment badge border on a night page. */
  readonly nightBadgeBorder: string
}

export const PDF_HIGHLIGHT_PALETTE: Record<PdfHighlightColor, PdfHighlightColorTokens> = {
  yellow: {
    id: 'yellow',
    labelKey: 'pdfAnnotations.colors.yellow',
    swatch: '#FBE79A',
    lightFill: 'rgba(251, 231, 154, 0.54)',
    lightActiveFill: 'rgba(246, 218, 131, 0.78)',
    lightRing: '#B58A1E',
    nightFill: 'rgba(105, 87, 32, 0.62)',
    nightActiveFill: 'rgba(133, 109, 36, 0.78)',
    nightAccent: '#F7DE91',
    lightBadgeBg: '#FFF7D9',
    lightBadgeBorder: '#DCC783',
    lightBadgeIcon: '#765C1F',
    nightBadgeBg: 'rgba(105, 87, 32, 0.55)',
    nightBadgeBorder: 'rgba(247, 222, 145, 0.55)'
  },
  green: {
    id: 'green',
    labelKey: 'pdfAnnotations.colors.green',
    swatch: '#CBEBDA',
    lightFill: 'rgba(203, 235, 218, 0.58)',
    lightActiveFill: 'rgba(167, 222, 193, 0.80)',
    lightRing: '#2F7A52',
    nightFill: 'rgba(34, 92, 66, 0.58)',
    nightActiveFill: 'rgba(42, 117, 84, 0.76)',
    nightAccent: '#9FE0BE',
    lightBadgeBg: '#EAF7F0',
    lightBadgeBorder: '#9BD2B5',
    lightBadgeIcon: '#255D40',
    nightBadgeBg: 'rgba(34, 92, 66, 0.55)',
    nightBadgeBorder: 'rgba(159, 224, 190, 0.55)'
  },
  blue: {
    id: 'blue',
    labelKey: 'pdfAnnotations.colors.blue',
    swatch: '#CBE5FA',
    lightFill: 'rgba(203, 229, 250, 0.58)',
    lightActiveFill: 'rgba(162, 211, 248, 0.80)',
    lightRing: '#2A6AA8',
    nightFill: 'rgba(31, 74, 115, 0.60)',
    nightActiveFill: 'rgba(39, 95, 148, 0.78)',
    nightAccent: '#A6D4FA',
    lightBadgeBg: '#EBF5FE',
    lightBadgeBorder: '#9AC7EE',
    lightBadgeIcon: '#20517D',
    nightBadgeBg: 'rgba(31, 74, 115, 0.55)',
    nightBadgeBorder: 'rgba(166, 212, 250, 0.55)'
  },
  rose: {
    id: 'rose',
    labelKey: 'pdfAnnotations.colors.rose',
    swatch: '#F7D0CC',
    lightFill: 'rgba(247, 208, 204, 0.58)',
    lightActiveFill: 'rgba(241, 179, 173, 0.80)',
    lightRing: '#B43B30',
    nightFill: 'rgba(112, 46, 46, 0.60)',
    nightActiveFill: 'rgba(143, 57, 57, 0.78)',
    nightAccent: '#F7B7B0',
    lightBadgeBg: '#FDF0EE',
    lightBadgeBorder: '#E5A9A2',
    lightBadgeIcon: '#8B2B22',
    nightBadgeBg: 'rgba(112, 46, 46, 0.55)',
    nightBadgeBorder: 'rgba(247, 183, 176, 0.55)'
  },
  lavender: {
    id: 'lavender',
    labelKey: 'pdfAnnotations.colors.lavender',
    swatch: '#E2D7F8',
    lightFill: 'rgba(226, 215, 248, 0.58)',
    lightActiveFill: 'rgba(202, 184, 244, 0.80)',
    lightRing: '#6947B8',
    nightFill: 'rgba(74, 52, 120, 0.60)',
    nightActiveFill: 'rgba(95, 67, 153, 0.78)',
    nightAccent: '#D2C1FA',
    lightBadgeBg: '#F3EEFD',
    lightBadgeBorder: '#C4B0EE',
    lightBadgeIcon: '#523694',
    nightBadgeBg: 'rgba(74, 52, 120, 0.55)',
    nightBadgeBorder: 'rgba(210, 193, 250, 0.55)'
  }
}
