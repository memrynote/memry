/**
 * More inputs for the `markdown-seed.json` class, in
 * [`MARKDOWN_SEED_CASES`](./markdown-seed-cases.ts): a mask's trigger in a
 * place a block holds a string. A mask hides a construct behind a placeholder
 * while the text is parsed and swaps it back in every string of the blocks, so
 * the document holds the author's bytes in a code fence's language, a link's
 * address, an image's alt and a math block, and never a placeholder.
 */

export const MARKDOWN_SEED_LEAK_CASES: ReadonlyArray<{
  name: string
  markdown: string
  pins: string
}> = [
  {
    name: 'mask in a prop: a comment in a fence info string',
    markdown: '```%% c %%`\nx\n```\n\n- a\n    ```js %% c %%\n    x\n    ```',
    pins: 'the language is the info string as written, comment included, in a fence at the top level and in one under a list item'
  },
  {
    name: 'comment on the opening line of a fence whose info string holds a backtick',
    markdown: '```a`%% b\nc %%\nd\n```\n\n- i\n```a`%% e\nf %%\n```\n\npara\n ```a`%% g\nh %%',
    pins: 'the parser opens the fence flush left or at a block start, and its info string ends with the line, so a comment opened there is text and the lines after it are code to the closer; a fence line that continues a paragraph is text, and a comment on it may cross lines'
  },
  {
    name: 'comment on an indented fence whose info string holds a backtick, after a block that ends with its line',
    markdown:
      '# h\n ```a`%% b\nc %%\nd\n```\n***\n  ```a`%% e\nf %%\n```\n%% g\n```\nx\n```\n ```b`%% h\ni\n```',
    pins: 'after a heading, a thematic break or a fence closing line the parser starts a block, so a fence indented up to three spaces opens there and a comment on its opening line is text; the search for a comment close stops at such a fence, so a comment before it that closes only inside it is text'
  },
  {
    name: 'comment on an indented fence whose info string holds a backtick, under a line the parser ends a block with',
    markdown:
      'a\n===\n ```x`%% b\nc %%\n```\n- i\n ```x`%% f\ng %%\n```\n\n-\n ```x`%% h\ni %%\n```\n| a | b |\n|---|---|\n| 1 | 2 |\n  ```x`%% j\nk %%\n```\n# h %% l\nm %%\n ```x`%% n\no %%\n```\n%% p\n# r %%\n ```x`%% s\nt %%',
    pins: 'the parser starts a block under a setext = underline, a list item first line, an empty item and a table row, and reads a comment that crossed lines as one word on the line it opened on, so a fence indented up to three spaces opens under each and a comment on its opening line is text; under a line that closes a comment it opens only where that word ends no block'
  },
  {
    name: 'comment on a tab-indented first line that opens a fence',
    markdown: '\t```a`%% b\nc %%\n```',
    pins: 'the note is trimmed before the parse, so a first line indented by a tab opens the fence, and a comment on it ends with the line'
  },
  {
    name: 'fence info string: a backtick in it, blanks around it',
    markdown:
      '```  ``` x\na\n```\n\n``` ```  y\nb\n```\n\n```  `` z\nc\n```\n\n~~~  ``` w\nd\n~~~\n\n```  ```|\ne\n```\n\n- a\n\n    ```  ``` v\n    f\n    ```',
    pins: 'BlockNote trims the language of every fence it opens, and a backtick in the info string of a backtick fence is no reason to keep the blanks of a code span of blanks in it'
  },
  {
    name: 'comment in a summary line that is no toggle',
    markdown:
      '<details>\n<summary><!-- c --></summary>\n\nx\n\n</details>\n\n<details>\n<summary>a <!-- c --> **b** `<!-- d -->` [e<!-- f -->](u)</summary>\n\ny\n\n</details>',
    pins: 'a <!-- comment in the summary line of a <details> block that is no toggle is a comment node among the text of the line, and its bytes in a code span or a link label'
  },
  {
    name: 'an address no markdown writes back as itself',
    markdown:
      '[b]([](u\nv))\n\n![a]([](u\nv))\n\n[b](x(y\nz) w)\n\n![i](x(y z) w)\n\n[b](<1\ny>)\n\n[b](x(y z) w)\n\n`[b](x(y\nz) w)` and `a\n[](u)\nb`',
    pins: 'a link or an image whose address the parse cuts at a blank with a parenthesis open in it, or holds a line break, stays the text it was; an address with a blank and balanced parentheses is the link'
  },
  {
    name: 'mask in a prop: a comment in an address, an alt and a formula',
    markdown:
      '[a](https://e.com/%% b %%)\n\n![a %% b %% c](https://e.com/i.png)\n\n$$\nx %% y %% z\n$$',
    pins: 'the link address, the image name and the math source hold the comment as written'
  },
  {
    name: 'mask in a prop: a comment in a bookmark and a video address',
    markdown:
      '![bookmark](https://e.com/a%% c %%b)\n\n![v](https://youtu.be/dQw4w9WgXcQ?t=%% c %%)',
    pins: 'a marker line holding a comment is the block its bytes make, the comment as written in its address'
  },
  {
    name: 'mask in a prop: an address across a hard break',
    markdown: '[a](u  \nv)\n\n> [b](w\\\nx)',
    pins: 'the address is what the parser reads up to its first whitespace: the hard break is no part of it'
  },
  {
    name: 'mask in a prop: details markup in a formula and a spaced address in a summary',
    markdown: '$$\n<details>\n$$\n\n<details>\n<summary>[a](<1 v>)</summary>\n\nx\n\n</details>',
    pins: 'the formula holds the tag as written; the summary link keeps its spaced address whole, with no placeholder in it'
  },
  {
    name: 'mask in a prop: every details line spelling in a formula',
    markdown:
      '$$\n<details data-memry-toggle>\n$$\n\na\n\n$$\n<details data-memry-toggle open>\n$$\n\n$$\n<summary>x</summary>\n$$\n\n$$\n</details>\n$$',
    pins: 'a toggle open line, open or not, a summary line and a closing tag inside $$ are math source as written, at the start of the note and after a paragraph: the < the seed hides on a details line no toggle claimed comes back in the latex, never a placeholder'
  },
  {
    name: 'a fence whose info string holds a backtick, and a span across lines',
    markdown:
      '```a`b\n[](u\nv)\n[x](y(z\nw) q)\n```\n[a](u)\n\n``[](u\nv) ```a`b\n\n# h `x\n\ny` [](u\nv)',
    pins: 'BlockNote opens a backtick fence on a line whose info string holds a backtick, so a link inside it is code to the end of the fence, and the line after the closer reads as text again; a span with no closer of its length retries against the shorter run, across lines, and a heading line takes no span past itself'
  },
  {
    name: 'a backtick inside a span that opened before it',
    markdown:
      '~~a ` b [](u)~~ c ` d\n\n**a ` b [](u)** c ` d`\n\n*a ` b [](u)* c ` d\n\n[a ` b](u) [](u) c ` d\n\n_`_ [a](x(y\nz) w) `x`\n\n</details>~~~a`b\n [[w]][](u)- [ ] t## ((date:2024-01-01))~~- ```a`b\n  [[w]] ```',
    pins: 'the parser reads a paragraph from left to right, so a strike, a bold or italic run or a link that opens before a backtick takes its text first and the backtick opens no span: the empty-label link after it is a node and the link cut inside a parenthesis is the text it was, where a span paired with a later backtick would have hidden both'
  },
  {
    name: 'a fence an indented line opens after a paragraph a setext underline ends',
    markdown: 'q\nv))===\n ```js\n===\n[](u\nv)~~~\n',
    pins: 'a fence indented one to three spaces ends the paragraph above it when the next line underlines it, so the code block holds its lines as written and no bracket in it is escaped'
  },
  {
    name: 'a fence an indented line opens under a setext heading',
    markdown: 'a\n===\n  ```js\n[b](x(y\nz) w)\n[](u\nv)\n```\nend\n\nb\nc\n===\n ```\n[](u\nv)',
    pins: 'a line and the equals signs under it are one heading, so the fence indented one to three spaces after them opens a code block whose lines are kept as written, an unwritable link and an empty-label link included'
  },
  {
    name: 'a fence line indented into a paragraph',
    markdown:
      '1.  \n      ```[a](x(y\nz) w)\n\n)\n   ```][a](x(y\nz) w)\n\nx\n\t```[](u\nv)b\n\n> x ``` [](u\nv)\n> y ```',
    pins: 'a fence line under a paragraph line, indented by any blanks or under a list marker a hard break ends, is a line of the paragraph: an unwritable link and an empty-label link on it stay text; a quote after a lazy line is a quote of its own'
  },
  {
    name: 'comment between escaped backticks',
    markdown:
      '\\`%%x%%\\`\n\na \\`%%y%%\\` b\n\n\\\\`%%z%%`\n\n| a |\n|---|\n| \\`%%x%%\\` |\n\n<details>\n<summary>\\`<!-- c -->\\`</summary>\n\nx\n\n</details>',
    pins: 'a backslash makes a backtick text, so a comment between two of them is a comment node; after an escaped backslash the backtick opens a span and the comment is its bytes'
  },
  {
    name: 'comment in a span a run of backticks retries into',
    markdown:
      'a``%%x%%b`c\n\na``%%x%%b`c`\n\n\\``%%x%%`\n\n| a |\n|---|\n| a``%%x%%b`c |\n| ``x ` |\n| ``x ` y |\n| ```x  y` |\n| [](u) `x  y` |\n| [](u)``` x  y` |\n| \\```[](u)\\`[](u)\\` |\n\n```%% a`\n`%%\nc\n```',
    pins: "a run of backticks with no closer of its length retries from each later backtick against the shorter run left, as the parser does, so a comment the span reaches is the span's own bytes; a run that opens a fence line pairs only with its own length; an empty-label link outside such a span is a node, and its brackets make no row unsafe for the span's blanks"
  }
]
