/**
 * More inputs for the `markdown-seed.json` class, in
 * [`MARKDOWN_SEED_CASES`](./markdown-seed-cases.ts): the colour and alignment
 * marker lines desktop writes above a block (`@memry/shared/block-markers`),
 * which set that block's props.
 */

export const MARKDOWN_SEED_SIDECAR_CASES: ReadonlyArray<{
  name: string
  markdown: string
  pins: string
}> = [
  {
    name: 'sidecar: a template of coloured headings',
    markdown:
      '<!-- colors:{"textColor":"orange"} -->\n# Daily\n<!-- colors:{"textColor":"orange"} -->\n## Today\'s Meeting Notes\n\n\n\n<!-- colors:{"textColor":"orange"} -->\n## Notes',
    pins: 'each heading takes the text colour of the marker above it, and the markers leave no text'
  },
  {
    name: 'sidecar: colours and an alignment stacked above a paragraph',
    markdown:
      '<!-- colors:{"textColor":"red","backgroundColor":"blue"} -->\n<!-- align:center -->\ntext\n\nplain',
    pins: 'both markers set the paragraph under them, and the paragraph after it keeps the defaults'
  },
  {
    name: 'sidecar: a marker above a list, a blank line and a code block',
    markdown:
      '<!-- colors:{"textColor":"red"} -->\n- a\n- b\n\n<!-- colors:{"backgroundColor":"gray"} -->\n\npara\n\n<!-- align:right -->\n```\ncode\n```',
    pins: 'only the first item takes the colour, a blank line under a marker keeps it on the next block, and a code block, which declares no alignment, drops it'
  },
  {
    name: 'sidecar: a marker above a callout, a math block and a bare callout',
    markdown:
      '<!-- colors:{"textColor":"red"} -->\n> [!tip]\n> body\n\n<!-- align:center -->\n$$\nx\n$$\n\n<!-- colors:{"textColor":"blue"} -->\n[!info]\nbody text',
    pins: 'a claimed callout and math block take the marker, and a bare callout under a marker is read at a paragraph start'
  },
  {
    name: 'sidecar: a marker above a file marker and at the end',
    markdown:
      '<!-- colors:{"textColor":"red"} -->\n<!-- file:{"url":"memry-file://x.pdf","name":"x.pdf","size":3,"mimeType":"application/pdf"} -->\nafter\n<!-- colors:{"textColor":"red"} -->',
    pins: 'a file marker line drops the marker above it, the paragraph after it keeps the defaults, and a marker with no block after it is dropped'
  },
  {
    name: 'sidecar: an indented line under a marker, then a callout',
    markdown: 'x\n\n<!-- align:justify -->\n    indented\n\n> [!info]\n> body',
    pins: 'the converter cuts the newlines off the lines between the marker and the callout, so the one indented line is an indented code block that takes the alignment'
  },
  {
    name: 'sidecar: an indented line under a file marker, then a bookmark',
    markdown:
      '<!-- file:{"url":"memry-file://x.pdf","name":"x.pdf","size":3,"mimeType":"application/pdf"} -->\n    indented\n\n![bookmark](https://example.com/x)',
    pins: 'a file marker is no paragraph start for the indented line after it, which is an indented code block before the bookmark'
  }
]
