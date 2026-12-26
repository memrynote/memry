import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { scanSourceFiles } from './scan-source.mjs'

test('checks only concrete native key arguments, including missing leaves', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'native-keys-')), 'consumer.rs')
  writeFileSync(
    file,
    `
macro_rules! key {
    ($rest:literal) => {
        concat!("notes:tagFields.presets.", $rest)
    };
}
const N: &str = key!("person.fields.email");
const M: &str = key!("person.fields.missing");
fn prompt() {
    let t = |key: &str, args: &Args| {
        i18n::t(locale, &format!("system:dialog.obsidianVault.{key}"), args)
    };
    let (detail, copy) = match target {
        CopyTarget::Create(_) => ("detail", "missingCopy"),
    };
    let (detail, copy) = (t(detail, &names), t(copy, &none));
    t("message", &none);
    let other = ("title", "buttonCancel");
    // t("ignored", &none);
    /* "system:dialog.obsidianVault.buttonOpenOriginal" */
}
fn different() {
    t("buttonCopy", &none);
    let key = |k: &str| format!("errors:tagFields.{k}");
    key("duplicateField");
    key("noSuchField");
}
fn notice() {
    let text = |key: &str| {
        i18n::t(locale, &format!("system:notification.reminder.{key}"), &Args::new())
    };
    match kind {
        k @ ("note" | "missingKind") => text(k),
        _ => text("fallback"),
    }
}
let preview = Info {
    description_key: "import.sources.csv".to_owned(),
    folder_hint_key: Some("import.dialog.folderHint".to_owned()),
    choose_label_key: Some("import.dialog.missingButton".to_owned()),
    label_key: "import.stats.notes".to_owned(),
    unrelated: "import.sources.bear",
};
count(
    "import.stats.missingCount", 1
);
`
  )
  const result = scanSourceFiles({ paths: [file] })
  const missing = [
    'notes:tagFields.presets.person.fields.missing',
    'system:dialog.obsidianVault.missingCopy',
    'errors:tagFields.noSuchField',
    'system:notification.reminder.missingKind',
    'settings:import.dialog.missingButton',
    'settings:import.stats.missingCount'
  ]
  assert.deepEqual(
    result.missingKeys.map(({ key }) => key),
    missing
  )
  assert.deepEqual(
    result.usedKeys,
    [
      ...missing,
      'notes:tagFields.presets.person.fields.email',
      'system:dialog.obsidianVault.detail',
      'system:dialog.obsidianVault.message',
      'errors:tagFields.duplicateField',
      'system:notification.reminder.note',
      'system:notification.reminder.fallback',
      'settings:import.sources.csv',
      'settings:import.dialog.folderHint',
      'settings:import.stats.notes'
    ].toSorted()
  )
})
