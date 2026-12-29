import { lazyPage } from './lazy-page'

const AlternativePages = {
  obsidian: lazyPage(() => import('@/pages/AlternativePage'), 'ObsidianAlternativePage'),
  notion: lazyPage(() => import('@/pages/AlternativePage'), 'NotionAlternativePage'),
  noteplan: lazyPage(() => import('@/pages/AlternativePage'), 'NotePlanAlternativePage'),
  capacities: lazyPage(() => import('@/pages/AlternativePage'), 'CapacitiesAlternativePage'),
  evernote: lazyPage(() => import('@/pages/AlternativePage'), 'EvernoteAlternativePage'),
  logseq: lazyPage(() => import('@/pages/AlternativePage'), 'LogseqAlternativePage'),
  anytype: lazyPage(() => import('@/pages/AlternativePage'), 'AnytypeAlternativePage'),
  appleNotes: lazyPage(() => import('@/pages/AlternativePage'), 'AppleNotesAlternativePage'),
  bear: lazyPage(() => import('@/pages/AlternativePage'), 'BearAlternativePage'),
  roam: lazyPage(() => import('@/pages/AlternativePage'), 'RoamAlternativePage'),
  onenote: lazyPage(() => import('@/pages/AlternativePage'), 'OneNoteAlternativePage'),
  upnote: lazyPage(() => import('@/pages/AlternativePage'), 'UpNoteAlternativePage'),
  joplin: lazyPage(() => import('@/pages/AlternativePage'), 'JoplinAlternativePage'),
  googleKeep: lazyPage(() => import('@/pages/AlternativePage'), 'GoogleKeepAlternativePage'),
  tana: lazyPage(() => import('@/pages/AlternativePage'), 'TanaAlternativePage'),
  heptabase: lazyPage(() => import('@/pages/AlternativePage'), 'HeptabaseAlternativePage'),
  standardNotes: lazyPage(() => import('@/pages/AlternativePage'), 'StandardNotesAlternativePage'),
  notesnook: lazyPage(() => import('@/pages/AlternativePage'), 'NotesnookAlternativePage'),
  dayOne: lazyPage(() => import('@/pages/AlternativePage'), 'DayOneAlternativePage')
}

export const alternativePageRoutes = [
  { path: '/obsidian-alternative', Component: AlternativePages.obsidian },
  { path: '/notion-alternative', Component: AlternativePages.notion },
  { path: '/noteplan-alternative', Component: AlternativePages.noteplan },
  { path: '/capacities-alternative', Component: AlternativePages.capacities },
  { path: '/evernote-alternative', Component: AlternativePages.evernote },
  { path: '/logseq-alternative', Component: AlternativePages.logseq },
  { path: '/anytype-alternative', Component: AlternativePages.anytype },
  { path: '/apple-notes-alternative', Component: AlternativePages.appleNotes },
  { path: '/bear-alternative', Component: AlternativePages.bear },
  { path: '/roam-research-alternative', Component: AlternativePages.roam },
  { path: '/onenote-alternative', Component: AlternativePages.onenote },
  { path: '/upnote-alternative', Component: AlternativePages.upnote },
  { path: '/joplin-alternative', Component: AlternativePages.joplin },
  { path: '/google-keep-alternative', Component: AlternativePages.googleKeep },
  { path: '/tana-alternative', Component: AlternativePages.tana },
  { path: '/heptabase-alternative', Component: AlternativePages.heptabase },
  { path: '/standard-notes-alternative', Component: AlternativePages.standardNotes },
  { path: '/notesnook-alternative', Component: AlternativePages.notesnook },
  { path: '/day-one-alternative', Component: AlternativePages.dayOne }
]
