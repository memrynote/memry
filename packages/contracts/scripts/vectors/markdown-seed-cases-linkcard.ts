/**
 * More inputs for the `markdown-seed.json` class, in
 * [`MARKDOWN_SEED_CASES`](./markdown-seed-cases.ts): the `<!-- link-card:{…} -->`
 * line desktop writes above a paragraph that is one wiki link
 * (`@memry/shared/link-card-marker`). `maskHtmlComments` keeps it as a marker
 * only for a valid setting directly before such a paragraph; any other
 * link-card line is an ordinary comment, an `htmlComment` node.
 */

const SMALL = '<!-- link-card:{"size":"small"} -->'
const COVER = '<!-- link-card:{"cover":true} -->'
const RED = '<!-- colors:{"textColor":"red"} -->'

export const MARKDOWN_SEED_LINKCARD_CASES: ReadonlyArray<{
  name: string
  markdown: string
  pins: string
}> = [
  {
    name: 'link card: a wiki link with no marker',
    markdown: '[[Target]]',
    pins: 'the link is a wikiLink node with the default display, as desktop builds it'
  },
  {
    name: 'link card: a small card over a link',
    markdown: `${SMALL}\n[[Target]]`,
    pins: 'the paragraph is one wikiLink node with size small, every other display prop at its default, and the marker leaves no text'
  },
  {
    name: 'link card: an aliased link with every setting',
    markdown: '<!-- link-card:{"size":"medium","cover":true,"preview":true} -->\n[[Target|Alias]]',
    pins: 'the node holds the alias and all three settings'
  },
  {
    name: 'link card: a size of none and an extra key',
    markdown:
      '<!-- link-card:{"size":"none"} -->\n[[A]]\n\n<!-- link-card:{"cover":true,"later":1} -->\n[[B]]',
    pins: 'size none is a valid setting, and a key a later build adds is ignored'
  },
  {
    name: 'link card: links with spaces, a pipe in the alias and an escaped bracket',
    markdown: `${COVER}\n[[ Target | Alias ]]\n\n${COVER}\n[[A|B|C]]\n\n${COVER}\n[[a| ]]\n\n${COVER}\n[[b\\]]`,
    pins: 'target and alias are trimmed, an alias keeps its pipes, a blank alias is empty, and a link written with an escaped bracket reads as the link it spells'
  },
  {
    name: 'link card: a link under bold, italic, strike and code',
    markdown: `${COVER}\n**[[A]]**\n\n${COVER}\n_[[B]]_\n\n${COVER}\n~~[[C]]~~\n\n${COVER}\n***[[D]]***\n\n${COVER}\n\`[[E]]\``,
    pins: "the marks of the text become the node's mark props"
  },
  {
    name: 'link card: a paragraph that is not one link',
    markdown: `${SMALL}\nplain [[Target]]\n\n${SMALL}\n[[Target]] tail\n\n${COVER}\n[[A]]\n[[B]]`,
    pins: 'a marker not before a lone link is a comment node in the paragraph, joined to the text by a break; the third marker is read but changes nothing, and its line leaves no text'
  },
  {
    name: 'link card: a marker that names no valid setting',
    markdown:
      '<!-- link-card:{"size":"huge"} -->\n[[A]]\n\n<!-- link-card:{} -->\n[[B]]\n\n<!-- link-card:{"x":1} -->\n[[C]]\n\n<!-- link-card:{"cover":"yes"} -->\n[[D]]\n\n<!-- link-card:{"cover":true -->\n[[E]]',
    pins: 'an unknown size, no setting, only an unknown key, a non-boolean flag and bad JSON each leave a comment node above a link that stays text'
  },
  {
    name: 'link card: stacked with a colour marker',
    markdown: `${RED}\n<!-- link-card:{"preview":true} -->\n[[A]]\n\n${COVER}\n${RED}\n[[B]]`,
    pins: 'the colour sets the paragraph and the card sets its link, in either order'
  },
  {
    name: 'link card: two markers on one link',
    markdown:
      '<!-- link-card:{"size":"small","preview":true} -->\n<!-- link-card:{"cover":true} -->\n[[T]]',
    pins: 'the later marker puts every setting it leaves out back to its default'
  },
  {
    name: 'link card: the marker at the end of the text',
    markdown: `[[A]]\n${SMALL}`,
    pins: 'a line with no newline after it is a comment node, after a break'
  },
  {
    name: 'link card: markers and nothing else',
    markdown: `${SMALL}\n${COVER}`,
    pins: 'neither line is before a link paragraph, so both are comment nodes'
  },
  {
    name: 'link card: a blank line between the marker and the link',
    markdown: `${SMALL}\n\n[[Target]]`,
    pins: 'the marker is a comment node of its own paragraph and the link stays text'
  },
  {
    name: 'link card: a marker under text and under a list',
    markdown: `before\n${COVER}\n[[A]]\n\n- a\n${SMALL}\n[[B]]`,
    pins: 'a marker after a paragraph or a list item sets the link paragraph under it'
  },
  {
    name: 'link card: above a list item, a heading, a quote and a table',
    markdown: `${COVER}\n- [[A]]\n\n${COVER}\n## [[B]]\n\n${COVER}\n> [[C]]\n\n${COVER}\n| a |\n|---|\n| [[D]] |`,
    pins: 'a link inside another block is no link paragraph, so the marker is a comment node'
  },
  {
    name: 'link card: an indented marker',
    markdown: `  ${COVER}\n[[A]]\n\n    ${SMALL}\n[[B]]\n\npara\n\n    ${SMALL}\n[[C]]`,
    pins: 'two spaces in, the line is a comment node, which the comment walk makes of it; four spaces in after a blank line the walk leaves it raw, and the trimmed line is a marker'
  },
  {
    name: 'link card: a comment in running text',
    markdown: `text ${SMALL} more\n\n[[A]] ${COVER}\n\n${SMALL}  \n[[B]]`,
    pins: 'a link-card comment outside a marker line, or with spaces after it, is a comment node'
  },
  {
    name: 'link card: a comment in a tag the editor has no node for and in a heading',
    markdown: `a <kq>${SMALL}</kq> b\n\n# h ${COVER}\n\n- item ${SMALL}`,
    pins: 'the comment is a node among the characters of the tag, and in a heading and an item'
  },
  {
    name: 'link card: two cards',
    markdown: `${SMALL}\n[[A]]\n\n${COVER}\n[[B]]\n\ntail`,
    pins: 'each marker sets the link under it'
  },
  {
    name: 'link card: a marker inside a code fence',
    markdown: `\`\`\`\nx\n${SMALL}\n\`\`\`\n\npara\n\n\`\`\`\n${RED}\n\`\`\``,
    pins: 'a marker line is read inside a fence, as desktop does not guard it, and it splits the fence'
  }
]
