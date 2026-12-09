// Dumps the `home_page` push payload Electron's sync handler
// (`packages/sync-client/src/item-handlers/home-page-handler.ts` `buildPushPayload`) writes for
// one board, as the golden `crates/memry-core` `home_page::golden_tests` reads and writes back.
// The board carries a widget type and widget keys no build knows, a legacy `{size}` widget, and
// cover keys a newer build added, which a receiver must keep untouched.
//
// Run from apps/desktop, with better-sqlite3 built for node:
//   bash scripts/ensure-native.sh node
//   pnpm exec tsx ../../scripts/dump-home-page-fixture.ts           # writes the fixture
//   pnpm exec tsx ../../scripts/dump-home-page-fixture.ts --check   # fails when it differs
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { HomePageCoverSync } from '@memry/contracts/sync-payloads'
import { homePageHandler } from '@memry/sync-client/item-handlers/home-page-handler'
import { createTestDataDb } from '../apps/desktop/tests/utils/test-db'
import { insertHomePage } from '../apps/desktop/src/main/database/queries/home-pages'

const OUT = resolve(__dirname, '../crates/memry-core/src/domain/home_page/electron_home_page.json')
const ID = 'V1StGXR8_Z5jdHi6B-myT'

// What the Home grid saves (`home-page-handlers.ts` `update`: `JSON.stringify(widgets)`), plus
// a widget of a type this build does not know with keys outside `WidgetInstanceSchema`, and a
// legacy `{size}` widget still on disk from before the resizable grid.
const WIDGETS = JSON.stringify([
  { id: 'w-inbox', type: 'inbox', x: 0, y: 0, w: 4, h: 4, config: {} },
  {
    id: 'w-future',
    type: 'kanban-lane',
    x: 4,
    y: 0,
    w: 8,
    h: 6,
    config: { laneIds: ['todo', 'doing'], ünïcode: 'Ağaç 🌳' },
    pinned: true,
    theme: { accent: 'plum' }
  },
  { id: 'w-legacy', type: 'calendar', size: 'L', config: { view: 'week' } }
])

// `HomePageCoverSyncSchema` keys, plus two a newer build added.
const COVER: HomePageCoverSync & Record<string, unknown> = {
  ref: `.memry/home-covers/${ID}/cover.jpg`,
  focus: 35,
  focusX: 62,
  zoom: 1.25,
  height: 260,
  credit: 'Photo by Ayşe on Unsplash',
  creditUrl: 'https://unsplash.com/@ayse',
  attachmentId: '0123456789abcdef0123456789abcdef',
  tint: { color: '#c0ffee', opacity: 0.4 },
  blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj'
}

const data = createTestDataDb()
try {
  insertHomePage(data.db, {
    id: ID,
    name: 'Çalışma',
    icon: 'briefcase',
    position: 2,
    widgets: WIDGETS,
    cover: COVER,
    clock: { 'electron-device': 3 },
    createdAt: '2026-04-01T09:00:00.000Z',
    updatedAt: '2026-04-02T10:30:00.000Z',
    syncedAt: '2026-04-02T10:30:01.000Z'
  })
  const payload = homePageHandler.buildPushPayload(data.db, ID, 'electron-device', 'update')
  if (payload === null) throw new Error(`no push payload for board ${ID}`)
  const fixture = `${JSON.stringify({ itemId: ID, payload }, null, 2)}\n`
  if (process.argv.includes('--check')) {
    // oxfmt rewraps the committed file, so the check compares values, not bytes.
    const committed: unknown = JSON.parse(readFileSync(OUT, 'utf8'))
    if (JSON.stringify(committed) !== JSON.stringify(JSON.parse(fixture))) {
      console.error(`${OUT} differs from what Electron pushes; rerun without --check`)
      process.exit(1)
    }
  } else {
    writeFileSync(OUT, fixture)
  }
} finally {
  data.close()
}
