// Typed property editors in the running app (#3517 E2E-PROPERTY-TYPES). Only text, status and
// select were driven before (property-space-input, property-status-options); each other editor
// writes a typed YAML value into the user's file. A property is added through "Add property"
// and set through its editor, and the file, `notes_get` and a restart agree on the value and its
// type. Removing a property drops its lines and leaves every other byte of the frontmatter.
// Rating and long text have editors (RatingEditor.tsx, LongTextEditor.tsx) but no property type
// that renders them (info-section/types.ts:15-25, as in Electron's types.ts:15-25), so no note
// can hold one through the UI.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { parse } from 'yaml'

import { openNoteByHandle } from '../../harness/note-sync-helpers'
import { getNote, openDetailsMenu } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke, vaultStatus } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'

interface CreatedNote {
  id: string
  title: string
  path: string
}

type Frontmatter = Record<string, unknown>

const URL_VALUE = 'https://example.com/memry'
/** 14 March 2026, typed in the app's date format. */
const PICKED = { year: 2026, month: 3, day: 14 }

async function openNewNote(page: Page, title: string): Promise<CreatedNote> {
  expect(await pollUntil(async () => (await vaultStatus(page)).isOpen, { timeoutMs: 30_000 })).toBe(
    true
  )
  const note = await invoke<CreatedNote>(page, 'notes_create', { input: { title } })
  await openNoteByHandle(page, { id: note.id, title: note.title })
  return note
}

/** The frontmatter block's text, without its `---` fences. */
function frontmatterText(file: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(file, 'utf8'))
  return match ? match[1] : ''
}

function frontmatter(file: string): Frontmatter {
  return (parse(frontmatterText(file)) as Frontmatter | null) ?? {}
}

/** The block without `key`'s line and the indented or list lines under it. */
function withoutKey(block: string, key: string): string {
  const out: string[] = []
  let dropping = false
  for (const line of block.split('\n')) {
    if (line.startsWith(`${key}:`)) {
      dropping = true
      continue
    }
    if (dropping && (line.startsWith(' ') || line.startsWith('- '))) continue
    dropping = false
    out.push(line)
  }
  return out.join('\n')
}

async function waitForValue(
  file: string,
  key: string,
  holds: (value: unknown) => boolean
): Promise<Frontmatter> {
  const settled = await pollUntil(
    () => {
      const parsed = frontmatter(file)
      return holds(parsed[key]) ? parsed : false
    },
    { timeoutMs: 15_000 }
  )
  if (!settled) throw new Error(`${key} never held the expected value:\n${frontmatterText(file)}`)
  return settled
}

const properties = (page: Page) => page.getByRole('list', { name: 'Properties list' }).first()

async function addProperty(page: Page, type: string): Promise<void> {
  // The info section owns the add button once the note has a property; before that it lives in
  // the header's details menu.
  const sectionAdd = page.getByRole('button', { name: 'Add a new property to this note' })
  if (await sectionAdd.isVisible()) {
    await sectionAdd.click()
  } else {
    await openDetailsMenu(page)
    await page.getByRole('menuitem', { name: 'Add property' }).click()
  }
  const option = page.getByRole('option', { name: type, exact: true }).first()
  await expect(option).toBeVisible()
  await option.click()
}

function formatPicked(format: string): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return format
    .replace('YYYY', String(PICKED.year))
    .replace('MM', pad(PICKED.month))
    .replace('DD', pad(PICKED.day))
}

/** True when `value` is a date that falls on the picked day in this machine's time zone. */
function isPickedDay(value: unknown): boolean {
  if (typeof value !== 'string' && !(value instanceof Date)) return false
  const date = new Date(value)
  return (
    date.getFullYear() === PICKED.year &&
    date.getMonth() + 1 === PICKED.month &&
    date.getDate() === PICKED.day
  )
}

