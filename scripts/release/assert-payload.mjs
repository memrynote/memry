#!/usr/bin/env node
// Checks a staged release payload against payload-manifest.json.
// Usage: node scripts/release/assert-payload.mjs <payload-dir> <windows|macos|linux>
//
// The payload dir is the Windows pack dir, the macOS .app or the Linux AppDir. The check fails when
// a file of the manifest is missing; when ONNX Runtime, DirectML, Tesseract or Leptonica ships as a
// shared library (the worker links all four statically); when a model file ships (TinyASR and
// embedding models download on demand); when a file exceeds the manifest's size cap; when the main
// binary or a sidecar links one of those libraries or, on Windows, the Visual C++
// redistributable; when the binary dir holds an executable the manifest does not list (Tauri
// bundles every [[bin]] of the package, dev tools included); when the manifest lists other files
// than the release config bundles; or when the macOS Info.plist lacks a usage string or the
// `memry` URL scheme.
import { execFileSync } from 'node:child_process'
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs'
import path from 'node:path'

import { isMain } from './is-main.mjs'
import { peImports, redistImports } from './pe-imports.mjs'
import { readReleaseConfig } from './tauri-config.mjs'

export const MANIFEST = JSON.parse(
  readFileSync(path.join(import.meta.dirname, 'payload-manifest.json'), 'utf8')
)

const SHARED_LIBRARY = /\.(dll|dylib|so)(\.\d+)*$/i
const STATIC_ONLY = /onnxruntime|directml|tesseract|lept/i
const MODEL_FILE =
  /^ggml-.*\.bin$|^model_q4\.onnx$|(?:\.tzf|tinylid\.bin|silero_vad\.onnx)(?:\.gz)?$/i
// ELF, and Mach-O thin (both byte orders, 32 and 64 bit) or universal.
const BINARY_MAGIC = new Set([
  '7f454c46',
  'feedface',
  'feedfacf',
  'cefaedfe',
  'cffaedfe',
  'cafebabe'
])
// A listing without the system C library is empty or failed and would pass every check below.
const SYSTEM_LIBRARY = /libSystem|libc\.so|kernel32\.dll/i
// Without a calendar usage string tccd refuses the EventKit prompt without a dialog and "This Mac"
// hangs on Connecting (apps/desktop/scripts/prune-packaged-app.mjs:218-258); without the microphone
// string TCC kills the app when voice recording asks for the microphone.
const MAC_USAGE_KEYS = [
  'NSCalendarsFullAccessUsageDescription',
  'NSCalendarsUsageDescription',
  'NSMicrophoneUsageDescription'
]
// tauri-cli writes CFBundleURLTypes from plugins.deep-link in tauri.conf.json; without it macOS
// never routes memry:// links to the app.
const MAC_URL_SCHEME = 'memry'
const MAC_INFO_PLIST = 'Contents/Info.plist'
// Standard hicolor sizes so GTK/Qt icon themes resolve crisp icons at 1x and 2x scales without
// upscaling or hitting tauri-bundler's 256x256@2 (512px slot with a 256px PNG) mismatch.
export const LINUX_ICON_SIZES = [16, 32, 48, 64, 128, 256, 512]
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex')
const HICOLOR_ICON_RE = /^usr\/share\/icons\/hicolor\/(\d+)x(\d+)(?:@(\d+))?\/apps\/[^/]+\.png$/

const join = (...parts) => path.posix.join(...parts.filter(Boolean))
const exeSuffix = (platform) => (platform === 'windows' ? '.exe' : '')
const resourceTarget = (target) => target.replace(/\/+$/, '')
const under = (file, target) => file === target || file.startsWith(`${target}/`)

/** Differences between the manifest's files for `platform` and what the release `config` bundles. */
export function manifestDrift(platform, manifest, config) {
  const entry = manifest.platforms[platform]
  const suffix = exeSuffix(platform)
  const errors = []
  const expectedExecutables = [
    `${config.mainBinaryName}${suffix}`,
    ...(config.bundle?.externalBin ?? []).map((bin) => `${path.posix.basename(bin)}${suffix}`)
  ]
  const missing = expectedExecutables.filter((name) => !entry.executables.includes(name))
  const extra = entry.executables.filter((name) => !expectedExecutables.includes(name))
  if (missing.length > 0) errors.push(`${platform}: the manifest lacks executables ${missing}`)
  if (extra.length > 0) errors.push(`${platform}: the config bundles no executables ${extra}`)

  const resources = config.bundle?.resources ?? []
  const targets = (Array.isArray(resources) ? resources : Object.values(resources)).map(
    resourceTarget
  )
  for (const target of targets) {
    if (!entry.resources.some((file) => under(file, target))) {
      errors.push(`${platform}: the manifest lists no file of the bundled resource ${target}`)
    }
  }
  for (const file of entry.resources) {
    if (!targets.some((target) => under(file, target))) {
      errors.push(`${platform}: the config bundles no resource ${file}`)
    }
  }
  return errors
}

