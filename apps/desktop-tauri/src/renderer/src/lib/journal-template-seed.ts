/**
 * A journal day's first content from its template: random lines resolved,
 * tokens substituted. The journal page seeds an empty day it opens with this,
 * and "Move to journal day" seeds an empty target day before the moved block
 * lands, so the block goes below the template as on iOS
 * (`apps/ios/Memry/Features/Journal/JournalStore+Move.swift`).
 *
 * @module lib/journal-template-seed
 */

import { getI18n } from 'react-i18next'
import {
  applyJournalTemplate as applyTemplateTokens,
  type AppliedJournalTemplate
} from '@memry/domain-notes/journal'
import { getTemplate, type Template } from '@/services/templates-service'
import { journalService } from '@/services/journal-service'
import { notesService } from '@/services/notes-service'
import { settingsService } from '@/services/settings-service'
import { parseISODate } from '@/lib/journal-utils'
import { resolveJournalTemplateId } from '@/lib/journal-template-resolution'
import { resolveRandomLines } from '@/lib/journal-random-line'

/**
 * Seed text for a day from its template. The token substitution is
 * `@memry/domain-notes/journal`'s, shared with the iOS core through vectors;
 * only the locale formatting (`Intl`) happens here.
 */
function applyJournalTemplate(template: Template, date: string): AppliedJournalTemplate {
  const locale = getI18n().language || 'en-US'
  const dateObj = parseISODate(date)
  return applyTemplateTokens(template, date, {
    longDate: new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    }).format(dateObj),
    time: new Intl.DateTimeFormat(locale, {
      hour: 'numeric',
      minute: '2-digit'
    }).format(new Date()),
    dayOfWeek: new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(dateObj)
  })
}

/** The content, tags and properties `template` gives `date`. */
export async function journalTemplateSeed(
  template: Template,
  date: string
): Promise<AppliedJournalTemplate> {
  const content = await resolveRandomLines(template.content, async (title) => {
    const target = await notesService.resolveByTitle(title)
    if (!target) return null
    return (await notesService.get(target.id))?.content ?? null
  })
  return applyJournalTemplate({ ...template, content }, date)
}

/**
 * Creates `date`'s entry from its template when the day has no entry and a
 * template applies. Does nothing otherwise.
 */
export async function seedJournalDayFromTemplate(date: string): Promise<void> {
  if (await journalService.getEntry(date)) return
  const settings = await settingsService.getJournalSettings()
  const templateId = resolveJournalTemplateId(settings, date)
  if (!templateId) return
  const template = await getTemplate(templateId)
  if (!template) return
  const seed = await journalTemplateSeed(template, date)
  // The day may have been written while the template resolved.
  if (await journalService.getEntry(date)) return
  await journalService.createEntry({
    date,
    content: seed.content,
    tags: seed.tags,
    properties: seed.properties
  })
}