// DIAGNOSTIC (FIX-6751, reverted before review): records what happens around the press.
async function recordFocus(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __fx?: string[] }
    w.__fx = []
    const t0 = performance.now()
    const desc = (n: EventTarget | null): string => {
      if (!(n instanceof Element)) return String(n && (n as Node).nodeName)
      const label = n.getAttribute('aria-label') ?? n.textContent?.trim().slice(0, 20) ?? ''
      const pc = n.closest('[data-slot="picker-content"]')
      return `${n.tagName}[${label}]${pc ? `@pc:${pc.getAttribute('data-state')}` : ''}${n.isConnected ? '' : '(detached)'}`
    }
    const log = (s: string) =>
      w.__fx!.push(`${(performance.now() - t0).toFixed(1)} ${s} hasFocus=${document.hasFocus()}`)
    for (const type of [
      'mousedown',
      'mouseup',
      'click',
      'pointerdown',
      'focusin',
      'focusout',
      'keydown'
    ]) {
      document.addEventListener(
        type,
        (e) => {
          const r = (e as FocusEvent).relatedTarget ?? null
          const pt = e instanceof MouseEvent ? ` @${e.clientX},${e.clientY}` : ''
          log(
            `${type} trusted=${e.isTrusted} ${desc(e.target)}${pt} rel=${desc(r)} active=${desc(document.activeElement)}`
          )
        },
        true
      )
    }
    new MutationObserver((records) => {
      for (const rec of records) {
        for (const n of [...rec.addedNodes, ...rec.removedNodes]) {
          if (!(n instanceof Element)) continue
          const hit = n.matches('input[aria-label="Option name"],[data-slot="picker-content"]')
            ? n
            : n.querySelector('input[aria-label="Option name"],[data-slot="picker-content"]')
          if (hit) log(`${rec.addedNodes.length ? 'added' : 'removed'} ${desc(hit)}`)
        }
        if (rec.type === 'attributes') log(`attr ${rec.attributeName} ${desc(rec.target)}`)
      }
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state']
    })
    const btn = [...document.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'New option'
    )
    const r = btn?.getBoundingClientRect()
    log(`button box ${r ? `${r.x},${r.y},${r.width}x${r.height}` : 'none'}`)
  })
}

async function typeNewOption(page: Page, option: string): Promise<void> {
  await page.getByRole('button', { name: 'New option' }).click()
  const optionInput = page.getByRole('textbox', { name: 'Option name' })
  try {
    await expect(optionInput).toBeFocused({ timeout: 5_000 })
  } catch (error) {
    await page.waitForTimeout(500)
    const trace = await page.evaluate(
      () => (window as unknown as { __fx?: string[] }).__fx?.join('\n') ?? 'no trace'
    )
    throw new Error(`FIX6751 TRACE (${option}):\n${trace}\n${String(error)}`, { cause: error })
  }
  await optionInput.fill(option)
  await optionInput.press('Enter')
}

async function setEveryType(page: Page, file: string): Promise<void> {
  await addProperty(page, 'Number')
  await waitForValue(file, 'Number', (value) => value === 0)
  const number = page.getByRole('spinbutton', { name: 'Number' })
  await expect(number).toBeFocused()
  await number.fill('42.5')
  await number.press('Enter')
  await waitForValue(file, 'Number', (value) => value === 42.5)

  await addProperty(page, 'Checkbox')
  await waitForValue(file, 'Checkbox', (value) => value === false)
  const checkbox = properties(page).getByRole('checkbox').first()
  await checkbox.click()
  await expect(checkbox).toBeChecked()
  await waitForValue(file, 'Checkbox', (value) => value === true)

  await addProperty(page, 'Date')
  await waitForValue(file, 'Date', (value) => typeof value === 'string')
  // The field's placeholder is the user's date format setting.
  const dateInput = page.getByPlaceholder(/^(YYYY|MM|DD)[-/.]/).first()
  await expect(dateInput).toBeFocused()
  const format = (await dateInput.getAttribute('placeholder')) ?? ''
  await dateInput.fill(formatPicked(format))
  await dateInput.press('Enter')
  await waitForValue(file, 'Date', isPickedDay)

  await addProperty(page, 'URL')
  await waitForValue(file, 'URL', (value) => value === '')
  const url = page.getByRole('textbox', { name: 'URL', exact: true })
  await expect(url).toBeFocused()
  await url.fill(URL_VALUE)
  await url.press('Enter')
  await waitForValue(file, 'URL', (value) => value === URL_VALUE)

  await recordFocus(page)
  await addProperty(page, 'Multiselect')
  await waitForValue(file, 'Multiselect', (value) => Array.isArray(value) && value.length === 0)
  for (const [index, option] of ['alpha', 'beta'].entries()) {
    await typeNewOption(page, option)
    await waitForValue(
      file,
      'Multiselect',
      (value) => Array.isArray(value) && value[index] === option
    )
  }
  await page.keyboard.press('Escape')
  const fx = await page.evaluate(
    () => (window as unknown as { __fx?: string[] }).__fx?.join('\n') ?? 'no trace'
  )
  console.log(`FIX6751 TRACE (ok):\n${fx}`)
  await waitForValue(file, 'Multiselect', (value) => Array.isArray(value) && value.length === 2)
}