function listFiles(root, rel = '') {
  return readdirSync(path.join(root, rel), { withFileTypes: true }).flatMap((dirent) => {
    const child = join(rel, dirent.name)
    return dirent.isDirectory() ? listFiles(root, child) : [child]
  })
}

function isExecutable(file) {
  if (/\.exe$/i.test(file)) return true
  const head = Buffer.alloc(4)
  const fd = openSync(file, 'r')
  try {
    return BINARY_MAGIC.has(head.subarray(0, readSync(fd, head)).toString('hex'))
  } finally {
    closeSync(fd)
  }
}

/** The libraries `file` links: otool on macOS, ldd on Linux, the PE import tables on Windows. */
export function listLinks(platform, file) {
  if (platform === 'windows') return peImports(readFileSync(file)).join('\n')
  const [command, args] = platform === 'macos' ? ['otool', ['-L']] : ['ldd', []]
  return execFileSync(command, [...args, file], { encoding: 'utf8' })
}

/** Info.plist as JSON. Mac payloads are checked on macOS, the only host with `plutil`. */
export function readPlist(file) {
  return JSON.parse(
    execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' })
  )
}

/** The usage strings and URL scheme the macOS Info.plist `plist` lacks. */
export function macPlistErrors(plist) {
  const errors = MAC_USAGE_KEYS.filter(
    (key) => typeof plist[key] !== 'string' || plist[key].trim().length === 0
  ).map((key) => `${MAC_INFO_PLIST} has no top-level ${key}`)
  const urlTypes = Array.isArray(plist.CFBundleURLTypes) ? plist.CFBundleURLTypes : []
  const registered = urlTypes.some(
    (type) =>
      Array.isArray(type?.CFBundleURLSchemes) && type.CFBundleURLSchemes.includes(MAC_URL_SCHEME)
  )
  if (!registered) {
    errors.push(`${MAC_INFO_PLIST} registers no CFBundleURLTypes scheme ${MAC_URL_SCHEME}`)
  }
  return errors
}

/** Reads the IHDR dimensions, bit depth and color type of a PNG buffer, or null when invalid. */
export function readPngHeader(buffer) {
  if (
    buffer.length < 26 ||
    !buffer.subarray(0, 8).equals(PNG_SIGNATURE) ||
    buffer.toString('ascii', 12, 16) !== 'IHDR'
  ) {
    return null
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
    bitDepth: buffer[24],
    colorType: buffer[25]
  }
}

/** Key/value pairs inside the `[Desktop Entry]` section of a freedesktop `.desktop` file. */
export function parseDesktopEntry(text) {
  const fields = {}
  let inMain = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('[') && line.endsWith(']')) {
      inMain = line === '[Desktop Entry]'
      continue
    }
    if (!inMain) continue
    const eq = line.indexOf('=')
    if (eq > 0) fields[line.slice(0, eq).trim()] = line.slice(eq + 1).trim()
  }
  return fields
}

/** Launcher identity, deep-link and metadata problems in a Linux `.desktop` file. */
export function linuxDesktopEntryErrors(rel, text, config) {
  const fields = parseDesktopEntry(text)
  const bin = config.mainBinaryName
  const errors = []
  if (fields.Name !== config.productName) {
    errors.push(`${rel} has Name=${fields.Name ?? '<missing>'}, expected ${config.productName}`)
  }
  if (fields.StartupWMClass !== bin) {
    errors.push(
      `${rel} has StartupWMClass=${fields.StartupWMClass ?? '<missing>'}, expected ${bin}`
    )
  }
  if (fields.Icon !== bin) {
    errors.push(`${rel} has Icon=${fields.Icon ?? '<missing>'}, expected ${bin}`)
  }
  if (!new RegExp(`^${bin}\\s+%[uU]$`).test(fields.Exec ?? '')) {
    errors.push(`${rel} has Exec=${fields.Exec ?? '<missing>'}, expected "${bin} %U"`)
  }
  if (!fields.Categories?.endsWith(';')) {
    errors.push(`${rel} has invalid Categories=${fields.Categories ?? '<missing>'}`)
  }
  const schemes = config.plugins?.['deep-link']?.desktop?.schemes ?? []
  for (const scheme of schemes) {
    const mime = fields.MimeType ?? ''
    const entries = mime.split(';').filter(Boolean)
    if (!entries.includes(`x-scheme-handler/${scheme}`) || !mime.endsWith(';')) {
      errors.push(
        `${rel} has MimeType=${mime || '<missing>'}, expected x-scheme-handler/${scheme};`
      )
    }
  }
  return errors
}

