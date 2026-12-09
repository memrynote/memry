// Dumps the order Electron's sidebar tree gives Turkish, German and emoji names under the
// `name-asc` and `name-desc` sort modes (`compareFolders` and `compareNotes` in
// `apps/desktop/src/renderer/src/components/notes-tree-sort.ts`), as the golden the
// `crates/memry-core` `tree_order_*` tests in `task_filter/collation.rs` sort with
// `locale_compare`. `latin` is held exactly; `emoji` is the known gap (#3547).
//
// Run from the repo root:
//   pnpm exec tsx scripts/dump-tree-order.ts           # writes the fixture
//   pnpm exec tsx scripts/dump-tree-order.ts --check   # fails when it differs
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { NoteListItem } from '@memry/contracts/notes-api'
import type { SidebarSortMode } from '@memry/contracts/sidebar-sort'
import {
  compareFolders,
  compareNotes
} from '../apps/desktop/src/renderer/src/components/notes-tree-sort'

const OUT = resolve(__dirname, '../crates/memry-core/src/domain/task_filter/tree_order.json')

/** Seed order is deliberately unsorted: the sort, not the input, decides the golden. */
const LATIN_NAMES = [
  // Turkish: dotted and dotless i, cedillas, breve, umlauts, case pairs.
  'İstanbul',
  'ılık',
  'Istanbul',
  'iç',
  'Ilık',
  'istanbul',
  'ışık',
  'Çay',
  'cam',
  'çiçek',
  'Şeker',
  'seker',
  'şapka',
  'sapka',
  'dağ',
  'dag',
  'Öğretmen',
  'Ozan',
  'öykü',
  'Ünite',
  'uzay',
  'güneş',
  'Gül',
  // German: umlauts against their base and their transliteration, sharp s.
  'Äpfel',
  'Apfel',
  'apfel',
  'Ärger',
  'Arbeit',
  'Öl',
  'Ofen',
  'Übung',
  'Uber',
  'über',
  'Straße',
  'Strasse',
  'strasse',
  'Fuß',
  'Fuss',
  'Müller',
  'Mueller',
  'Muller',
  // Plain anchors around the classes above.
  'Zebra',
  'a',
  '10 Things',
  '2 Things'
]

/** Emoji leading, trailing, alone, a ZWJ sequence, a flag and a keycap. */
const EMOJI_NAMES = [
  '🍎 Apple',
  'Apple 🍎',
  '📁 Projects',
  '🚀',
  '😀 Smile',
  '✅ Done',
  '⭐ Stars',
  '👨‍👩‍👧 Family',
  '🇹🇷 Türkiye',
  '1️⃣ First'
]

const MODES: SidebarSortMode[] = ['name-asc', 'name-desc']

function note(title: string, index: number): NoteListItem {
  const at = new Date('2026-01-01T00:00:00.000Z')
  return {
    id: `n${index}`,
    path: `notes/n${index}.md`,
    title,
    created: at,
    modified: at,
    tags: [],
    wordCount: 0
  }
}

function order(names: string[], mode: SidebarSortMode): string[] {
  const folders = names
    .map((name) => ({ path: `folders/${name}`, name }))
    .toSorted(compareFolders(mode, {}))
    .map((folder) => folder.name)
  const notes = names
    .map(note)
    .toSorted(compareNotes(mode, {}))
    .map((item) => item.title)
  if (JSON.stringify(folders) !== JSON.stringify(notes)) {
    throw new Error(`${mode}: folders and notes sort the same names differently`)
  }
  return folders
}

const fixture = {
  generator: 'scripts/dump-tree-order.ts',
  icu: process.versions.icu,
  groups: Object.fromEntries(
    Object.entries({ latin: LATIN_NAMES, emoji: EMOJI_NAMES }).map(([group, names]) => [
      group,
      { names, order: Object.fromEntries(MODES.map((mode) => [mode, order(names, mode)])) }
    ])
  )
}
const text = `${JSON.stringify(fixture, null, 2)}\n`

if (process.argv.includes('--check')) {
  if (readFileSync(OUT, 'utf8') !== text) {
    console.error(`${OUT} is stale: rerun scripts/dump-tree-order.ts`)
    process.exit(1)
  }
} else {
  writeFileSync(OUT, text)
}
