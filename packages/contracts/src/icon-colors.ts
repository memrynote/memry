/**
 * Shared background & foreground color palette for note, folder, canvas, and
 * canvas-folder icon/emoji badges.
 *
 * Every `fg` on `bg` pair clears WCAG AA (>= 4.5:1) in both light and dark
 * themes. Stored in databases and sync payloads as the color id string
 * (`'coral'`, `'blue'`, ...) or `null` for the default neutral badge.
 */

export const ICON_COLOR_IDS = [
  'default',
  'coral',
  'pink',
  'orchid',
  'purple',
  'indigo',
  'cobalt',
  'blue',
  'sky',
  'cyan',
  'teal',
  'emerald',
  'green',
  'lime',
  'yellow',
  'amber',
  'orange',
  'red'
] as const

export type IconColorId = (typeof ICON_COLOR_IDS)[number]

export const DEFAULT_ICON_COLOR: IconColorId = 'default'

export const ICON_COLOR_ROWS: readonly (readonly IconColorId[])[] = [
  ['default', 'coral', 'pink', 'orchid', 'purple', 'indigo'],
  ['cobalt', 'blue', 'sky', 'cyan', 'teal', 'emerald'],
  ['green', 'lime', 'yellow', 'amber', 'orange', 'red']
] as const

export interface IconColorTone {
  bg: string
  border: string
  fg: string
  swatchBg: string
  swatchBorder: string
  swatchCheck: string
}

export interface IconColorConfig {
  id: IconColorId
  light: IconColorTone
  dark: IconColorTone
}

const LIGHT_SWATCH_CHECK = '#1F1E1C'
const DARK_SWATCH_CHECK = '#F5F4F0'