/** Linux desktop entry filename, launcher identity and hicolor icon checks. */
export function linuxPayloadErrors(root, files, config) {
  const errors = []
  const bin = config.mainBinaryName
  const canonicalName = `${bin}.desktop`
  const productName = `${config.productName}.desktop`
  const canonicalApp = `usr/share/applications/${canonicalName}`
  const productApp = `usr/share/applications/${productName}`

  if (productName !== canonicalName && files.includes(productApp)) {
    errors.push(
      `${productApp} must be renamed to ${canonicalApp} to match Wayland app_id and Electron upgrades`
    )
  }
  if (!files.includes(canonicalApp)) {
    errors.push(`missing ${canonicalApp}`)
  } else {
    const text = readFileSync(path.join(root, canonicalApp), 'utf8')
    errors.push(...linuxDesktopEntryErrors(canonicalApp, text, config))
  }

  if (files.includes('AppRun')) {
    if (productName !== canonicalName && files.includes(productName)) {
      errors.push(`${productName} must be renamed to ${canonicalName} at the AppDir root`)
    }
    if (!files.includes(canonicalName)) {
      errors.push(`missing ${canonicalName} at the AppDir root`)
    } else {
      const text = readFileSync(path.join(root, canonicalName), 'utf8')
      errors.push(...linuxDesktopEntryErrors(canonicalName, text, config))
    }
    if (!files.includes('.DirIcon')) {
      errors.push('missing .DirIcon at the AppDir root')
    }
  }

  for (const size of LINUX_ICON_SIZES) {
    const rel = `usr/share/icons/hicolor/${size}x${size}/apps/${bin}.png`
    if (!files.includes(rel)) errors.push(`missing ${rel}`)
  }
  for (const rel of files) {
    const match = rel.match(HICOLOR_ICON_RE)
    if (!match) continue
    const scale = match[3] ? Number(match[3]) : 1
    const expectedW = Number(match[1]) * scale
    const expectedH = Number(match[2]) * scale
    const header = readPngHeader(readFileSync(path.join(root, rel)))
    if (!header) {
      errors.push(`${rel} is not a valid PNG`)
    } else if (header.width !== expectedW || header.height !== expectedH) {
      errors.push(
        `${rel} is ${header.width}x${header.height}, expected ${expectedW}x${expectedH} for its hicolor slot`
      )
    }
  }
  return errors
}

/** The payload's problems, and the link listing of each executable. */
export function checkPayload({ platform, root, manifest = MANIFEST, config, links, plist }) {
  const entry = manifest.platforms[platform]
  const errors = manifestDrift(platform, manifest, config)
  const files = listFiles(root)
  const required = [
    ...entry.executables.map((name) => join(entry.binDir, name)),
    ...entry.resources.map((rel) => join(entry.resourceDir, rel))
  ]
  for (const rel of required) {
    if (!files.includes(rel)) errors.push(`missing ${rel}`)
  }
  for (const rel of files) {
    const name = path.posix.basename(rel)
    if (SHARED_LIBRARY.test(name) && STATIC_ONLY.test(name)) {
      errors.push(`${rel} is a shared ONNX Runtime, DirectML, Tesseract or Leptonica library`)
    }
    if (MODEL_FILE.test(name)) errors.push(`${rel} is a model file; models download on demand`)
    const size = lstatSync(path.join(root, rel)).size
    if (size > manifest.maxFileBytes) {
      errors.push(`${rel} is ${size} bytes, over the cap of ${manifest.maxFileBytes}`)
    }
  }

  for (const rel of files) {
    if (path.posix.dirname(rel) !== (entry.binDir || '.')) continue
    if (entry.executables.includes(path.posix.basename(rel))) continue
    if (isExecutable(path.join(root, rel)))
      errors.push(`${rel} is an executable the manifest does not list`)
  }

  const listings = {}
  for (const name of entry.executables) {
    const rel = join(entry.binDir, name)
    if (!files.includes(rel)) continue
    const listing = links(platform, path.join(root, rel))
    listings[rel] = listing
    if (!SYSTEM_LIBRARY.test(listing)) {
      errors.push(`${rel}: the link listing names no system C library`)
    }
    const lines = listing.split('\n')
    const banned = lines.filter((line) => STATIC_ONLY.test(path.basename(line.trim())))
    if (banned.length > 0) errors.push(`${rel} links ${banned.map((l) => l.trim()).join(', ')}`)
    if (platform === 'windows') {
      const redist = redistImports(lines.map((line) => line.trim().toLowerCase()))
      if (redist.length > 0) errors.push(`${rel} needs the VC++ redistributable: ${redist}`)
    }
  }

  if (platform === 'macos') {
    try {
      errors.push(...macPlistErrors(plist(path.join(root, MAC_INFO_PLIST))))
    } catch (error) {
      errors.push(`${MAC_INFO_PLIST} is unreadable: ${error.message}`)
    }
  }
  if (platform === 'linux') {
    errors.push(...linuxPayloadErrors(root, files, config))
  }
  return { errors, listings }
}

if (isMain(import.meta)) {
  const [root, platform] = process.argv.slice(2)
  if (!root || !platform) {
    console.error('usage: assert-payload.mjs <payload-dir> <windows|macos|linux>')
    process.exit(2)
  }
  const { errors, listings } = checkPayload({
    platform,
    root: path.resolve(root),
    config: readReleaseConfig(platform),
    links: listLinks,
    plist: readPlist
  })
  for (const [rel, listing] of Object.entries(listings)) {
    console.log(`== linked libraries of ${rel}\n${listing.trim()}`)
  }
  if (errors.length > 0) {
    for (const error of errors) console.error(`::error::${error}`)
    process.exit(1)
  }
  console.log(`payload ok: ${root} (${platform})`)
}
