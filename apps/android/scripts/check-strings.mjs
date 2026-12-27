#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

const EXPECTED_PSEUDOLOCALES = new Set(['en-rXA', 'ar-rXB'])

// CLDR integer cardinal plural quantities expected per Android resource qualifier.
export const REQUIRED_PLURAL_QUANTITIES = Object.freeze({
  ar: ['zero', 'one', 'two', 'few', 'many', 'other'],
  cs: ['one', 'few', 'many', 'other'],
  da: ['one', 'other'],
  de: ['one', 'other'],
  el: ['one', 'other'],
  es: ['one', 'many', 'other'],
  fi: ['one', 'other'],
  'b+fil': ['one', 'other'],
  fr: ['one', 'many', 'other'],
  iw: ['one', 'two', 'other'],
  hr: ['one', 'few', 'other'],
  hu: ['one', 'other'],
  in: ['other'],
  it: ['one', 'many', 'other'],
  ja: ['other'],
  ko: ['other'],
  ms: ['other'],
  nb: ['one', 'other'],
  nl: ['one', 'other'],
  pl: ['one', 'few', 'many', 'other'],
  pt: ['one', 'many', 'other'],
  ro: ['one', 'few', 'other'],
  ru: ['one', 'few', 'many', 'other'],
  sk: ['one', 'few', 'many', 'other'],
  sv: ['one', 'other'],
  th: ['other'],
  tr: ['one', 'other'],
  uk: ['one', 'few', 'many', 'other'],
  vi: ['other'],
  'b+zh+Hans': ['other'],
  'b+zh+Hant': ['other']
})

// Expected Android BCP-47 tag and resource qualifier overrides for synced codes that differ.
const EXPECTED_LOCALE_MAPPINGS = Object.freeze({
  en: { bcp47Tag: 'en', resourceQualifier: null, gradleFilter: 'en' },
  fil: { bcp47Tag: 'fil', resourceQualifier: 'b+fil', gradleFilter: 'b+fil' },
  he: { bcp47Tag: 'he', resourceQualifier: 'iw', gradleFilter: 'iw' },
  id: { bcp47Tag: 'id', resourceQualifier: 'in', gradleFilter: 'in' },
  no: { bcp47Tag: 'nb', resourceQualifier: 'nb', gradleFilter: 'nb' },
  'zh-CN': { bcp47Tag: 'zh-Hans', resourceQualifier: 'b+zh+Hans', gradleFilter: 'b+zh+Hans' },
  'zh-TW': { bcp47Tag: 'zh-Hant', resourceQualifier: 'b+zh+Hant', gradleFilter: 'b+zh+Hant' }
})

function expectedMappingFor(syncedCode) {
  if (Object.hasOwn(EXPECTED_LOCALE_MAPPINGS, syncedCode)) {
    return EXPECTED_LOCALE_MAPPINGS[syncedCode]
  }
  return { bcp47Tag: syncedCode, resourceQualifier: syncedCode, gradleFilter: syncedCode }
}

function parseIosLanguages(source) {
  const match = /enum\s+Languages\s*\{[\s\S]*?static\s+let\s+all\s*=\s*\[([\s\S]*?)\]/.exec(source)
  if (!match) {
    throw new Error('Could not find Languages.all in GeneralScreen.swift')
  }
  return Array.from(match[1].matchAll(/"([^"]+)"/g), ([, code]) => code)
}

function parseDesktopLocales(source) {
  const match = /LocaleSchema\s*=\s*z\.enum\(\[([\s\S]*?)\]\)/.exec(source)
  if (!match) {
    throw new Error('Could not find LocaleSchema in locale-api.ts')
  }
  return Array.from(match[1].matchAll(/'([^']+)'/g), ([, code]) => code)
}

function parseAppLocales(source) {
  const entries = []
  const pattern =
    /AppLanguage\(\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*(null|"([^"]+)")\s*,\s*"([^"]+)"\s*\)/g
  for (const match of source.matchAll(pattern)) {
    entries.push({
      syncedCode: match[1],
      bcp47Tag: match[2],
      resourceQualifier: match[3] === 'null' ? null : match[4],
      nativeName: match[5]
    })
  }
  return entries
}

function parseGradleLocaleFilters(source) {
  const match = /localeFilters\s*\+=\s*listOf\(([\s\S]*?)\)/.exec(source)
  if (!match) return null
  return Array.from(match[1].matchAll(/"([^"]+)"/g), ([, code]) => code)
}

export function stripXmlComments(xml) {
  let result = ''
  let cursor = 0
  while (cursor < xml.length) {
    const start = xml.indexOf('<!--', cursor)
    if (start === -1) {
      result += xml.slice(cursor)
      break
    }
    result += xml.slice(cursor, start)
    const end = xml.indexOf('-->', start + 4)
    if (end === -1) break
    cursor = end + 3
  }
  return result
}

const XML_NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'"
})

