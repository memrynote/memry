import { existsSync } from 'fs'
import path from 'path'
import { isPathInsideDirs } from '../lib/external-url'

/** `http:`, `data:`, `memry-file:`, and `C:` on Windows: not a vault-relative ref. */
const HAS_SCHEME = /^[a-zA-Z][a-zA-Z\d+\-.]*:/
const SEPARATOR = /[/\\]/

/**
 * Join a vault-relative directory with a relative ref, collapsing `.` and `..`.
 * Returns null if the ref climbs above the vault root. Mirrors the renderer's
 * `resolve-note-relative-url.ts`, which is not importable from main; both sides
 * are covered by tests over the same cases.
 */
function joinWithinVault(dir: string, ref: string): string | null {
  const out: string[] = []
  for (const segment of [...dir.split(SEPARATOR), ...ref.split(SEPARATOR)]) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (out.length === 0) return null
      out.pop()
      continue
    }
    out.push(segment)
  }
  return out.length > 0 ? out.join('/') : null
}

/**
 * The absolute vault path a note's relative ref names, or null when the ref has
 * a scheme, starts at a filesystem root, or climbs out of the vault.
 *
 * `attachments/<noteId>/…` is root-relative; any other ref is note-relative,
 * as the renderer draws it. One fallback (#6677): a note in a subfolder whose
 * `attachments/…` ref names no file next to it, while the vault's root
 * `attachments/` folder holds that file, gets the root file. Obsidian-style
 * vaults link a shared folder that way from every folder. A ref that resolves
 * next to the note keeps resolving there.
 */
export function resolveVaultRef(
  vaultPath: string,
  notePath: string,
  noteId: string,
  ref: string
): string | null {
  if (HAS_SCHEME.test(ref) || ref.startsWith('/') || ref.startsWith('\\')) return null
  // Refs are commonly percent-encoded (`my%20file.pdf`).
  let decoded = ref
  try {
    decoded = decodeURIComponent(ref)
  } catch {
    // Not percent-encoded after all; the raw spelling is the path.
  }
  const normalized = decoded.replace(/\\/g, '/')
  const lastSlash = notePath.replace(/\\/g, '/').lastIndexOf('/')
  const noteDir = lastSlash === -1 ? '' : notePath.slice(0, lastSlash)
  const ownFolder =
    normalized === `attachments/${noteId}` || normalized.startsWith(`attachments/${noteId}/`)
  const root = path.resolve(vaultPath)
  const resolved = joinWithinVault(ownFolder ? '' : noteDir, normalized)
  if (!resolved) return null
  const file = path.join(root, resolved)
  // `./attachments/x` names the same folder; a `..` segment names some other
  // file, which never falls back to the root.
  const segments = normalized.split('/').filter((segment) => segment && segment !== '.')
  const sharedRef = segments[0] === 'attachments' && !segments.includes('..')
  if (ownFolder || !noteDir || !sharedRef || existsSync(file)) return file
  const sharedFile = path.join(root, ...segments)
  return existsSync(sharedFile) ? sharedFile : file
}

/**
 * The file a renderer `memry-file://` or `memry-html://` URL names, by the
 * rule uploads use. The renderer resolves synchronously with no disk access,
 * so its URL path names where the file usually sits and the query carries the
 * note ref (`?note=<notePath>&ref=<ref>&id=<noteId>`,
 * `resolve-note-relative-url.ts`). Null when the URL carries no ref or
 * `requested` lies in no vault.
 */
export function resolveVaultRefUrl(
  rawUrl: string,
  requested: string,
  vaultPaths: readonly string[]
): string | null {
  let params: URLSearchParams
  try {
    params = new URL(rawUrl).searchParams
  } catch {
    return null
  }
  const notePath = params.get('note')
  const ref = params.get('ref')
  if (!notePath || !ref) return null
  const vault = vaultPaths.find((dir) => isPathInsideDirs(requested, [dir]))
  if (vault === undefined) return null
  return resolveVaultRef(vault, notePath, params.get('id') ?? '', ref)
}
