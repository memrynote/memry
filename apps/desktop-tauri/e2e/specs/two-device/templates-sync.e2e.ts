// Port of apps/desktop/tests/e2e/templates-sync.e2e.ts. Electron called `window.api.templates.*`
// from the page; here the page invokes the `templates_*` commands
// (src-tauri/src/commands/templates.rs), which return the list and the template directly
// instead of Electron's `{ success, templates | template }` envelope.
import {
  test as legacyTest,
  expect as legacyExpect,
  LEGACY_TEMPLATE_ID,
  LEGACY_TEMPLATE_NAME,
  LEGACY_TEMPLATE_BODY
} from '../../fixtures/legacy-template-fixtures'
import { expect, test } from '../../fixtures/sync-auth-fixtures'
import {
  goOffline,
  goOnline,
  syncBothAndWait,
  waitForSyncOnline
} from '../../harness/network-control'
import type { Page } from '../../harness/pw-compat/page'
import { invoke } from '../../harness/vault-commands'

async function createTemplate(page: Page, name: string, content: string): Promise<string> {
  const template = await invoke<{ id: string }>(page, 'templates_create', {
    input: { name, content }
  })
  return template.id
}

async function updateTemplateContent(page: Page, id: string, content: string): Promise<void> {
  await invoke(page, 'templates_update', { input: { id, content } })
}

async function listTemplateNames(page: Page): Promise<string[]> {
  const templates = await invoke<{ name: string }[]>(page, 'templates_list')
  return templates.map((t) => t.name)
}

async function getTemplateContent(page: Page, id: string): Promise<string | null> {
  const template = await invoke<{ content: string } | null>(page, 'templates_get', { id })
  return template?.content ?? null
}

test.describe('Custom template sync', () => {
  test('T1: a template created on A appears on B', async ({
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const name = `T1 Standup ${Date.now()}`

    const id = await createTemplate(page, name, '## Blockers')
    expect(await listTemplateNames(pageB)).not.toContain(name)

    await syncBothAndWait(page, pageB)

    expect(await listTemplateNames(pageB)).toContain(name)
    expect(await getTemplateContent(pageB, id)).toBe('## Blockers')
  })

  test('T2: an edit on A propagates to B', async ({
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const name = `T2 Standup ${Date.now()}`

    const id = await createTemplate(page, name, 'v1')
    await syncBothAndWait(page, pageB)

    await updateTemplateContent(page, id, 'v2')
    await syncBothAndWait(page, pageB)

    expect(await getTemplateContent(pageB, id)).toBe('v2')
  })

  test('T3: a delete on A tombstones on B', async ({
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const name = `T3 Standup ${Date.now()}`

    const id = await createTemplate(page, name, 'v1')
    await syncBothAndWait(page, pageB)
    expect(await listTemplateNames(pageB)).toContain(name)

    await invoke(page, 'templates_delete', { id })
    await syncBothAndWait(page, pageB)

    expect(await listTemplateNames(pageB)).not.toContain(name)
    expect(await getTemplateContent(pageB, id)).toBeNull()
  })

  test('T4: concurrent offline edits converge by LWW without looping', async ({
    app,
    appB,
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const name = `T4 Standup ${Date.now()}`

    const id = await createTemplate(page, name, 'base')
    await syncBothAndWait(page, pageB)

    await goOffline(app, appB)
    await updateTemplateContent(page, id, 'from-A')
    await updateTemplateContent(pageB, id, 'from-B')

    await goOnline(app, appB)
    await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])
    await syncBothAndWait(page, pageB)

    const contentA = await getTemplateContent(page, id)
    const contentB = await getTemplateContent(pageB, id)
    expect(contentA).toBe(contentB)
    expect(['from-A', 'from-B']).toContain(contentA)
  })

  test('T6: built-ins exist on both devices and never duplicate', async ({
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    await syncBothAndWait(page, pageB)

    for (const devicePage of [page, pageB]) {
      const names = await listTemplateNames(devicePage)
      const blanks = names.filter((n) => n === 'Blank Note')
      expect(blanks).toHaveLength(1)
    }
  })
})

legacyTest.describe('Legacy template migration', () => {
  legacyTest(
    'T5: a pre-sync template file on A is migrated and reaches B',
    async ({ page, pageB, bootstrappedSyncPair: _bootstrappedSyncPair }) => {
      // A's vault had the file on disk before launch; the vault open imported it unclocked,
      // and the unclocked seed pushes it.
      legacyExpect(await listTemplateNames(page)).toContain(LEGACY_TEMPLATE_NAME)

      await syncBothAndWait(page, pageB)

      legacyExpect(await listTemplateNames(pageB)).toContain(LEGACY_TEMPLATE_NAME)
      legacyExpect(await getTemplateContent(pageB, LEGACY_TEMPLATE_ID)).toBe(LEGACY_TEMPLATE_BODY)
    }
  )
})
