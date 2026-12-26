// Inline `@`-date ghost autocomplete (`date-mention-ghost-plugin.ts`), ported from Electron's
// `inline-date-ghost.e2e.ts` (Step 21, #3538):
//   - typing a date-ish `@query` paints a neutral grey "activated" background
//     (`.date-mention-typing`) and previews the rest of the best completion as faded ghost text
//     (`.date-mention-ghost`),
//   - Tab fills the ghost into real text; a second Tab commits the date pill (`.date-mention`)
//     once the phrase is complete,
//   - a non-date mention (e.g. `@meeting`) gets no ghost and no highlight.
// Date-dependent expectations (next/last weekday) are computed from the live clock. Text goes in
// through `typeInEditor`: WebDriver key actions put no text into a contenteditable.
import { openNewNote, setBlocks, typeInEditor } from '../../harness/editor'
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { focusEditor, test, uniqueLabel } from './task-specs'

const TYPING = '.date-mention-typing'
const GHOST = '.date-mention-ghost'
const PILL = '.date-mention[data-date-mention]'
// BlockNote's `:` emoji picker (GridSuggestionMenuController), gated off while a date mention is
// active so a typed time (`23:20`) never pops clock emojis.
const EMOJI_MENU = '.bn-grid-suggestion-menu'

// English long weekday of "today", as predictDateCompletion's weekday table
// (WEEKDAYS[now.getDay()]).
const todayWeekday = new Date().toLocaleDateString('en-US', { weekday: 'long' })

async function openNote(page: Page, title: string): Promise<void> {
  await openNewNote(page, title)
  await focusEditor(page)
}

// Reset to a single empty paragraph between cases: dismiss the `@` menu, reset through the
// editor, re-focus and confirm the document is empty.
async function clearEditor(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await setBlocks(page, [{ type: 'paragraph' }])
  await focusEditor(page)
  await expect.poll(() => editorText(page)).toBe('')
}

// The rendered text of the editor block with the ghost widget stripped out, read from the live
// DOM, the split decoration spans concatenated.
function editorText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const block =
      document.querySelector('[aria-label="Rich text editor"] .bn-block-content') ??
      document.querySelector('.bn-block-content')
    if (!block) return ''
    const clone = block.cloneNode(true) as HTMLElement
    clone.querySelectorAll('.date-mention-ghost').forEach((node) => node.remove())
    return (clone.textContent ?? '').replace(/\u00a0/g, ' ').trim()
  })
}

