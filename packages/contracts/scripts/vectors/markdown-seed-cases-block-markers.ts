const TOGGLE = '<details data-memry-toggle open>\n<summary>More</summary>\n\nbody\n\n</details>'

export const MARKDOWN_SEED_BLOCK_MARKER_CASES = [
  {
    name: 'block markers: coloured heading and stacked paragraph props',
    markdown:
      '<!-- colors:{"textColor":"orange"} -->\n# Daily\n<!-- colors:{"textColor":"red","backgroundColor":"blue"} -->\n<!-- align:center -->\ntext\n\nplain',
    pins: 'markers set only the first following block, in order, and leave no text'
  },
  {
    name: 'block markers: first list item and a marker across a blank',
    markdown:
      '<!-- colors:{"textColor":"red"} -->\n- a\n- b\n\n<!-- colors:{"backgroundColor":"gray"} -->\n\npara\n\n<!-- align:right -->\n```\ncode\n```',
    pins: 'only the first item takes colour, a blank line does not consume it, and fenced code does not declare alignment'
  },
  {
    name: 'block markers: claimed blocks',
    markdown:
      '<!-- colors:{"textColor":"red"} -->\n> [!tip]\n> body\n\n<!-- align:center -->\n$$\nx\n$$\n\n<!-- colors:{"textColor":"blue"} -->\n[!info]\nbody text',
    pins: 'a callout or math block takes the pending props, including a bare callout after a marker'
  },
  {
    name: 'block markers: file marker and end clear the pending props',
    markdown:
      '<!-- colors:{"textColor":"red"} -->\n<!-- file:{"url":"memry-file://x.pdf","name":"x.pdf","size":3,"mimeType":"application/pdf"} -->\nafter\n<!-- colors:{"textColor":"red"} -->',
    pins: 'discard pending props at a custom block marker and when no block follows'
  },
  {
    name: 'block markers: aligned single indented line',
    markdown: 'x\n\n<!-- align:justify -->\n    indented\n\n> [!info]\n> body',
    pins: 'trim buffer edge newlines without losing indentation'
  },
  {
    name: 'block markers: nested open toggle and nearest colour',
    markdown: `<!-- colors:{"textColor":"red"} -->\n<!-- colors:{"textColor":"blue"} -->\n\n<details data-memry-toggle open>\n<summary>Outer</summary>\n\n<!-- colors:{"backgroundColor":"gray"} -->\n${TOGGLE}\n\n</details>`,
    pins: 'only the nearest colour is popped across blank lines; the child takes its own colour'
  },
  {
    name: 'block markers: alignment above a toggle is not popped',
    markdown: `<!-- colors:{"textColor":"red"} -->\n<!-- align:center -->\n${TOGGLE}`,
    pins: 'an alignment line between the colour and toggle means neither sets toggle props'
  },
  {
    name: 'block markers: split backtick fence and retain whitespace-only code lines',
    markdown:
      '```ts\nlet a\n  \n\n<!-- colors:{"textColor":"red"} -->\n<!-- align:center -->\nb\n```\n\nafter',
    pins: 'the marker splits the fence; blank newlines, not a line with spaces, are trimmed before it'
  },
  {
    name: 'block markers: split tilde fence inside a toggle',
    markdown:
      '<details data-memry-toggle>\n<summary>More</summary>\n\n~~~\n<!-- colors:{"textColor":"red"} -->\n# h\n~~~\n\n</details>',
    pins: 'tilde fences split at a marker in a toggle body too'
  }
]
