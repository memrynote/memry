// Writes apps/ios/Memry/Resources/emoji.json and
// apps/android/app/src/main/assets/emoji.json from the same @emoji-mart/data
// set the desktop picker uses, so every picker offers the same emoji.
//
//   node scripts/generate-ios-emoji-data.mjs
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(root, 'apps/desktop/package.json'))
const data = require('@emoji-mart/data/sets/15/native.json')

// [category id, emoji, search text]; the text is lowercased name + keywords.
const categories = data.categories.map((category) => ({
  id: category.id,
  emojis: category.emojis.flatMap((id) => {
    const emoji = data.emojis[id]
    const native = emoji?.skins?.[0]?.native
    if (!native) return []
    const text = [emoji.name, ...(emoji.keywords ?? [])].join(' ').toLowerCase()
    return [[native, text]]
  })
}))

const payload = JSON.stringify(categories)
const outputs = [
  path.join(root, 'apps/ios/Memry/Resources/emoji.json'),
  path.join(root, 'apps/android/app/src/main/assets/emoji.json')
]
for (const out of outputs) {
  mkdirSync(path.dirname(out), { recursive: true })
  writeFileSync(out, payload)
}
execFileSync('pnpm', ['exec', 'oxfmt', ...outputs], { cwd: root, stdio: 'inherit' })
const count = categories.reduce((n, c) => n + c.emojis.length, 0)
for (const out of outputs) {
  console.log(`wrote ${count} emoji to ${out}`)
}
