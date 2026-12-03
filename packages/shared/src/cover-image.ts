export const COVER_FRONTMATTER_KEY = 'cover'
export const COVER_FOCUS_FRONTMATTER_KEY = 'coverFocus'
export const COVER_FOCUS_X_FRONTMATTER_KEY = 'coverFocusX'
export const COVER_ZOOM_FRONTMATTER_KEY = 'coverZoom'
export const COVER_HEIGHT_FRONTMATTER_KEY = 'coverHeight'
export const COVER_CREDIT_FRONTMATTER_KEY = 'coverCredit'
export const COVER_CREDIT_URL_FRONTMATTER_KEY = 'coverCreditUrl'

const COVER_IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif']

const WASH_PREFIX = 'wash:'

/** A matte pigment pair painted as a diagonal gradient when no photo is set. */
export interface CoverWash {
  id: string
  from: string
  to: string
}

export const COVER_WASHES = [
  { id: 'sage', from: '#dfe7e3', to: '#b9ccc4' },
  { id: 'sand', from: '#efe9dd', to: '#d6c9b0' },
  { id: 'lilac', from: '#e4e2ea', to: '#c2bdd1' },
  { id: 'clay', from: '#ece3e1', to: '#d2b8b2' },
  { id: 'ash', from: '#e8e6df', to: '#bfbcb2' },
  { id: 'fog', from: '#d9e0e6', to: '#9fb0bd' },
  { id: 'wheat', from: '#f0ece2', to: '#c9b98f' },
  { id: 'moss', from: '#dbe3da', to: '#a3b59c' },
  { id: 'slate', from: '#2f3436', to: '#5b6467' },
  { id: 'bark', from: '#e9e4de', to: '#a89b8c' },
  { id: 'mist', from: '#e6e9ea', to: '#b4c2c4' },
  { id: 'plum', from: '#dcd3e0', to: '#84769a' }
] as const satisfies readonly CoverWash[]

export type CoverWashId = (typeof COVER_WASHES)[number]['id']

const WASH_BY_ID = new Map<string, CoverWash>(COVER_WASHES.map((wash) => [wash.id, wash]))

/**
 * A parsed `cover` value. Parsed once at the boundary so no component has to
 * re-decide what a raw frontmatter string means.
 */
export type CoverValue = { kind: 'image'; ref: string } | { kind: 'wash'; id: CoverWashId }

export function isCoverWashId(value: unknown): value is CoverWashId {
  return typeof value === 'string' && WASH_BY_ID.has(value)
}

function isImageRef(value: string): boolean {
  if (value.length === 0) return false
  if (/^https?:\/\//i.test(value)) return true
  const pathPortion = value.split(/[?#]/, 1)[0].toLowerCase()
  return COVER_IMAGE_EXTENSIONS.some((extension) => pathPortion.endsWith(extension))
}

/**
 * Read a raw `cover` frontmatter value.
 *
 * A vault may already hold `cover: Hardback` on a book note, written long before
 * this key meant anything. Claiming the key unconditionally would drop that row
 * out of the user's properties list and then delete it from the file on the next
 * property edit, so the value decides: a known wash id, an http(s) URL or an
 * image path is a cover, anything else stays a plain text property.
 */
export function parseCoverValue(value: unknown): CoverValue | null {
  if (typeof value !== 'string') return null
  if (value.startsWith(WASH_PREFIX)) {
    const id = value.slice(WASH_PREFIX.length)
    return isCoverWashId(id) ? { kind: 'wash', id } : null
  }
  return isImageRef(value) ? { kind: 'image', ref: value } : null
}

/** Whether a `cover` value is a cover rather than prose. */
export function isCoverValue(value: unknown): value is string {
  return parseCoverValue(value) !== null
}

/** The frontmatter string for a wash: `wash:sage`. */
export function coverWashRef(id: CoverWashId): string {
  return `${WASH_PREFIX}${id}`
}

export function coverWashGradient(id: CoverWashId): string {
  const wash = WASH_BY_ID.get(id) ?? COVER_WASHES[0]
  return `linear-gradient(135deg, ${wash.from} 0%, ${wash.to} 100%)`
}

/**
 * A wash picked from a note id, so a note whose image is missing keeps painting
 * the same colour on every device and every reopen instead of flickering.
 */
export function coverWashForSeed(seed: string): CoverWashId {
  let hash = 0
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0
  }
  return COVER_WASHES[hash % COVER_WASHES.length].id
}

export const DEFAULT_COVER_FOCUS = 50

/** Clamp a vertical focus point onto 0..100, rounded to a whole percent. */
export function clampCoverFocus(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_COVER_FOCUS
  return Math.min(100, Math.max(0, Math.round(value)))
}

/**
 * Value gate for `coverFocus`. A pre-existing `coverFocus: "top of the shelf"`
 * stays a user property; only a real 0..100 number is ours.
 */
export function isCoverFocusValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
}

/** Value gate for `coverCredit`: a non-empty string. */
export function isCoverCreditValue(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/** Value gate for `coverCreditUrl`: an http(s) URL. */
export function isCoverCreditUrlValue(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value)
}

/**
 * Whether a credit link points at Unsplash, so the credit may name it. Matched
 * on the parsed hostname, unsplash.com or a subdomain, so a hand-written link
 * such as `https://unsplash.com.example.org` or `?ref=unsplash.com` does not
 * credit a photo to the wrong source.
 */
export function isUnsplashCreditUrl(url: string): boolean {
  let hostname: string
  try {
    hostname = new URL(url).hostname
  } catch {
    return false
  }
  return hostname === 'unsplash.com' || hostname.endsWith('.unsplash.com')
}

/** Read `coverFocus` or `coverFocusX` off frontmatter, falling back to the centre. */
export function parseCoverFocus(value: unknown): number {
  return isCoverFocusValue(value) ? clampCoverFocus(value) : DEFAULT_COVER_FOCUS
}

export const DEFAULT_COVER_ZOOM = 1
export const MIN_COVER_ZOOM = 1
export const MAX_COVER_ZOOM = 3

/** Clamp a zoom factor onto 1..3, rounded to two decimals so YAML stays short. */
export function clampCoverZoom(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_COVER_ZOOM
  return Math.min(MAX_COVER_ZOOM, Math.max(MIN_COVER_ZOOM, Math.round(value * 100) / 100))
}

/** Value gate for `coverZoom`: a number in 1..3. */
export function isCoverZoomValue(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_COVER_ZOOM &&
    value <= MAX_COVER_ZOOM
  )
}