test.describe('Inline @-date ghost autocomplete', () => {
  test('previews a completion and paints the activated highlight while typing', async ({
    page
  }) => {
    await openNote(page, uniqueLabel('Ghost preview'))

    // Empty query defaults to Today.
    await typeInEditor(page, '@')
    await expect(page.locator(GHOST)).toHaveText('Today')
    expect(await editorText(page)).toBe('@')

    await clearEditor(page)

    // A partial prefix: typed "to" is the real text, "day" is ghosted.
    await typeInEditor(page, '@to')
    await expect(page.locator(GHOST)).toHaveText('day')
    expect(await editorText(page)).toBe('@to')

    // The activated highlight is present with a real, non-transparent background.
    await expect(page.locator(TYPING).first()).toBeVisible()
    const bg = await page
      .locator(TYPING)
      .first()
      .evaluate((el: HTMLElement) => getComputedStyle(el).backgroundColor)
    expect(bg).not.toBe('rgba(0, 0, 0, 0)')
    expect(bg).not.toBe('transparent')
  })

  test('prioritises Today and completes the other relative words', async ({ page }) => {
    await openNote(page, uniqueLabel('Relative words'))

    // "t"/"to" both resolve to Today (over tomorrow/tuesday/thursday/this).
    await typeInEditor(page, '@t')
    await expect(page.locator(GHOST)).toHaveText('oday')
    await clearEditor(page)

    await typeInEditor(page, '@tom')
    await expect(page.locator(GHOST)).toHaveText('orrow')
    await clearEditor(page)

    await typeInEditor(page, '@y')
    await expect(page.locator(GHOST)).toHaveText('esterday')
  })

  test('completes a weekday and a month name', async ({ page }) => {
    await openNote(page, uniqueLabel('Weekday and month'))

    await typeInEditor(page, '@mon')
    await expect(page.locator(GHOST)).toHaveText('day')
    await clearEditor(page)

    await typeInEditor(page, '@dec')
    await expect(page.locator(GHOST)).toHaveText('ember')
  })

  test("completes next/last to today's weekday", async ({ page }) => {
    await openNote(page, uniqueLabel('Next weekday'))

    // "@ne" → "next <todayWeekday>"; ghost is the remainder after "ne".
    await typeInEditor(page, '@ne')
    await expect(page.locator(GHOST)).toHaveText(`xt ${todayWeekday}`)
    await clearEditor(page)

    await typeInEditor(page, '@la')
    await expect(page.locator(GHOST)).toHaveText(`st ${todayWeekday}`)
  })

  test('completes a typed time to :00', async ({ page }) => {
    await openNote(page, uniqueLabel('Time completion'))

    await typeInEditor(page, '@today 12')
    await expect(page.locator(GHOST)).toHaveText(':00')
  })

  test('keeps the activated highlight while the "at" connector is typed', async ({ page }) => {
    await openNote(page, uniqueLabel('At connector'))

    // "today at" has no confident completion yet, but the mention must stay activated so the
    // user can finish typing the time, e.g. "@today at 23:00".
    await typeInEditor(page, '@today at')
    await expect(page.locator(TYPING).first()).toBeVisible()
    await expect(page.locator(GHOST)).toHaveCount(0)
    expect(await editorText(page)).toBe('@today at')
  })

  test('keeps padding the minutes after the colon is typed', async ({ page }) => {
    await openNote(page, uniqueLabel('Colon time'))

    await typeInEditor(page, '@today 23')
    await expect(page.locator(GHOST)).toHaveText(':00')

    // Typing the colon must not drop the mention to plain text: the ghost shifts to padding the
    // minutes ("00").
    await typeInEditor(page, ':')
    await expect(page.locator(GHOST)).toHaveText('00')
    await expect(page.locator(TYPING).first()).toBeVisible()
    expect(await editorText(page)).toBe('@today 23:')
  })

  test('typing a time in a date mention never opens the emoji picker', async ({ page }) => {
    await openNote(page, uniqueLabel('No emoji on time'))

    // `:` is BlockNote's emoji-picker trigger (`23:20` → query "20" → clock emojis). Inside an
    // active date mention the picker stays suppressed so the time types cleanly.
    await typeInEditor(page, '@today 23:20')
    await expect(page.locator(EMOJI_MENU)).toHaveCount(0)
    await expect(page.locator(TYPING).first()).toBeVisible()
    expect(await editorText(page)).toBe('@today 23:20')
  })

  test('the emoji picker still opens for a colon in plain text', async ({ page }) => {
    await openNote(page, uniqueLabel('Emoji in prose'))

    // Outside a date mention the `:` emoji picker still works (gated, not removed).
    await typeInEditor(page, 'standup :smile')
    await expect(page.locator(EMOJI_MENU)).toBeVisible()
  })

  test('a single Tab commits a timed pill for "<date> at <time>"', async ({ page }) => {
    await openNote(page, uniqueLabel('At time pill'))

    // The complete phrase parses, so one Tab commits the pill (no fill step).
    await typeInEditor(page, '@today at 23:00')
    await page.keyboard.press('Tab')

    const pill = page.locator(PILL).first()
    await expect(pill).toBeVisible()
    await expect(pill).toHaveAttribute('data-has-time', 'true')
    await expect(page.locator(TYPING)).toHaveCount(0)
  })

  test('a fired (triggered) date pill renders as a spent chip', async ({ page }) => {
    await openNote(page, uniqueLabel('Fired pill color'))

    // Commit a timed pill (one Tab: the complete phrase parses).
    await typeInEditor(page, '@today at 23:00')
    await page.keyboard.press('Tab')

    const pill = page.locator(PILL).first()
    await expect(pill).toBeVisible()

    // Mark the pill fired as the overlay does, then check the CSS contract (#1845): a spent
    // chip, `--date-mention-color` resolving to `--muted-foreground` with a settled background
    // fill. Set and read in one evaluate: useTriggeredDatePills strips data-fired from un-fired
    // pills on any DOM mutation, so a separate round trip can race it.
    const { beforeBackground, firedBackground, firedColor, mutedColor } = await pill.evaluate(
      (el: HTMLElement) => {
        const probe = document.createElement('span')
        probe.style.color = 'var(--muted-foreground)'
        document.body.appendChild(probe)
        const mutedColorArg = getComputedStyle(probe).color
        probe.remove()
        const beforeBackgroundArg = getComputedStyle(el).backgroundColor
        el.setAttribute('data-fired', 'true')
        const style = getComputedStyle(el)
        return {
          beforeBackground: beforeBackgroundArg,
          firedBackground: style.backgroundColor,
          firedColor: style.color,
          mutedColor: mutedColorArg
        }
      }
    )
    expect(firedColor).toBe(mutedColor)
    expect(firedBackground).not.toBe(beforeBackground)
    expect(firedBackground).not.toBe('rgba(0, 0, 0, 0)')
  })

  test('keeps the highlight while a meridiem is typed after the hour', async ({ page }) => {
    await openNote(page, uniqueLabel('Meridiem typing'))

    // Mid-typing "pm" must not drop the mention to plain text.
    await typeInEditor(page, '@today at 14p')
    await expect(page.locator(TYPING).first()).toBeVisible()
    expect(await editorText(page)).toBe('@today at 14p')
  })

  test('commits a timed pill for a 24-hour hour written with a meridiem', async ({ page }) => {
    await openNote(page, uniqueLabel('14pm pill'))

    // "14pm" is unambiguous 24-hour (14:00): one Tab commits a timed pill.
    await typeInEditor(page, '@next monday at 14pm')
    await page.keyboard.press('Tab')

    const pill = page.locator(PILL).first()
    await expect(pill).toBeVisible()
    await expect(pill).toHaveAttribute('data-has-time', 'true')
  })

  test('Tab fills the ghost, then a second Tab inserts the date pill', async ({ page }) => {
    await openNote(page, uniqueLabel('Tab to pill'))

    await typeInEditor(page, '@to')
    await expect(page.locator(GHOST)).toHaveText('day')

    // First Tab fills the ghost into real (canonical) text, still no pill.
    await page.keyboard.press('Tab')
    expect(await editorText(page)).toBe('@Today')
    await expect(page.locator(GHOST)).toHaveCount(0)
    await expect(page.locator(PILL)).toHaveCount(0)

    // Second Tab commits the date pill and clears the typing highlight.
    await page.keyboard.press('Tab')
    const pill = page.locator(PILL).first()
    await expect(pill).toBeVisible()
    await expect(pill).toHaveAttribute('data-remind', 'none')
    await expect(pill).toHaveAttribute('data-has-time', 'false')
    await expect(pill.locator('.date-mention-label')).toHaveText('Today')
    await expect(page.locator(TYPING)).toHaveCount(0)
  })

  test('Tab through a typed time commits a pill that keeps the time', async ({ page }) => {
    await openNote(page, uniqueLabel('Tab time pill'))

    await typeInEditor(page, '@today 12')
    await expect(page.locator(GHOST)).toHaveText(':00')

    await page.keyboard.press('Tab') // fill → "@today 12:00"
    expect(await editorText(page)).toBe('@today 12:00')

    await page.keyboard.press('Tab') // commit pill
    const pill = page.locator(PILL).first()
    await expect(pill).toBeVisible()
    await expect(pill).toHaveAttribute('data-has-time', 'true')
  })

  test('shows no ghost or highlight for a non-date mention', async ({ page }) => {
    await openNote(page, uniqueLabel('Note mention'))

    await typeInEditor(page, '@meeting')
    await expect(page.locator(GHOST)).toHaveCount(0)
    await expect(page.locator(TYPING)).toHaveCount(0)
  })
})
