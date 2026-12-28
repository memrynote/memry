import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'

import {
  checkAndroidStrings,
  decodeXmlEntities,
  extractFormatPlaceholders,
  stripXmlComments
} from './check-strings.mjs'

function writeFixtureFile(root, relPath, content) {
  const full = join(root, relPath)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

function createMinimalFixture() {
  const root = mkdtempSync(join(tmpdir(), 'android-strings-check-'))

  writeFixtureFile(
    root,
    'apps/ios/Memry/Features/Settings/GeneralScreen.swift',
    `enum Languages {
    static let all = ["ar", "en", "fil", "no", "tr", "zh-CN", "zh-TW"]
}\n`
  )
  writeFixtureFile(
    root,
    'packages/contracts/src/locale-api.ts',
    `export const LocaleSchema = z.enum(['ar', 'en', 'fil', 'no', 'tr', 'zh-CN', 'zh-TW'])\n`
  )
  writeFixtureFile(
    root,
    'apps/android/app/src/main/kotlin/com/memrynote/app/core/AppLocales.kt',
    `object AppLocales {
    val all = listOf(
        AppLanguage("ar", "ar", "ar", "العربية"),
        AppLanguage("en", "en", null, "English"),
        AppLanguage("fil", "fil", "b+fil", "Filipino"),
        AppLanguage("no", "nb", "nb", "Norsk"),
        AppLanguage("tr", "tr", "tr", "Türkçe"),
        AppLanguage("zh-CN", "zh-Hans", "b+zh+Hans", "简体中文"),
        AppLanguage("zh-TW", "zh-Hant", "b+zh+Hant", "繁體中文")
    )
}\n`
  )
  writeFixtureFile(
    root,
    'apps/android/app/build.gradle.kts',
    `android {
    androidResources {
        generateLocaleConfig = true
        localeFilters += listOf("ar", "en", "b+fil", "nb", "tr", "b+zh+Hans", "b+zh+Hant", "en-rXA", "ar-rXB")
    }
    buildTypes {
        getByName("debug") {
            isPseudoLocalesEnabled = true
        }
    }
}\n`
  )
  writeFixtureFile(
    root,
    'apps/android/app/src/main/res/resources.properties',
    `unqualifiedResLocale=en\n`
  )

  writeFixtureFile(
    root,
    'apps/android/app/src/main/res/values/strings.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name" translatable="false">MemryNote</string>
    <string name="greeting">Hello %1$s (%2$d)</string>
    <plurals name="items">
        <item quantity="one">%1$d item</item>
        <item quantity="other">%1$d items</item>
    </plurals>
</resources>\n`
  )

  const localizedPlurals = {
    ar: `        <item quantity="zero">%1$d عنصر</item>
        <item quantity="one">%1$d عنصر</item>
        <item quantity="two">%1$d عنصر</item>
        <item quantity="few">%1$d عناصر</item>
        <item quantity="many">%1$d عنصرًا</item>
        <item quantity="other">%1$d عنصر</item>`,
    'b+fil': `        <item quantity="one">%1$d item</item>
        <item quantity="other">%1$d na item</item>`,
    nb: `        <item quantity="one">%1$d element</item>
        <item quantity="other">%1$d elementer</item>`,
    tr: `        <item quantity="one">%1$d öğe</item>
        <item quantity="other">%1$d öğe</item>`,
    'b+zh+Hans': `        <item quantity="other">%1$d 项</item>`,
    'b+zh+Hant': `        <item quantity="other">%1$d 項</item>`
  }

  for (const [qualifier, pluralBody] of Object.entries(localizedPlurals)) {
    writeFixtureFile(
      root,
      `apps/android/app/src/main/res/values-${qualifier}/strings.xml`,
      `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="greeting">Hi %2$d %1$s</string>
    <plurals name="items">
${pluralBody}
    </plurals>
</resources>\n`
    )
  }

  return root
}

describe('decodeXmlEntities and stripXmlComments', () => {
  it('decodes XML entities in a single pass without double-unescaping', () => {
    assert.equal(
      decodeXmlEntities('&amp;lt; &lt;tag&gt; &quot;hi&quot; &apos;ok&apos;'),
      '&lt; <tag> "hi" \'ok\''
    )
    assert.equal(decodeXmlEntities('&#37; &#x25;'), '% %')
  })

  it('strips XML comments including multiple and unclosed comments', () => {
    assert.equal(stripXmlComments('before<!-- one -->mid<!-- two -->after'), 'beforemidafter')
    assert.equal(stripXmlComments('keep<!-- unclosed'), 'keep')
  })
})

describe('extractFormatPlaceholders', () => {
  it('normalizes reordered positional placeholders and ignores escaped percent signs', () => {
    const parsed = extractFormatPlaceholders('%2$d%% of %1$s')
    assert.deepEqual(parsed.invalid, [])
    assert.deepEqual(parsed.specs, [
      [1, 's'],
      [2, 'd']
    ])
  })

  it('supports format width, precision, and flag modifiers', () => {
    const parsed = extractFormatPlaceholders('%1$02d:%2$02d (%3$.1f%%)')
    assert.deepEqual(parsed.invalid, [])
    assert.deepEqual(parsed.specs, [
      [1, 'd'],
      [2, 'd'],
      [3, 'f']
    ])
  })

  it('rejects leaked iOS format specifiers', () => {
    const parsed = extractFormatPlaceholders('Hello %@ (%lld)')
    assert.equal(parsed.invalid.length, 2)
  })
})

describe('checkAndroidStrings', () => {
  it('passes on the real repository', () => {
    const result = checkAndroidStrings()
    assert.equal(result.ok, true, result.errors.join('\n'))
    assert.equal(result.localeCount, 32)
    assert.ok(result.stringCount > 400)
    assert.ok(result.pluralCount >= 4)
  })

  it('passes on a valid minimal fixture including reordered arguments', () => {
    const root = createMinimalFixture()
    try {
      const result = checkAndroidStrings({ repoRoot: root })
      assert.equal(result.ok, true, result.errors.join('\n'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails when a translation is missing in one locale', () => {
    const root = createMinimalFixture()
    try {
      writeFixtureFile(
        root,
        'apps/android/app/src/main/res/values-tr/strings.xml',
        `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <plurals name="items">
        <item quantity="one">%1$d öğe</item>
        <item quantity="other">%1$d öğe</item>
    </plurals>
</resources>\n`
      )
      const result = checkAndroidStrings({ repoRoot: root })
      assert.equal(result.ok, false)
      assert.ok(
        result.errors.some((e) =>
          e.includes('values-tr: missing translation for string "greeting"')
        ),
        result.errors.join('\n')
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails on incompatible placeholder types or counts', () => {
    const root = createMinimalFixture()
    try {
      writeFixtureFile(
        root,
        'apps/android/app/src/main/res/values-nb/strings.xml',
        `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="greeting">Hei %1$d (%2$s)</string>
    <plurals name="items">
        <item quantity="one">%1$d element</item>
        <item quantity="other">%1$d elementer</item>
    </plurals>
</resources>\n`
      )
      const result = checkAndroidStrings({ repoRoot: root })
      assert.equal(result.ok, false)
      assert.ok(
        result.errors.some((e) => e.includes('values-nb/strings.xml: "greeting" placeholders')),
        result.errors.join('\n')
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails when a required Arabic plural quantity is missing', () => {
    const root = createMinimalFixture()
    try {
      writeFixtureFile(
        root,
        'apps/android/app/src/main/res/values-ar/strings.xml',
        `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="greeting">مرحبا %1$s (%2$d)</string>
    <plurals name="items">
        <item quantity="one">%1$d عنصر</item>
        <item quantity="other">%1$d عنصر</item>
    </plurals>
</resources>\n`
      )
      const result = checkAndroidStrings({ repoRoot: root })
      assert.equal(result.ok, false)
      assert.ok(
        result.errors.some((e) =>
          e.includes('values-ar/strings.xml: plurals "items" missing quantity "few"')
        ),
        result.errors.join('\n')
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails on unsupported picker entries and dropped debug pseudolocales', () => {
    const root = createMinimalFixture()
    try {
      writeFixtureFile(
        root,
        'apps/android/app/src/main/kotlin/com/memrynote/app/core/AppLocales.kt',
        `object AppLocales {
    val all = listOf(
        AppLanguage("ar", "ar", "ar", "العربية"),
        AppLanguage("en", "en", null, "English"),
        AppLanguage("fil", "fil", "b+fil", "Filipino"),
        AppLanguage("no", "nb", "nb", "Norsk"),
        AppLanguage("tr", "tr", "tr", "Türkçe"),
        AppLanguage("zh-CN", "zh-Hans", "b+zh+Hans", "简体中文"),
        AppLanguage("zh-TW", "zh-Hant", "b+zh+Hant", "繁體中文"),
        AppLanguage("zz", "zz", "zz", "Unsupported")
    )
}\n`
      )
      writeFixtureFile(
        root,
        'apps/android/app/build.gradle.kts',
        `android {
    androidResources {
        generateLocaleConfig = true
        localeFilters += listOf("ar", "en", "b+fil", "nb", "tr", "b+zh+Hans", "b+zh+Hant")
    }
    buildTypes {
        getByName("debug") {
            isPseudoLocalesEnabled = false
        }
    }
}\n`
      )
      const result = checkAndroidStrings({ repoRoot: root })
      assert.equal(result.ok, false)
      assert.ok(
        result.errors.some((e) => e.includes('AppLocales.kt: unsupported picker entry "zz"')),
        result.errors.join('\n')
      )
      assert.ok(
        result.errors.some((e) => e.includes('localeFilters missing "en-rXA"')),
        result.errors.join('\n')
      )
      assert.ok(
        result.errors.some((e) => e.includes('isPseudoLocalesEnabled = true')),
        result.errors.join('\n')
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