/** Read `coverZoom` off frontmatter, falling back to no zoom. */
export function parseCoverZoom(value: unknown): number {
  return isCoverZoomValue(value) ? clampCoverZoom(value) : DEFAULT_COVER_ZOOM
}

/** The band height, in CSS pixels, of a note that never set one. */
export const DEFAULT_COVER_HEIGHT = 200
export const MIN_COVER_HEIGHT = 120
export const MAX_COVER_HEIGHT = 480

/** Clamp a band height onto 120..480 px, rounded to a whole pixel. */
export function clampCoverHeight(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_COVER_HEIGHT
  return Math.min(MAX_COVER_HEIGHT, Math.max(MIN_COVER_HEIGHT, Math.round(value)))
}

/** Value gate for `coverHeight`: a number of pixels in 120..480. */
export function isCoverHeightValue(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_COVER_HEIGHT &&
    value <= MAX_COVER_HEIGHT
  )
}

/** Read `coverHeight` off frontmatter, falling back to the default band. */
export function parseCoverHeight(value: unknown): number {
  return isCoverHeightValue(value) ? clampCoverHeight(value) : DEFAULT_COVER_HEIGHT
}

/**
 * How an image cover sits in its band. Every field is optional on disk; a
 * missing key reads as its default, which is exactly the framing a note had
 * before the key existed: centred, unzoomed, 200px tall.
 */
export interface CoverFraming {
  /** Horizontal focal point, 0 (left) to 100 (right). `coverFocusX`. */
  focusX: number
  /** Vertical focal point, 0 (top) to 100 (bottom). `coverFocus`. */
  focusY: number
  /** Scale applied around the focal point, 1..3. `coverZoom`. */
  zoom: number
  /** Band height in CSS pixels, 120..480. `coverHeight`. */
  height: number
}

export const DEFAULT_COVER_FRAMING: CoverFraming = {
  focusX: DEFAULT_COVER_FOCUS,
  focusY: DEFAULT_COVER_FOCUS,
  zoom: DEFAULT_COVER_ZOOM,
  height: DEFAULT_COVER_HEIGHT
}

/** Read the framing keys off frontmatter; anything unreadable is its default. */
export function parseCoverFraming(frontmatter: Readonly<Record<string, unknown>>): CoverFraming {
  return {
    focusX: parseCoverFocus(frontmatter[COVER_FOCUS_X_FRONTMATTER_KEY]),
    focusY: parseCoverFocus(frontmatter[COVER_FOCUS_FRONTMATTER_KEY]),
    zoom: parseCoverZoom(frontmatter[COVER_ZOOM_FRONTMATTER_KEY]),
    height: parseCoverHeight(frontmatter[COVER_HEIGHT_FRONTMATTER_KEY])
  }
}
