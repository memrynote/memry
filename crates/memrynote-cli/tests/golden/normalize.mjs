// The token expansion and output normalization of the golden scenarios. `tests/golden.rs` has the
// same rules in Rust; `normalize-cases.json` (written by generate.mjs from NORMALIZE_CASES) holds
// the two equal.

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

// A uuid, a TypeScript note id (`createId`: the prefix and 12 nanoid characters), a Rust note id
// (`NotesWriter::new_note_id`: 32 lowercase hex digits), or a whole run of `A-Za-z0-9_-` (group 1)
// that `ID_RUN` names an id.
const UUID =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\bnote_[A-Za-z0-9_-]{12}|\b[0-9a-f]{32}\b|([A-Za-z0-9_-]+)/g
// A Rust record id (`new_task_id`: 21 nanoid characters), a TypeScript saved-filter id
// (`createId('filter')`: `filter_` and 12), a Rust reminder id (`rem_` and 21), a Rust default
// status id (a project id and `-todo`, `-in-progress` or `-done`) or a TypeScript project or
// status id (`project_` or `status_` and 12), as a whole run.
const ID_RUN =
  /^(?:[A-Za-z0-9_-]{21}|filter_[A-Za-z0-9_-]{12}|rem_[A-Za-z0-9_-]{21}|[A-Za-z0-9_-]{21}-(?:todo|in-progress|done)|(?:project|status)_[A-Za-z0-9_-]{12})$/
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
  out = out.replace(UUID, (id, run) => {
    if (run !== undefined && !ID_RUN.test(run)) return run
    if (!ids.has(id)) ids.set(id, `<id${ids.size + 1}>`)
    return ids.get(id)
  })
  return out
    .replace(ISO, '<iso>')
    .replace(MS, '<ms>')
    .replace(DURATION, '"durationMs":$1<duration>')
}

export const NORMALIZE_CASES = [
  '{"path":"/tmp/x/vault/a","home":"/tmp/x/home/b","other":"/tmp/x/c","near":"/tmp/xy"}',
  '0f8fad5b-d9cb-469f-a165-70867728950e 7c9e6679-7425-40de-944b-e07fc1f90ae7 0f8fad5b-d9cb-469f-a165-70867728950e',
  '{"id":"note_V1St-GXR8_Z5"} "0123456789abcdef0123456789abcdef" note_V1St-GXR8_Z5 x0123456789abcdef0123456789abcdef',
  '2026-01-02T03:04:05.678Z 2026-01-02T03:04:05Z 2026-01-02T03:04:05.678+03:00 2026-01-02',
  '1767225600000 12345678901234 123456789012 a1767225600000',
  'undefined\n\n',
  '{"id":"V1StGXR8_Z5jdHi6B-myT"} -IBCDGZTMsdH8qraIPTOT,kGc49Erge1Pf3m17iBVfu-x V1StGXR8_Z5jdHi6B-myT_ short-run',
  '{"id":"project_V1St-GXR8_Z5","statusId":"status_V1St-GXR8_Z6"} V1StGXR8_Z5jdHi6B-myT-todo V1StGXR8_Z5jdHi6B-myT-in-progress V1StGXR8_Z5jdHi6B-myT-done V1StGXR8_Z5jdHi6B-myT-later project_kickoff_meeting status_V1St-GXR8_Z6x',
  '{"id":"filter_2Mngat32UAXx"} "rem_V1StGXR8_Z5jdHi6B-myT" rem_short',
  'filter_kickoff_notes_x filter_2Mngat32UAX- filter_2Mngat32UAXx-',
  'rem_V1StGXR8_Z5jdHi6B-myTx rem_V1StGXR8_Z5jdHi6B-my- xrem_V1StGXR8_Z5jdHi6B-myT',
  '{"durationMs":12} {\n  "durationMs": 3,\n  "notes": 0\n}',
  String.raw`mkdir '/tmp/x\appdata\f\.memry' "/tmp/x/vault\\a\\b" "/tmp/x/home\""`
]
