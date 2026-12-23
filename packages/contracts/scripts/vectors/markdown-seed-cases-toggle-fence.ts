/**
 * More inputs for the `markdown-seed.json` class, in
 * [`MARKDOWN_SEED_CASES`](./markdown-seed-cases.ts): the colour marker line
 * above a toggle (`splitMarkdownByToggles` pops it, `parseToggleSegment`
 * spreads it into the toggle's props), the alignment marker that is not
 * popped, and marker lines inside a code fence, which
 * `parseContentWithMarkers` reads as markers all the same.
 */

const TOGGLE = '<details data-memry-toggle>\n<summary>More</summary>\n\nbody\n\n</details>'
const OPEN_TOGGLE =
  '<details data-memry-toggle open>\n<summary>More</summary>\n\nbody\n\n</details>'

export const MARKDOWN_SEED_TOGGLE_FENCE_CASES: ReadonlyArray<{
  name: string
  markdown: string
  pins: string
}> = [
  {
    name: 'toggle colour: a text colour above a toggle',
    markdown: `intro\n<!-- colors:{"textColor":"red"} -->\n${TOGGLE}\n\nafter`,
    pins: 'the marker is no paragraph text: the toggle takes the text colour'
  },
  {
    name: 'toggle colour: a background colour above a toggle',
    markdown: `<!-- colors:{"backgroundColor":"blue"} -->\n${TOGGLE}`,
    pins: 'a marker at the start of the text sets the background of the toggle under it'
  },
  {
    name: 'toggle colour: both colours above an open toggle',
    markdown: `<!-- colors:{"textColor":"red","backgroundColor":"blue"} -->\n${OPEN_TOGGLE}`,
    pins: 'the colours and `open` are the toggle props together'
  },
  {
    name: 'toggle colour: a coloured toggle inside a coloured toggle',
    markdown:
      '<!-- colors:{"textColor":"green"} -->\n<details data-memry-toggle open>\n<summary>Outer</summary>\n\nlead\n\n<!-- colors:{"backgroundColor":"gray"} -->\n<details data-memry-toggle>\n<summary>Inner</summary>\n\ndeep\n\n</details>\n\n</details>',
    pins: 'each toggle takes the marker above its own opening line, in the body too'
  },
  {
    name: 'toggle colour: blank lines between the marker and the toggle',
    markdown: `before\n\n<!-- colors:{"textColor":"red"} -->\n\n\n\n${TOGGLE}`,
    pins: 'the marker is popped across the blanks, which stay the gap before the toggle'
  },
  {
    name: 'toggle colour: a marker above each of two toggles',
    markdown: `<!-- colors:{"textColor":"red"} -->\n${TOGGLE}\n<!-- colors:{"textColor":"blue"} -->\n${TOGGLE}`,
    pins: 'two toggles, each with its own colour'
  },
  {
    name: 'toggle colour: stacked markers above a toggle',
    markdown: `<!-- colors:{"textColor":"red"} -->\n<!-- colors:{"textColor":"blue"} -->\n${TOGGLE}`,
    pins: 'only the marker nearest the toggle is popped, and the one above it is a pending marker with no block after it'
  },
  {
    name: 'toggle colour: an empty colour object above a toggle',
    markdown: `<!-- colors:{} -->\n${TOGGLE}`,
    pins: 'a marker that sets nothing is still popped'
  },
  {
    name: 'toggle colour: an alignment marker above a toggle',
    markdown: `<!-- align:center -->\n${TOGGLE}`,
    pins: 'only a colour marker is popped, so the alignment marker has no block after it and is dropped'
  },
  {
    name: 'toggle colour: a colour above an alignment marker above a toggle',
    markdown: `<!-- colors:{"textColor":"red"} -->\n<!-- align:center -->\n${TOGGLE}`,
    pins: 'the nearest line is the alignment marker, so nothing is popped and both markers are dropped'
  },
  {
    name: 'toggle colour: a coloured toggle after a coloured paragraph',
    markdown: `<!-- colors:{"textColor":"red"} -->\npara\n\n<!-- colors:{"textColor":"blue"} -->\n${TOGGLE}`,
    pins: 'the paragraph and the toggle each take their own marker'
  },
  {
    name: 'fence marker: a colour marker line inside a code fence',
    markdown: '```\n<!-- colors:{"textColor":"red"} -->\ncode\n```\n\nafter',
    pins: 'a marker line inside a fence is read as a marker, not as code'
  },
  {
    name: 'fence marker: an alignment marker line inside a code fence',
    markdown: '```\n<!-- align:center -->\ncode\n```\n\nafter',
    pins: 'an alignment marker line inside a fence is read as a marker, not as code'
  },
  {
    name: 'fence marker: a colour marker line as the only fence line',
    markdown: '```js\ncode\n<!-- colors:{"backgroundColor":"blue"} -->\n```\n\nafter',
    pins: 'a marker line last in a fence'
  },
  {
    name: 'fence marker: blank lines and an alignment marker inside a fence',
    markdown: '```\na\n\n<!-- align:right -->\n\nb\n```\nafter',
    pins: 'a marker line between blank lines in a fence: the fence splits at it, and the marker sets the block after it'
  },
  {
    name: 'fence marker: a colour marker line and a heading inside a tilde fence',
    markdown: '~~~\n<!-- colors:{"textColor":"red"} -->\n# h\n~~~\n\nafter',
    pins: 'a tilde fence read the same way, with a heading line under the marker'
  },
  {
    name: 'fence marker: a marker line directly after a list item and as the last fence line',
    markdown: '- a\n```\n<!-- colors:{"textColor":"red"} -->\n```',
    pins: 'a marker line whose fence closes right after it'
  },
  {
    name: 'fence marker: two marker lines stacked inside a fence',
    markdown: '```\n<!-- colors:{"textColor":"red"} -->\n<!-- align:center -->\ncode\n```\n\nafter',
    pins: 'both markers set the block after them, as outside a fence'
  },
  {
    name: 'fence marker: a marker line last in a fence that never closes',
    markdown: '```\ncode\n<!-- align:center -->',
    pins: 'a marker with no block after it is dropped'
  },
  {
    name: 'fence marker: two blank lines and a marker line inside a fence',
    markdown: '```\na\n\n\n<!-- colors:{"textColor":"red"} -->\nb\n```',
    pins: 'the lines above a marker line in a fence end in blank lines, which the fence keeps but for the newline that ends the text'
  },
  {
    name: 'fence marker: three blank lines and a marker line inside a fence',
    markdown: '```\na\n\n\n\n<!-- align:right -->\nb\n```',
    pins: 'the newlines that end the lines above the marker are all dropped, however many'
  },
  {
    name: 'fence marker: a spaces-only line and a marker line inside a fence',
    markdown: '```\na\n  \n<!-- align:right -->\nb\n```',
    pins: 'a spaces-only line stays in the code: only newlines are dropped at the end'
  },
  {
    name: 'fence marker: a tab line, a blank line and a marker line inside a fence',
    markdown: '```\na\n\t\n\n<!-- align:right -->\nb\n```',
    pins: 'a tab-only line stays, and the blank line after it goes'
  },
  {
    name: 'fence marker: only blank lines then a marker line inside a fence',
    markdown: '```\n\n\n<!-- align:right -->\nb\n```',
    pins: 'a fence holding only blank lines above the marker is an empty code block'
  },
  {
    name: 'fence marker: trailing spaces and a blank line above a marker line inside a fence',
    markdown: '```\na  \n\n<!-- align:right -->\nb\n```',
    pins: 'trailing spaces on the last code line stay'
  },
  {
    name: 'fence marker: a blank line above a marker line inside an indented fence',
    markdown: '   ```\n   a\n\n<!-- align:right -->\nb\n```',
    pins: 'an indented fence opener, a blank line, then a marker line'
  },
  {
    name: 'fence marker: a blank line above a marker line inside a tilde fence with a language',
    markdown: '~~~ts\nlet a\n\n<!-- align:right -->\nb\n~~~',
    pins: 'a tilde fence with a language, a blank line, then a marker line'
  },
  {
    name: 'fence marker: a marker line inside a fence under a list item',
    markdown: '- a\n  ```\n  <!-- colors:{"textColor":"red"} -->\n  code\n  ```\n\nafter',
    pins: 'a marker line inside a fence indented under a list item'
  },
  {
    name: 'toggle colour: a colour marker that is not JSON above a toggle',
    markdown: `<!-- colors:{nope} -->\n${TOGGLE}`,
    pins: 'a marker the regex takes and JSON does not is popped and its colours dropped, which the seed keeps as literal text'
  },
  {
    name: 'toggle colour: a colour marker with a non-string value above a toggle',
    markdown: `<!-- colors:{"textColor":5} -->\n${TOGGLE}`,
    pins: 'a colour that is no string is spread into the props, which the seed keeps as literal text'
  },
  {
    name: 'fence marker: a marker line inside a fence in a toggle body',
    markdown:
      '<details data-memry-toggle>\n<summary>More</summary>\n\n```\n<!-- colors:{"textColor":"red"} -->\ncode\n```\n\n</details>',
    pins: 'a marker line inside a fence in a toggle body'
  },
  {
    name: 'fence marker: a marker line inside a fence before a toggle',
    markdown: `\`\`\`\n<!-- colors:{"textColor":"red"} -->\ncode\n\`\`\`\n${TOGGLE}`,
    pins: 'a fence closes before the toggle, so the marker in it is not the line above the toggle'
  },
  {
    name: 'fence marker: a marker line inside a fence that never closes, then a toggle',
    markdown: `\`\`\`\n<!-- colors:{"textColor":"red"} -->\n${TOGGLE}`,
    pins: 'a toggle inside an open fence is code, with a marker line above it'
  }
]