export function decodeXmlEntities(text) {
  return text.replace(/&(amp|lt|gt|quot|apos|#x[0-9a-fA-F]+|#[0-9]+);/g, (match, entity) => {
    if (Object.hasOwn(XML_NAMED_ENTITIES, entity)) {
      return XML_NAMED_ENTITIES[entity]
    }
    const codePoint = entity.startsWith('#x')
      ? Number.parseInt(entity.slice(2), 16)
      : Number.parseInt(entity.slice(1), 10)
    if (Number.isNaN(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
      return match
    }
    return String.fromCodePoint(codePoint)
  })
}

export function extractFormatPlaceholders(rawValue) {
  const cleaned = decodeXmlEntities(rawValue).replaceAll('%%', '')
  const invalid = []
  const placeholders = new Map()
  let implicitIndex = 0

  for (const match of cleaned.matchAll(/%(?:(\d+)\$)?(?:[-+# 0,(]*\d*(?:\.\d+)?)?([a-zA-Z@]+)/g)) {
    const [, posRaw, conversion] = match
    if (conversion === '@' || conversion === 'lld' || conversion === 'ld' || conversion === 'li') {
      invalid.push(`iOS format specifier "${match[0]}"`)
      continue
    }
    if (!/^[sdifuxXeEgGcbh]$/.test(conversion)) {
      invalid.push(`unsupported specifier "${match[0]}"`)
      continue
    }
    const index = posRaw ? Number(posRaw) : ++implicitIndex
    const existing = placeholders.get(index)
    if (existing && existing !== conversion) {
      invalid.push(`conflicting types for argument ${index}: ${existing} vs ${conversion}`)
    } else {
      placeholders.set(index, conversion)
    }
  }

  // Flag bare trailing or stray unescaped percent signs (e.g. "50% done")
  const stripped = cleaned.replace(/%(?:\d+\$)?(?:[-+# 0,(]*\d*(?:\.\d+)?)?[a-zA-Z@]+/g, '')
  if (stripped.includes('%')) {
    invalid.push('unescaped "%" character')
  }

  return {
    invalid,
    specs: [...placeholders.entries()].toSorted((a, b) => a[0] - b[0])
  }
}

function hasUnescapedSingleQuote(rawValue) {
  // Double-quoted Android resource strings permit unescaped single quotes.
  const trimmed = rawValue.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return false
  }
  for (let i = 0; i < rawValue.length; i += 1) {
    if (rawValue[i] !== "'") continue
    let backslashes = 0
    for (let j = i - 1; j >= 0 && rawValue[j] === '\\'; j -= 1) {
      backslashes += 1
    }
    if (backslashes % 2 === 0) return true
  }
  return false
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function parseStringsDir(dirPath, errors) {
  const strings = new Map()
  const nonTranslatable = new Set()
  const plurals = new Map()
  if (!existsSync(dirPath)) return { strings, nonTranslatable, plurals, fileCount: 0 }

  const files = readdirSync(dirPath)
    .filter((name) => /^strings(?:_[^.]+)?\.xml$/.test(name))
    .toSorted(compareStrings)

  for (const file of files) {
    const fullPath = join(dirPath, file)
    const content = stripXmlComments(readFileSync(fullPath, 'utf8'))

    for (const match of content.matchAll(/<string\s+([^>]*)>([\s\S]*?)<\/string>/g)) {
      const attrs = match[1]
      const value = match[2]
      const nameMatch = /\bname="([^"]+)"/.exec(attrs)
      if (!nameMatch) {
        errors.push(`${fullPath}: <string> missing name attribute`)
        continue
      }
      const name = nameMatch[1]
      const translatable = !/\btranslatable="false"/.test(attrs)
      if (strings.has(name) || nonTranslatable.has(name)) {
        errors.push(`${fullPath}: duplicate string key "${name}"`)
        continue
      }
      if (!translatable) {
        nonTranslatable.add(name)
        continue
      }
      strings.set(name, { file, value })
    }

    for (const match of content.matchAll(/<plurals\s+([^>]*)>([\s\S]*?)<\/plurals>/g)) {
      const attrs = match[1]
      const body = match[2]
      const nameMatch = /\bname="([^"]+)"/.exec(attrs)
      if (!nameMatch) {
        errors.push(`${fullPath}: <plurals> missing name attribute`)
        continue
      }
      const name = nameMatch[1]
      if (plurals.has(name)) {
        errors.push(`${fullPath}: duplicate plurals key "${name}"`)
        continue
      }
      const items = new Map()
      for (const itemMatch of body.matchAll(
        /<item\s+quantity="([^"]+)"[^>]*>([\s\S]*?)<\/item>/g
      )) {
        const [, quantity, value] = itemMatch
        if (items.has(quantity)) {
          errors.push(`${fullPath}: duplicate quantity "${quantity}" in plurals "${name}"`)
          continue
        }
        items.set(quantity, value)
      }
      plurals.set(name, { file, items })
    }
  }

  return { strings, nonTranslatable, plurals, fileCount: files.length }
}

function sameSpecs(a, b) {
  if (a.length !== b.length) return false
  return a.every(([idx, type], i) => idx === b[i][0] && type === b[i][1])
}

function formatSpecs(specs) {
  return specs.map(([idx, type]) => `%${idx}$${type}`).join(', ') || '(none)'
}

function validateLocaleRegistries(repoRoot, errors) {
  const iosPath = join(repoRoot, 'apps/ios/Memry/Features/Settings/GeneralScreen.swift')
  const contractsPath = join(repoRoot, 'packages/contracts/src/locale-api.ts')
  const androidLocalesPath = join(
    repoRoot,
    'apps/android/app/src/main/kotlin/com/memrynote/app/core/AppLocales.kt'
  )
  const gradlePath = join(repoRoot, 'apps/android/app/build.gradle.kts')
  const resourcesPropertiesPath = join(
    repoRoot,
    'apps/android/app/src/main/res/resources.properties'
  )

  const iosCodes = parseIosLanguages(readFileSync(iosPath, 'utf8'))
  const desktopCodes = parseDesktopLocales(readFileSync(contractsPath, 'utf8'))
  const iosSet = new Set(iosCodes)
  const desktopSet = new Set(desktopCodes)

  for (const code of iosSet) {
    if (!desktopSet.has(code)) {
      errors.push(`picker drift: "${code}" is in GeneralScreen.swift but missing in locale-api.ts`)
    }
  }
  for (const code of desktopSet) {
    if (!iosSet.has(code)) {
      errors.push(`picker drift: "${code}" is in locale-api.ts but missing in GeneralScreen.swift`)
    }
  }

  const appLocales = parseAppLocales(readFileSync(androidLocalesPath, 'utf8'))
  const seenSynced = new Set()
  for (const entry of appLocales) {
    if (seenSynced.has(entry.syncedCode)) {
      errors.push(`AppLocales.kt: duplicate syncedCode "${entry.syncedCode}"`)
    }
    seenSynced.add(entry.syncedCode)
    if (!iosSet.has(entry.syncedCode)) {
      errors.push(`AppLocales.kt: unsupported picker entry "${entry.syncedCode}"`)
    }
    const expected = expectedMappingFor(entry.syncedCode)
    if (entry.bcp47Tag !== expected.bcp47Tag) {
      errors.push(
        `AppLocales.kt: "${entry.syncedCode}" bcp47Tag "${entry.bcp47Tag}" != expected "${expected.bcp47Tag}"`
      )
    }
    if (entry.resourceQualifier !== expected.resourceQualifier) {
      errors.push(
        `AppLocales.kt: "${entry.syncedCode}" resourceQualifier "${entry.resourceQualifier}" != expected "${expected.resourceQualifier}"`
      )
    }
  }
  for (const code of iosCodes) {
    if (!seenSynced.has(code)) {
      errors.push(`AppLocales.kt: missing picker language "${code}"`)
    }
  }

  const gradleSource = readFileSync(gradlePath, 'utf8')
  const filters = parseGradleLocaleFilters(gradleSource)
  if (!filters) {
    errors.push('build.gradle.kts: missing androidResources.localeFilters')
  } else {
    const filterSet = new Set(filters)
    const expectedFilters = new Set([
      ...iosCodes.map((code) => expectedMappingFor(code).gradleFilter),
      ...EXPECTED_PSEUDOLOCALES
    ])
    for (const expected of expectedFilters) {
      if (!filterSet.has(expected)) {
        errors.push(`build.gradle.kts: localeFilters missing "${expected}"`)
      }
    }
    for (const actual of filterSet) {
      if (!expectedFilters.has(actual)) {
        errors.push(`build.gradle.kts: unsupported localeFilters entry "${actual}"`)
      }
    }
  }
  if (!/generateLocaleConfig\s*=\s*true/.test(gradleSource)) {
    errors.push('build.gradle.kts: androidResources must set generateLocaleConfig = true')
  }
  if (!/isPseudoLocalesEnabled\s*=\s*true/.test(gradleSource)) {
    errors.push('build.gradle.kts: debug build must preserve isPseudoLocalesEnabled = true')
  }

  if (!existsSync(resourcesPropertiesPath)) {
    errors.push('res/resources.properties: file missing (required for generateLocaleConfig)')
  } else {
    const propsSource = readFileSync(resourcesPropertiesPath, 'utf8')
    if (!/^unqualifiedResLocale\s*=\s*en\s*$/m.test(propsSource)) {
      errors.push('res/resources.properties: must declare unqualifiedResLocale=en')
    }
  }

  return appLocales
}

function validateDefaultResources(resDir, errors) {
  const base = parseStringsDir(join(resDir, 'values'), errors)
  if (base.strings.size === 0) {
    errors.push('res/values: found no translatable <string> entries')
  }

  const baseStringSpecs = new Map()
  for (const [name, { file, value }] of base.strings) {
    if (value.trim().length === 0) {
      errors.push(`res/values/${file}: empty string "${name}"`)
    }
    if (hasUnescapedSingleQuote(value)) {
      errors.push(`res/values/${file}: unescaped single quote in "${name}"`)
    }
    const parsed = extractFormatPlaceholders(value)
    for (const problem of parsed.invalid) {
      errors.push(`res/values/${file}: "${name}" has ${problem}`)
    }
    baseStringSpecs.set(name, parsed.specs)
  }

  const basePluralSpecs = new Map()
  for (const [name, { file, items }] of base.plurals) {
    if (!items.has('one') || !items.has('other')) {
      errors.push(`res/values/${file}: plurals "${name}" must define at least "one" and "other"`)
    }
    const unionSpecs = new Map()
    for (const [quantity, value] of items) {
      if (value.trim().length === 0) {
        errors.push(`res/values/${file}: empty plurals "${name}[${quantity}]"`)
      }
      if (hasUnescapedSingleQuote(value)) {
        errors.push(`res/values/${file}: unescaped single quote in "${name}[${quantity}]"`)
      }
      const parsed = extractFormatPlaceholders(value)
      for (const problem of parsed.invalid) {
        errors.push(`res/values/${file}: "${name}[${quantity}]" has ${problem}`)
      }
      for (const [idx, type] of parsed.specs) {
        const prev = unionSpecs.get(idx)
        if (prev && prev !== type) {
          errors.push(`res/values/${file}: "${name}" has conflicting arg ${idx} types`)
        }
        unionSpecs.set(idx, type)
      }
    }
    basePluralSpecs.set(
      name,
      [...unionSpecs.entries()].toSorted((a, b) => a[0] - b[0])
    )
  }

  return { base, baseStringSpecs, basePluralSpecs }
}

function validateLocalizedDirectories(resDir, appLocales, baseData, errors) {
  const { base, baseStringSpecs, basePluralSpecs } = baseData
  const expectedQualifiers = new Set(
    appLocales.map((entry) => entry.resourceQualifier).filter((q) => q !== null)
  )

  const actualStringDirs = readdirSync(resDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('values-'))
    .map((entry) => entry.name.slice('values-'.length))
    .filter((qualifier) => {
      const dir = join(resDir, `values-${qualifier}`)
      return readdirSync(dir).some((name) => /^strings(?:_[^.]+)?\.xml$/.test(name))
    })

  for (const actual of actualStringDirs) {
    if (!expectedQualifiers.has(actual)) {
      errors.push(`res/values-${actual}: unsupported localized strings directory`)
    }
  }

  for (const qualifier of [...expectedQualifiers].toSorted(compareStrings)) {
    const dirName = `values-${qualifier}`
    const dirPath = join(resDir, dirName)
    if (!existsSync(dirPath)) {
      errors.push(`res/${dirName}: missing localized directory`)
      continue
    }

    const localized = parseStringsDir(dirPath, errors)
    for (const [name, expectedSpecs] of baseStringSpecs) {
      const entry = localized.strings.get(name)
      if (!entry) {
        errors.push(`res/${dirName}: missing translation for string "${name}"`)
        continue
      }
      if (entry.value.trim().length === 0) {
        errors.push(`res/${dirName}/${entry.file}: empty translation for "${name}"`)
        continue
      }
      if (hasUnescapedSingleQuote(entry.value)) {
        errors.push(`res/${dirName}/${entry.file}: unescaped single quote in "${name}"`)
      }
      const parsed = extractFormatPlaceholders(entry.value)
      for (const problem of parsed.invalid) {
        errors.push(`res/${dirName}/${entry.file}: "${name}" has ${problem}`)
      }
      if (!sameSpecs(parsed.specs, expectedSpecs)) {
        errors.push(
          `res/${dirName}/${entry.file}: "${name}" placeholders [${formatSpecs(parsed.specs)}] != expected [${formatSpecs(expectedSpecs)}]`
        )
      }
    }

    for (const [name, { file }] of localized.strings) {
      if (base.nonTranslatable.has(name)) {
        errors.push(`res/${dirName}/${file}: translates non-translatable key "${name}"`)
      } else if (!baseStringSpecs.has(name)) {
        errors.push(`res/${dirName}/${file}: extra translation key "${name}" not in res/values`)
      }
    }

    const requiredQuantities = REQUIRED_PLURAL_QUANTITIES[qualifier]
    if (!requiredQuantities) {
      errors.push(`check-strings: no CLDR plural quantity table for qualifier "${qualifier}"`)
      continue
    }
    const requiredSet = new Set(requiredQuantities)

    for (const [name, expectedSpecs] of basePluralSpecs) {
      const entry = localized.plurals.get(name)
      if (!entry) {
        errors.push(`res/${dirName}: missing translation for plurals "${name}"`)
        continue
      }
      for (const quantity of requiredQuantities) {
        if (!entry.items.has(quantity)) {
          errors.push(
            `res/${dirName}/${entry.file}: plurals "${name}" missing quantity "${quantity}"`
          )
        }
      }
      for (const [quantity, value] of entry.items) {
        if (!requiredSet.has(quantity)) {
          errors.push(
            `res/${dirName}/${entry.file}: plurals "${name}" has unused quantity "${quantity}"`
          )
        }
        if (value.trim().length === 0) {
          errors.push(`res/${dirName}/${entry.file}: empty plurals "${name}[${quantity}]"`)
          continue
        }
        if (hasUnescapedSingleQuote(value)) {
          errors.push(
            `res/${dirName}/${entry.file}: unescaped single quote in "${name}[${quantity}]"`
          )
        }
        const parsed = extractFormatPlaceholders(value)
        for (const problem of parsed.invalid) {
          errors.push(`res/${dirName}/${entry.file}: "${name}[${quantity}]" has ${problem}`)
        }
        const isExactSingular = quantity === 'one' || quantity === 'zero' || quantity === 'two'
        const specsAllowed =
          sameSpecs(parsed.specs, expectedSpecs) ||
          (isExactSingular && parsed.specs.length === 0 && expectedSpecs.length === 1)
        if (!specsAllowed) {
          errors.push(
            `res/${dirName}/${entry.file}: "${name}[${quantity}]" placeholders [${formatSpecs(parsed.specs)}] != expected [${formatSpecs(expectedSpecs)}]`
          )
        }
      }
    }

    for (const [name, { file }] of localized.plurals) {
      if (!basePluralSpecs.has(name)) {
        errors.push(`res/${dirName}/${file}: extra plurals key "${name}" not in res/values`)
      }
    }
  }
}

export function checkAndroidStrings({ repoRoot = REPO_ROOT } = {}) {
  const errors = []
  const appLocales = validateLocaleRegistries(repoRoot, errors)
  const resDir = join(repoRoot, 'apps/android/app/src/main/res')
  const baseData = validateDefaultResources(resDir, errors)
  validateLocalizedDirectories(resDir, appLocales, baseData, errors)
  return {
    ok: errors.length === 0,
    errors,
    localeCount: appLocales.length,
    stringCount: baseData.baseStringSpecs.size,
    pluralCount: baseData.basePluralSpecs.size
  }
}

function main() {
  const result = checkAndroidStrings()
  if (result.ok) {
    console.log(
      `android string check passed (${result.localeCount} locales, ${result.stringCount} strings, ${result.pluralCount} plurals)`
    )
    process.exit(0)
  }
  console.error(`android string check failed (${result.errors.length} issues):`)
  for (const error of result.errors.slice(0, 50)) {
    console.error(`- ${error}`)
  }
  if (result.errors.length > 50) {
    console.error(`... and ${result.errors.length - 50} more`)
  }
  process.exit(1)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