export const ICON_COLORS: Record<IconColorId, IconColorConfig> = {
  default: {
    id: 'default',
    light: {
      bg: '#EFEFEE',
      border: '#D8D8D4',
      fg: '#52514E',
      swatchBg: '#ECECEB',
      swatchBorder: '#C7C7C3',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#2A2A28',
      border: '#3E3E3B',
      fg: '#C8C6C1',
      swatchBg: '#2E2E2B',
      swatchBorder: '#4D4D49',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  coral: {
    id: 'coral',
    light: {
      bg: '#FFE8E5',
      border: '#F9B7B0',
      fg: '#B02F27',
      swatchBg: '#FFE1DD',
      swatchBorder: '#F49388',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#3B2220',
      border: '#663430',
      fg: '#FCA59D',
      swatchBg: '#422523',
      swatchBorder: '#9A4842',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  pink: {
    id: 'pink',
    light: {
      bg: '#FFE7F1',
      border: '#F7B4D0',
      fg: '#AD2660',
      swatchBg: '#FFDFEC',
      swatchBorder: '#F28DB8',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#3A202B',
      border: '#663149',
      fg: '#F9A8CB',
      swatchBg: '#412330',
      swatchBorder: '#99426A',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  orchid: {
    id: 'orchid',
    light: {
      bg: '#F8E8FF',
      border: '#E4B5FA',
      fg: '#8528AD',
      swatchBg: '#F5DFFF',
      swatchBorder: '#D890F5',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#34203C',
      border: '#5A316B',
      fg: '#E3A8FA',
      swatchBg: '#3A2444',
      swatchBorder: '#8545A0',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  purple: {
    id: 'purple',
    light: {
      bg: '#F0E9FF',
      border: '#D2BCFA',
      fg: '#652EB3',
      swatchBg: '#EBE1FF',
      swatchBorder: '#BA9AF6',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#2C213D',
      border: '#4D3670',
      fg: '#CCB0FA',
      swatchBg: '#332647',
      swatchBorder: '#744FA8',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  indigo: {
    id: 'indigo',
    light: {
      bg: '#EAEBFF',
      border: '#BFC2FA',
      fg: '#3E3EB0',
      swatchBg: '#E3E5FF',
      swatchBorder: '#9CA0F6',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#23243F',
      border: '#3D4073',
      fg: '#B2B5FA',
      swatchBg: '#292A48',
      swatchBorder: '#5D61AD',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  cobalt: {
    id: 'cobalt',
    light: {
      bg: '#E6EEFF',
      border: '#B3CBFA',
      fg: '#274CAD',
      swatchBg: '#DEE8FF',
      swatchBorder: '#8BB0F5',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#1E283E',
      border: '#344873',
      fg: '#A2C0FA',
      swatchBg: '#232E47',
      swatchBorder: '#4E6CAD',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  blue: {
    id: 'blue',
    light: {
      bg: '#E3F1FF',
      border: '#A8D2FA',
      fg: '#1A59A3',
      swatchBg: '#DAECFF',
      swatchBorder: '#7ABAF5',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#1C2B3C',
      border: '#2E4C6E',
      fg: '#96C9FA',
      swatchBg: '#203144',
      swatchBorder: '#4472A6',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  sky: {
    id: 'sky',
    light: {
      bg: '#DFF4FF',
      border: '#99DBFA',
      fg: '#0E618A',
      swatchBg: '#D5EFFF',
      swatchBorder: '#66C6F5',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#1A2D3A',
      border: '#2B5069',
      fg: '#8AD4FA',
      swatchBg: '#1E3442',
      swatchBorder: '#3F799E',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  cyan: {
    id: 'cyan',
    light: {
      bg: '#DCF7FA',
      border: '#8EE0EB',
      fg: '#0B6774',
      swatchBg: '#D0F3F8',
      swatchBorder: '#56CADF',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#182F33',
      border: '#29545C',
      fg: '#7CE0EC',
      swatchBg: '#1D363A',
      swatchBorder: '#3C7E8A',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  teal: {
    id: 'teal',
    light: {
      bg: '#DCF7F0',
      border: '#8FE0CC',
      fg: '#0F6954',
      swatchBg: '#D0F4EA',
      swatchBorder: '#5ACFB3',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#18302B',
      border: '#29574D',
      fg: '#7EE2CA',
      swatchBg: '#1D3832',
      swatchBorder: '#3D8273',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  emerald: {
    id: 'emerald',
    light: {
      bg: '#DFF7E9',
      border: '#96DFB5',
      fg: '#156A3B',
      swatchBg: '#D3F3E1',
      swatchBorder: '#61CC8E',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#1A3023',
      border: '#2D573E',
      fg: '#86E2AD',
      swatchBg: '#1F3829',
      swatchBorder: '#43825D',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  green: {
    id: 'green',
    light: {
      bg: '#E6F7DE',
      border: '#A7DF8F',
      fg: '#286A17',
      swatchBg: '#DCF3D2',
      swatchBorder: '#7ACB5A',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#20301B',
      border: '#38572D',
      fg: '#9BE282',
      swatchBg: '#25381F',
      swatchBorder: '#538244',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  lime: {
    id: 'lime',
    light: {
      bg: '#EFF7D6',
      border: '#C6DF77',
      fg: '#48640C',
      swatchBg: '#E8F3C5',
      swatchBorder: '#A6CC40',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#292F17',
      border: '#495426',
      fg: '#C7E272',
      swatchBg: '#30371B',
      swatchBorder: '#6D7E38',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  yellow: {
    id: 'yellow',
    light: {
      bg: '#FFF6D1',
      border: '#F5DA6B',
      fg: '#7A5900',
      swatchBg: '#FFF0B5',
      swatchBorder: '#EEC734',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#332D15',
      border: '#5E5122',
      fg: '#F5D66B',
      swatchBg: '#3C3519',
      swatchBorder: '#8C7832',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  amber: {
    id: 'amber',
    light: {
      bg: '#FFF0D6',
      border: '#F7C97A',
      fg: '#8C4C06',
      swatchBg: '#FFE7BF',
      swatchBorder: '#F0AD44',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#362917',
      border: '#634824',
      fg: '#F7C374',
      swatchBg: '#3F301B',
      swatchBorder: '#946B35',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  orange: {
    id: 'orange',
    light: {
      bg: '#FFEDE0',
      border: '#F7BC91',
      fg: '#A63E12',
      swatchBg: '#FFE2CE',
      swatchBorder: '#F0985E',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#38251A',
      border: '#663F29',
      fg: '#F9B080',
      swatchBg: '#412B1E',
      swatchBorder: '#995E3D',
      swatchCheck: DARK_SWATCH_CHECK
    }
  },
  red: {
    id: 'red',
    light: {
      bg: '#FFE5E7',
      border: '#F7A9B0',
      fg: '#B02434',
      swatchBg: '#FFDADF',
      swatchBorder: '#F0818C',
      swatchCheck: LIGHT_SWATCH_CHECK
    },
    dark: {
      bg: '#392023',
      border: '#663138',
      fg: '#FA9FA8',
      swatchBg: '#422428',
      swatchBorder: '#994752',
      swatchCheck: DARK_SWATCH_CHECK
    }
  }
}

const ICON_COLOR_ID_SET: ReadonlySet<string> = new Set(ICON_COLOR_IDS)

export function isIconColorId(value: unknown): value is IconColorId {
  return typeof value === 'string' && ICON_COLOR_ID_SET.has(value)
}

/**
 * Returns `null` for `null`, `undefined`, `''`, `'default'`, or unrecognized
 * strings so the default gray tile is persisted as `NULL` while valid explicit
 * palette colors persist by id.
 */
export function normalizeIconColor(value: string | null | undefined): IconColorId | null {
  if (!value || value === DEFAULT_ICON_COLOR || !isIconColorId(value)) {
    return null
  }
  return value
}

export function resolveIconColor(value: string | null | undefined): IconColorConfig {
  const id = normalizeIconColor(value) ?? DEFAULT_ICON_COLOR
  return ICON_COLORS[id]
}

export interface IconColorCss {
  backgroundColor: string
  borderColor: string
  color: string
}

export function getIconColorCss(value: string | null | undefined): IconColorCss {
  const config = resolveIconColor(value)
  return {
    backgroundColor: `light-dark(${config.light.bg}, ${config.dark.bg})`,
    borderColor: `light-dark(${config.light.border}, ${config.dark.border})`,
    color: `light-dark(${config.light.fg}, ${config.dark.fg})`
  }
}

export function getIconSwatchCss(id: IconColorId): IconColorCss {
  const config = ICON_COLORS[id]
  return {
    backgroundColor: `light-dark(${config.light.swatchBg}, ${config.dark.swatchBg})`,
    borderColor: `light-dark(${config.light.swatchBorder}, ${config.dark.swatchBorder})`,
    color: `light-dark(${config.light.swatchCheck}, ${config.dark.swatchCheck})`
  }
}
