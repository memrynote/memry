// Native labels can be passed through to the renderer or built from a local literal.
// Expand arguments from source, never descendants from the English dictionary.
export function nativeKeys(source) {
  const keys = []
  const add = (match, prefix = '', group = 1, offset = 0) => {
    keys.push({ key: prefix + match[group], index: offset + match.indices[group][0] - 1 })
  }
  const code = source.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (part) =>
    part.startsWith('/') ? part.replace(/[^\n]/g, ' ') : part
  )
  for (const literal of code.matchAll(/"([a-z]+:[\w-]+(?:\.[\w-]+)*)"/dg)) add(literal)

  // ImportDialog translates these fields with useT('settings').
  const labels =
    /\b(?:(?:description_key|label_key|choose_label_key|folder_hint_key):\s*(?:Some\(\s*)?|count\(\s*)"(import\.(?:sources|stats|dialog)\.[\w.-]+)"/dg
  for (const label of code.matchAll(labels)) add(label, 'settings:')

  const macros =
    /macro_rules!\s+(\w+)\s*\{\s*\(\$(\w+):literal\)\s*=>\s*\{\s*concat!\("([a-z]+:[\w.-]+\.)",\s*\$\2\)/g
  for (const [, name, , prefix] of code.matchAll(macros)) {
    for (const call of code.matchAll(new RegExp('\\b' + name + '!\\("([\\w.-]+)"\\)', 'dg'))) {
      add(call, prefix)
    }
  }

  const closures =
    /^([ \t]*)let (\w+) = \|(\w+): &str[^|\n]*\|\s*(?:\{\s*i18n::t\(\s*\w+,\s*&)?format!\("([a-z]+:[\w.-]+\.)\{\3\}"\)/gm
  for (const binding of code.matchAll(closures)) {
    const [, indent, name, , prefix] = binding
    const offset = binding.index + binding[0].length
    // A less-indented closing brace ends this rustfmt block, not the closure's own brace.
    const end = new RegExp('^ {0,' + Math.max(0, indent.length - 1) + '}\\}', 'm')
    const body = code.slice(offset).split(end, 1)[0]
    const calls = new RegExp('(?<![\\w.:])' + name + '\\(\\s*"([\\w.-]+)"', 'dg')
    for (const call of body.matchAll(calls)) add(call, prefix, 1, offset)

    // Reminder target: kind @ ("note" | "task") => text(kind).
    const arms = /(\w+)\s*@\s*\(("[\w.-]+"(?:\s*\|\s*"[\w.-]+")*)\)\s*=>\s*(\w+)\(\1\)/dg
    for (const arm of body.matchAll(arms)) {
      if (arm[3] !== name) continue
      for (const item of arm[2].matchAll(/"([\w.-]+)"/dg)) {
        add(item, prefix, 1, offset + arm.indices[2][0])
      }
    }

    // The vault dialog selects a pair of keys before translating each one.
    const pairs = /let \((\w+),\s*(\w+)\) = match \w+ \{([^{}]+)\};/dg
    for (const pair of body.matchAll(pairs)) {
      const rest = body.slice(pair.index + pair[0].length)
      for (const choice of pair[3].matchAll(/=>\s*\("([\w.-]+)",\s*"([\w.-]+)"\)/dg)) {
        for (const i of [1, 2]) {
          if (new RegExp('\\b' + name + '\\(' + pair[i] + '[,)]').test(rest)) {
            add(choice, prefix, i, offset + pair.indices[3][0])
          }
        }
      }
    }
  }
  return keys.toSorted((a, b) => a.index - b.index)
}
