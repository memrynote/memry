// Semantic search (#3540): with the local embedding model loaded, a note is found by meaning when
// the query shares no word with it, through `search_query` and the palette, and a failed model
// download backs off. The model never comes from huggingface.co here: `harness/embedding-model.ts`
// says how and when the spec runs. Electron has no spec of its own for this (it tests the backoff
// on a mocked worker, `embeddings.test.ts` "model load backoff"); the cases come from the #3540
// work list.
import { appReady } from '../../harness/app-ready'
import { semanticSkipReason, seedModel, startModelHost } from '../../harness/embedding-model'
import { createNote, NOTE_TITLE, openFromSidebar, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { restart, type TauriApp } from '../../harness/tauri-lifecycle'
import { invoke } from '../../harness/vault-commands'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

interface Found {
  groups: Array<{ results: Array<{ id: string; snippet: string }> }>
}

interface ModelStatus {
  loaded: boolean
  loading: boolean
  error: string | null
}

interface ModelLoadResult {
  success: boolean
  error: string | null
}

/** `LOAD_RETRY_BASE_DELAY_MS` (embedding/breaker.rs `RETRY_BASE`): the first backoff step. */
const FIRST_BACKOFF_MS = 60_000

// Nothing listens on port 9, so a load before a case points the app at its own host fails at
// once instead of downloading the model from huggingface.co.
test.use({ extraEnv: { MEMRY_MODEL_BASE_URL: 'http://127.0.0.1:9' } })

interface Similar {
  status: 'disabled' | 'no-embedding' | 'ready'
  notes: Array<{ id: string; title: string }>
}

async function withSeededModel(app: TauriApp, page: Page): Promise<void> {
  await appReady(page)
  await vaultOpen(page)
  // AI is on by default, so the vault open already asked for the model before it was seeded. A
  // relaunch on the same data loads it from the seeded cache.
  seedModel(app)
  await restart(app)
  await appReady(page)
  await vaultOpen(page)
}

/** `ai_load_model` waits for the load; its status is the outcome the settings page shows. */
async function modelLoaded(page: Page): Promise<void> {
  await invoke(page, 'ai_load_model').catch(() => null)
  await expect
    .poll(() => invoke<ModelStatus>(page, 'ai_get_model_status'), { timeout: 120_000 })
    .toMatchObject({ loaded: true, error: null })
}

test('a note is found by meaning with no shared word', async ({ app, page }) => {
  const unavailable = semanticSkipReason()
  test.skip(unavailable !== null, unavailable ?? '')
  test.slow()
  await withSeededModel(app, page)

  // The title is embedded too. Keep the model input identical on each fresh vault.
  const title = 'Evening'
  const note = await createNote(page, {
    title,
    content: 'The little kitten drank its milk and fell asleep on the sofa.'
  })

  await modelLoaded(page)

  // "cat" is in neither the title nor the body, so only the semantic leg can find the note, and
  // a meaning-only hit carries no snippet.
  const hit = async () => {
    const found = await invoke<Found>(page, 'search_query', {
      input: { text: 'cat', types: ['note'], limit: 30 }
    })
    return found.groups.flatMap((group) => group.results).find((item) => item.id === note.id)
  }
  await expect.poll(async () => (await hit()) !== undefined, { timeout: 120_000 }).toBe(true)
  expect((await hit())?.snippet ?? '').toBe('')

  await page.evaluate(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
  })
  await page.keyboard.press(`${MOD}+k`)
  const input = page.locator('[cmdk-input]')
  await expect(input).toBeVisible()
  await input.fill('cat')
  await expect(page.locator('[cmdk-root]').getByText(title, { exact: true }).first()).toBeVisible({
    timeout: 20_000
  })
  await page.keyboard.press('Escape')
})

test('the similar notes list shows a note on the same topic', async ({ app, page }) => {
  const unavailable = semanticSkipReason()
  test.skip(unavailable !== null, unavailable ?? '')
  test.slow()
  await withSeededModel(app, page)

  const suffix = Math.random().toString(36).slice(2, 8)
  const first = await createNote(page, {
    title: `Kitten care ${suffix}`,
    content:
      'Our new kitten needs fresh water, a warm bed and wet cat food twice a day. She purrs when brushed.'
  })
  const second = await createNote(page, {
    title: `Feeding the cat ${suffix}`,
    content:
      'The cat eats wet food in the morning and dry kibble at night, and always wants a bowl of clean water.'
  })
  await modelLoaded(page)

  // The two notes share a topic and no link, so each is the other's neighbour once both are
  // embedded (`notes:getSimilar`, floor 0.5 after calibration).
  await expect
    .poll(
      async () => {
        const answer = await invoke<Similar>(page, 'notes_get_similar', { noteId: first.id })
        return answer.status === 'ready' && answer.notes.some((note) => note.id === second.id)
      },
      { timeout: 120_000 }
    )
    .toBe(true)

  await openFromSidebar(page, first)
  const list = page.getByTestId('similar-notes')
  const entry = list.getByText(second.title, { exact: true })
  await expect(entry).toBeVisible({ timeout: 20_000 })
  await entry.click()
  await expect(page.locator(NOTE_TITLE).first()).toHaveValue(second.title)
})

test('a failed model download backs off before the next load', async ({ app, page }) => {
  const unavailable = semanticSkipReason()
  test.skip(unavailable !== null, unavailable ?? '')
  test.slow()
  const host = await startModelHost()
  try {
    app.control.extraEnv = { ...app.control.extraEnv, MEMRY_MODEL_BASE_URL: host.url }
    await restart(app)
    await appReady(page)
    await vaultOpen(page)

    // The vault open asks for the model (AI is on by default) and its download gets a 503.
    const status = () => invoke<ModelStatus>(page, 'ai_get_model_status')
    await expect
      .poll(async () => {
        const now = await status()
        return !now.loaded && !now.loading && (now.error ?? '').includes('HTTP 503')
      })
      .toBe(true)

    // A manual load goes past the backoff (`settings:loadAIModel`) and runs behind every load
    // already queued on the model thread. The second one leaves exactly one failure counted, so
    // the backoff is its first step.
    for (let attempt = 0; attempt < 2; attempt++) {
      const loaded = await invoke<ModelLoadResult>(page, 'ai_load_model')
      expect(loaded.success).toBe(false)
      expect(loaded.error ?? '').toContain('HTTP 503')
    }
    const failedAt = host.requests[host.requests.length - 1].at

    // The host is back. A search that finds the model missing starts a load (`warm_up`,
    // search/mod.rs), which is a no-op until the backoff ends; the next load downloads the model.
    host.failing = false
    await expect
      .poll(
        async () => {
          await invoke(page, 'search_query', { input: { text: 'cat', types: ['note'], limit: 5 } })
          return (await status()).loaded
        },
        { timeout: FIRST_BACKOFF_MS + 120_000, intervals: [1_000] }
      )
      .toBe(true)
    // Every request before the host came back got a 503, so the first other one is the first
    // load after the failure: none came inside the backoff.
    const retried = host.requests.find((request) => request.status !== 503)
    expect(retried?.status).toBe(200)
    expect(retried!.at - failedAt).toBeGreaterThanOrEqual(FIRST_BACKOFF_MS)
  } finally {
    await host.close()
  }
})