function expectTyped(file: string): void {
  const block = frontmatterText(file)
  // Unquoted scalars: YAML reads them back as a number and a boolean, not as strings.
  expect(block).toMatch(/^Number: 42\.5$/m)
  expect(block).toMatch(/^Checkbox: true$/m)
  const parsed = frontmatter(file)
  expect(parsed.Number).toBe(42.5)
  expect(parsed.Checkbox).toBe(true)
  expect(isPickedDay(parsed.Date)).toBe(true)
  expect(parsed.URL).toBe(URL_VALUE)
  expect(parsed.Multiselect).toEqual(['alpha', 'beta'])
}

async function expectIndexAgrees(page: Page, note: CreatedNote, file: string): Promise<void> {
  const view = await getNote(page, note.id)
  const parsed = frontmatter(file)
  expect(view?.properties).toMatchObject({
    Number: 42.5,
    Checkbox: true,
    Date: parsed.Date,
    URL: URL_VALUE,
    Multiselect: ['alpha', 'beta']
  })
}

async function deleteProperty(page: Page, name: string): Promise<void> {
  // The delete button takes pointer events only while its row is hovered.
  await properties(page).getByRole('button', { name, exact: true }).hover()
  await page.getByRole('button', { name: `Delete property: ${name}` }).click()
}

test('each typed property editor writes its YAML type, and a restart keeps it', async ({
  app,
  page,
  testVaultPath
}) => {
  const note = await openNewNote(page, `Property types ${Date.now()}`)
  const file = join(testVaultPath, note.path)

  await setEveryType(page, file)
  expectTyped(file)
  await expectIndexAgrees(page, note, file)
  const before = readFileSync(file, 'utf8')

  await restart(app)
  expect(await pollUntil(async () => (await vaultStatus(page)).isOpen, { timeoutMs: 30_000 })).toBe(
    true
  )
  expect(readFileSync(file, 'utf8')).toBe(before)
  await expectIndexAgrees(page, note, file)

  await openNoteByHandle(page, { id: note.id, title: note.title })
  await expect(properties(page).getByRole('checkbox').first()).toBeChecked()
  await expect(properties(page)).toContainText('42.5')
  await expect(properties(page)).toContainText('beta')
})

test('removing a property drops its key and leaves the rest of the frontmatter', async ({
  page,
  testVaultPath
}) => {
  const note = await openNewNote(page, `Property removal ${Date.now()}`)
  const file = join(testVaultPath, note.path)
  await setEveryType(page, file)

  for (const name of ['URL', 'Multiselect']) {
    const block = frontmatterText(file)
    await deleteProperty(page, name)
    const removed = await pollUntil(() => !(name in frontmatter(file)), { timeoutMs: 15_000 })
    expect(removed).toBe(true)
    expect(frontmatterText(file)).toBe(withoutKey(block, name))
  }

  expect(Object.keys((await getNote(page, note.id))?.properties ?? {})).not.toContain('URL')
  const parsed = frontmatter(file)
  expect(parsed.Number).toBe(42.5)
  expect(parsed.Checkbox).toBe(true)
  expect(isPickedDay(parsed.Date)).toBe(true)
})
