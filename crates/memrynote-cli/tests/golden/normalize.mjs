import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The token expansion and output normalization of the golden scenarios. `tests/golden.rs` has the
// same rules in Rust; `normalize-cases/<group>.json` (whose outputs generate.mjs writes) holds the
// two equal.

/** `{vault}`, `{home}`, `{tmp}` and each captured `{alias}` inside every string of `value`. */
export function expandTokens(value, dirs, aliases) {
  if (typeof value === 'string') {
    let out = value
    for (const [name, replacement] of [...Object.entries(dirs), ...Object.entries(aliases)]) {
      out = out.split(`{${name}}`).join(String(replacement))
    }
    return out
  }
  if (Array.isArray(value)) return value.map((item) => expandTokens(item, dirs, aliases))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, expandTokens(item, dirs, aliases)])
    )
  }
  return value
}

// A uuid, a Rust note id (`NotesWriter::new_note_id`: 32 lowercase hex digits), or a whole run of
// `A-Za-z0-9_-` (group 1) that `ID_RUN` names an id.
const UUID =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{32}\b|([A-Za-z0-9_-]+)/g
// The id rules of `id-rules/<group>.txt`, one regex per line (`#` starts a comment). `tests/golden.rs`
// reads the same files. A rule names an id only as a whole run of `A-Za-z0-9_-` (`^(?:...)$`), so
// both of its ends are bounded.
const ID_RUN = new RegExp(`^(?:${idRules().join('|')})$`)
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g
const MS = /\b\d{13}\b/g
// A measured run time (`vault reindex`): it differs between any two runs.
const DURATION = /"durationMs":( ?)\d+/g
// A path below a folder token: its Windows separators (raw or escaped inside JSON) become `/`, so
// one expected file holds on every OS.
const BELOW_TOKEN = /<(?:vault|home|tmp)>(?:(?:\\\\|\\|\/)[^\\/"'\s]+)+/g

/** The folders of the run become `<vault>`, `<home>`, `<tmp>` (as written and as escaped inside
 *  JSON; separators below them `/`), ids `<idN>` by first appearance in `ids` (one map per scenario), ISO timestamps
 *  `<iso>`, 13-digit epoch milliseconds `<ms>`, the value of a `durationMs` key `<duration>`. */
export function normalize(text, dirs, ids = new Map()) {
  let out = text
  for (const [token, dir] of [
    ['<vault>', dirs.vault],
    ['<home>', dirs.home],
    ['<tmp>', dirs.tmp]
  ]) {
    out = out.split(JSON.stringify(dir).slice(1, -1)).join(token)
    out = out.split(dir).join(token)
  }
  out = out.replace(BELOW_TOKEN, (run) => run.replace(/\\\\|\\/g, '/'))
  out = out.replace(UUID, (id, run, offset, whole) => {
    // A bare 21-character JSON key (`restoreSessionOnStart`) is a name, not an id; a prefixed id
    // (`note_...`) stays an id as a key too.
    const key = run?.length === 21 && whole.startsWith('":', offset + id.length)
    if (run !== undefined && (!ID_RUN.test(run) || key)) return run
    if (!ids.has(id)) ids.set(id, `<id${ids.size + 1}>`)
    return ids.get(id)
  })
  return out
    .replace(ISO, '<iso>')
    .replace(MS, '<ms>')
    .replace(DURATION, '"durationMs":$1<duration>')
}

/** Every rule of `id-rules/`, each as `(?:rule)`, in file and line order. */
export function idRules() {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'id-rules')
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.txt'))
    .toSorted()
    .flatMap((name) => fs.readFileSync(path.join(dir, name), 'utf8').split('\n'))
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((rule) => `(?:${rule})`)
}
