import { markdownToHTML } from '@blocknote/core'
import { maskMarkdownCode } from '@memry/shared/markdown-code'
import { describe, expect, it } from 'vitest'
import { endsParagraphBefore, opensBlock } from './blocks/block-starts'
import { escapePrefixedDetailsMarkup } from './blocks/markdown'
import { spellsRunsWithUnderscores, trimEmphasisEdges } from './inline/emphasis-runs'
import { maskCellCodeSpans } from './inline/cell-code-spans'
import { maskCodeAcrossLines } from './inline/code-mask'
import { maskEmptyLinks } from './inline/empty-links'
import { maskLinkDestinations } from './inline/link-destinations'
import { escapeMarkdownText } from './inline/markdown-escapes'
import { escapeUnwritableLinks } from './inline/unwritable-links'
import { splitTextWithWikiLinks } from './inline/wiki-link-normalize'
import { liftImagesOutOfTextBlocks } from './lift-images'
import { widenTables } from './table-width'

/**
 * Pasted or synced markdown is user input, and these readers and writers run
 * on the renderer's thread. Each input below made a backtracking regex take
 * seconds (or forever); every reader must stay linear in its input.
 */

// Fails a `.+\|` repeated under `+` on every split of the pipes.
const pipes = (count: number): string => `|${'a|'.repeat(count)}x`
// A delimiter row whose trailing whitespace two `\s*` share, then a character that ends the match.
const delimiter = (count: number): string => `|-${'\t'.repeat(count)}x`

// BlockNote's own markdown parser reads lines the readers above never see, and every line below made
// one of its patterns take seconds. The line is cut to the size that fails on 0.54.2 in about a second.
const cubicLine = (count: number): string => `#${'\t'.repeat(count)}x${'\t'.repeat(count)}\ry`

// Each case is built at a size and at the size that holds 16 times the characters, and timed by growth
// like `scaling` below: a limit in milliseconds failed these on a loaded runner while the code was right.
// The larger size is the one each input was cut to when it backtracked. The pipe rows, which backtracked
// exponentially, are `pipeRows` below.
const cases: Array<[string, (size: number) => () => unknown, number, number]> = [
  [
    'a delimiter row opens a block',
    (size) => {
      const lines = ['a', delimiter(size), 'b']
      return () => opensBlock(lines, 2, 0)
    },
    3125,
    50_000
  ],
  [
    'the escaper reads a delimiter row',
    (size) => {
      const runs = [{ type: 'text', text: delimiter(size), styles: {} }]
      return () => escapeMarkdownText(runs, 'paragraph')
    },
    3125,
    50_000
  ],
  [
    'table widening reads a delimiter row',
    (size) => {
      const text = `| a |\n${delimiter(size)}\n| b |`
      return () => widenTables(text)
    },
    3125,
    50_000
  ],
  [
    'a bold run edged by a long run of tabs',
    (size) => {
      const runs = [{ type: 'text', text: `<${'\t'.repeat(size)}>>`, styles: { bold: true } }]
      return () => spellsRunsWithUnderscores(runs)
    },
    3125,
    50_000
  ],
  [
    'a bold run ending in tabs before a character',
    (size) => {
      const runs = [{ type: 'text', text: `a${'\t'.repeat(size)}x\t`, styles: { bold: true } }]
      return () => trimEmphasisEdges(runs)
    },
    3125,
    50_000
  ],
  [
    'a summary line of many closing tags and breaks',
    (size) => {
      const text = `<summary>${'</summary><br>'.repeat(size)}\u2028`
      return () => escapePrefixedDetailsMarkup(text)
    },
    625,
    10_000
  ],
  // Runs of backticks of every length, none closing another: a scan to the end per opener. The line holds
  // 1 to `size` backticks, so 4 times the runs are 16 times the characters.
  [
    'a line of code spans no run closes',
    (size) => {
      const text = Array.from({ length: size }, (_, i) => `${'`'.repeat(i + 1)} `).join('')
      return () => maskCellCodeSpans(text, { pipes: false })
    },
    375,
    1500
  ],
  [
    'a line of empty-label link openers no paren closes',
    (size) => {
      const text = '[](a '.repeat(size)
      return () => maskEmptyLinks(text)
    },
    3125,
    50_000
  ],
  [
    'a line of empty-label links in nested parens',
    (size) => {
      const text = `${'[](('.repeat(size)}${'))'.repeat(size)}`
      return () => maskEmptyLinks(text)
    },
    1563,
    25_000
  ],
  // `<!--` with no `-->` reads to the end from every opener.
  [
    'an image lift over many unclosed comments',
    (size) => {
      const html = `${'<!--'.repeat(size)}<p>x</p>`
      return () => liftImagesOutOfTextBlocks(html, false)
    },
    1875,
    30_000
  ],
  [
    'an image lift over many unclosed tags',
    (size) => {
      const html = `<p>x</p>${'<a'.repeat(size)}`
      return () => liftImagesOutOfTextBlocks(html, false)
    },
    1875,
    30_000
  ],
  // Each blank of the run starts a match that reads the rest of it, then fails at the text.
  [
    'an image after a long run of blanks',
    (size) => {
      const html = `<p>x${' '.repeat(size)}y<img src="a"></p>`
      return () => liftImagesOutOfTextBlocks(html, false)
    },
    1250,
    20_000
  ],
  // Each `<a` reads to the one `>` that ends the comment, then finds no image.
  [
    'an image after many links that hold no image',
    (size) => {
      const html = `<p>x<!--${'<a '.repeat(size)}-->y<img src="a"></p>`
      return () => liftImagesOutOfTextBlocks(html, false)
    },
    625,
    10_000
  ],
  [
    'an image before many stray openers',
    (size) => {
      const html = `<p><img src="a">${'<'.repeat(size)}</p>`
      return () => liftImagesOutOfTextBlocks(html, false)
    },
    1250,
    20_000
  ],
  ...(
    [
      ['BlockNote reads a heading line of tabs', (size) => cubicLine(size), 38, 600],
      [
        'BlockNote reads a hard break after a run of spaces',
        (size) => `a${' '.repeat(size)}x  \nb`,
        1250,
        20_000
      ],
      ['BlockNote reads a fence line of tildes', (size) => `${'~'.repeat(size)}\r`, 1250, 20_000],
      [
        'BlockNote reads a list marker before tabs',
        (size) => `*${'\t'.repeat(size)}x\r`,
        1250,
        20_000
      ],
      [
        'BlockNote reads a list item with a run of blank lines',
        (size) => `- a\n  b\n${'\n'.repeat(size)}  c`,
        1250,
        20_000
      ],
      [
        'BlockNote reads a paragraph ending in tabs',
        (size) => `a${'\t'.repeat(size)}x`,
        1250,
        20_000
      ],
      ['BlockNote reads a delimiter row', (size) => `| a |\n${delimiter(size)}`, 1250, 20_000],
      // A closer search that fails reads to the end for every opener after it.
      ['BlockNote reads a run of unclosed italics', (size) => '*a '.repeat(size), 313, 5000],
      ['BlockNote reads a run of unclosed bold', (size) => '**a '.repeat(size), 313, 5000],
      ['BlockNote reads a run of unclosed underscores', (size) => '_a '.repeat(size), 313, 5000],
      ['BlockNote reads a run of unclosed strikethrough', (size) => '~~a '.repeat(size), 313, 5000],
      ['BlockNote reads a run of unclosed link texts', (size) => '[a'.repeat(size), 500, 8000],
      ['BlockNote reads a run of unclosed image texts', (size) => '![a'.repeat(size), 313, 5000],
      [
        'BlockNote reads a run of unclosed link addresses',
        (size) => '[a](b'.repeat(size),
        313,
        5000
      ],
      // Each break trims the spaces off everything written so far.
      ['BlockNote reads many hard breaks', (size) => `${'a  \n'.repeat(size)}b`, 500, 8000]
    ] satisfies Array<[string, (size: number) => string, number, number]>
  ).map(
    ([name, markdown, small, large]): [string, (size: number) => () => unknown, number, number] => [
      name,
      (size) => {
        const text = markdown(size)
        return () => markdownToHTML(text)
      },
      small,
      large
    ]
  ),
  // Each `[` reads to the end for a `(` that never closes.
  [
    'a line of links no paren closes',
    (size) => {
      const text = '[a](b'.repeat(size)
      return () => maskLinkDestinations(text)
    },
    500,
    8000
  ]
]

// No run of 2 to 1501 backticks has a closer of its length, so each retries against the shorter runs that
// follow it on the line: the first of each length, found once for the whole line. The line is read beside
// a twin of as many characters that holds no such run: a read that scans the line again for each run costs
// several times its twin, where a linear one costs about as much.
const retryingRuns = Array.from({ length: 1500 }, (_, i) => `${'`'.repeat(1501 - i)}x `).join('')
const singles = 'a ` '.repeat(60_000)

const elapsed = (run: () => unknown): number => {
  const start = performance.now()
  run()
  return performance.now() - start
}

// A comment, CDATA section, instruction or declaration with no end is read to the end of the text from
// every opener. 0.54.2 reads each one cheaply, so a line long enough to fail the limit there costs a fair
// share of it here too. These time how the cost grows instead: 16 times the openers cost about 16 times
// as much read once each, and 256 times read to the end from each. The short and long lines are timed in
// turn and each keeps its fastest of seven runs, so a loaded runner slows both alike.
const unclosedOpeners: Array<[string, (openers: number) => string, number]> = [
  ['comments', (openers) => `a ${'<!--'.repeat(openers)}`, 1250],
  ['CDATA sections', (openers) => `a ${'<![CDATA['.repeat(openers)}`, 250],
  ['instructions', (openers) => `a ${'<?'.repeat(openers)}`, 2500],
  ['declarations', (openers) => `a ${'<!a'.repeat(openers)}`, 1250]
]

// A row of pipes made a `.+\|` under `+` try every split of the pipes: a reader that regresses takes about
// 2^n steps for n pipes, a fraction of a second at 24 and longer than any job at a few hundred, and vitest
// cannot stop synchronous code. So these rows are read at 12 and 24 pipes, where a regressed reader still
// returns: twice the pipes cost about twice as much read linearly, 4 times quadratically and about 4096
// times exponentially.
const SHORT_PIPES = 12
const LONG_PIPES = 24
const pipeRows: Array<[string, (count: number) => () => unknown]> = [
  [
    'the escaper reads a table row opening a line',
    (count) => {
      const runs = [{ type: 'text', text: `a\n${pipes(count)}`, styles: {} }]
      return () => escapeMarkdownText(runs, 'paragraph')
    }
  ],
  [
    'BlockNote reads a table row after a paragraph',
    (count) => {
      const text = `a\n${pipes(count)}`
      return () => markdownToHTML(text)
    }
  ],
  [
    'BlockNote reads a table row after a quote',
    (count) => {
      const text = `> a\n${pipes(count)}`
      return () => markdownToHTML(text)
    }
  ]
]

/**
 * Mean milliseconds per call over up to `calls` calls. It stops calling once `budgetMs` is spent, so a
 * reader that regressed returns after a call or two; the mean, not the budget, decides the test.
 */
const perCall = (run: () => unknown, calls: number, budgetMs = Infinity): number => {
  const start = performance.now()
  let done = 0
  let spent = 0
  while (done < calls && spent < budgetMs) {
    run()
    done++
    spent = performance.now() - start
  }
  return spent / done
}

const median = (values: number[]): number =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]

/**
 * How much longer a call of `long` takes than a call of `short`, for inputs microseconds apart: each sample
 * calls `short` as often as it takes about 20 ms, then `long` as often, and each side keeps the median of
 * five samples taken in turn.
 */
const repeatedGrowth = (short: () => unknown, long: () => unknown): number => {
  let calls = 1
  while (calls < 1_000_000 && perCall(short, calls) * calls < 20) calls *= 2
  const shortMs: number[] = []
  const longMs: number[] = []
  for (let sample = 0; sample < 5; sample++) {
    const shortCall = perCall(short, calls)
    shortMs.push(shortCall)
    // A linear `long` spends about twice the time of `short`; 64 times it is past any passing read.
    longMs.push(perCall(long, calls, 64 * shortCall * calls))
  }
  return median(longMs) / median(shortMs)
}

/** How much longer `long` takes than `short`: each keeps its fastest of seven runs, taken in turn. */
const growth = (short: () => unknown, long: () => unknown): number => {
  let shortMs = Infinity
  let longMs = Infinity
  for (let run = 0; run < 7; run++) {
    shortMs = Math.min(shortMs, elapsed(short))
    longMs = Math.min(longMs, elapsed(long))
  }
  return longMs / shortMs
}

// These readers are linear in their input. Each case is built at a size and at the size that holds 16 times
// the characters: a reader that reads the rest of the input again for each opener costs about 256 times as
// much for the long one, and a linear one 16. The short and long reads are timed in turn and each keeps its
// fastest of seven, so a loaded runner slows both alike, where a limit in milliseconds failed 9 cases at a
// load of 315.
const scaling: Array<[string, (size: number) => () => unknown, number, number]> = [
  // Each tag a mark boundary cuts is found once, and each run is split once.
  [
    'many runs, each cutting a tag',
    (size) => {
      const runs = Array.from({ length: size }, (_, index) => ({
        type: 'text',
        text: index % 2 === 0 ? '<x a="' : '">',
        styles: index % 4 === 0 ? { bold: true } : {}
      }))
      return () => escapeMarkdownText(runs, 'paragraph')
    },
    1250,
    20_000
  ],
  [
    'a line of links whose address leaves a parenthesis open',
    (size) => {
      const text = '[a](x(y\nz) '.repeat(size)
      return () => escapeUnwritableLinks(text)
    },
    1250,
    20_000
  ],
  [
    'a line of links no parenthesis closes',
    (size) => {
      const text = '[a](x(y z '.repeat(size)
      return () => escapeUnwritableLinks(text)
    },
    1875,
    30_000
  ],
  // The lines hold 1 to `size` backticks after a letter (three or more at a line's start open a fence), so 4
  // times the lines are 16 times the characters.
  [
    'lines of backtick runs of every length, none closing another',
    (size) => {
      const text = Array.from({ length: size }, (_, i) => `a${'`'.repeat(i + 1)}`).join('\n')
      return () => maskCodeAcrossLines(text)
    },
    375,
    1500
  ],
  [
    'lines of single backticks in one paragraph',
    (size) => {
      const text = 'a`\n'.repeat(size)
      return () => maskCodeAcrossLines(text)
    },
    1250,
    20_000
  ],
  // Every tick of a line is a candidate opener, and a line holds no more than one pass of work.
  [
    'one line of single backticks',
    (size) => {
      const text = 'a`'.repeat(size)
      return () => maskCodeAcrossLines(text)
    },
    6250,
    100_000
  ],
  // The scan reads each paragraph left to right, and a strike, a run or a link that opens before a backtick
  // takes its text first. Each opener asks where its closer is, which one pass over the text answers.
  [
    'a paragraph of strikes no `~~` closes, each followed by a backtick',
    (size) => {
      const text = '~~a ` '.repeat(size)
      return () => maskCodeAcrossLines(text)
    },
    1250,
    20_000
  ],
  [
    'a paragraph of italics no `*` closes, each followed by a backtick',
    (size) => {
      const text = '*a ` '.repeat(size)
      return () => maskCodeAcrossLines(text)
    },
    1250,
    20_000
  ],
  [
    'a paragraph of links no parenthesis closes, each label holding a backtick',
    (size) => {
      const text = '[a `](b '.repeat(size)
      return () => maskCodeAcrossLines(text)
    },
    1250,
    20_000
  ],
  // The line walk of the shared scan asks the same of its backticks.
  [
    'one line of single backticks, walked by the shared scan',
    (size) => {
      const text = 'a`'.repeat(size)
      return () => maskMarkdownCode(text)
    },
    6250,
    100_000
  ],
  // Main promotes wiki links on every seed and external edit, so one vault
  // file of `[[` that never close must not stall it.
  [
    'a line of wiki links that never close',
    (size) => {
      const text = '[[a'.repeat(size)
      return () => splitTextWithWikiLinks(text)
    },
    1250,
    20_000
  ],
  [
    'a line of aliased wiki links that never close',
    (size) => {
      const text = '[[a|b'.repeat(size)
      return () => splitTextWithWikiLinks(text)
    },
    1250,
    20_000
  ]
]

describe('adversarial markdown input', () => {
  // Each nested link costs the parser a few stack frames. Before its code is optimized, 0.54.2 read links
  // nested 2125 deep and the first linear-time patch only 2000, so this runs before the cases below warm
  // the parser up.
  it('BlockNote reads links nested 2050 deep', () => {
    const depth = 2050
    expect(markdownToHTML(`${'[a '.repeat(depth)}${'](u)'.repeat(depth)}`)).toContain('href="u"')
  })

  it.each(cases)('%s runs in linear time', (_name, build, small, large) => {
    expect(growth(build(small), build(large))).toBeLessThan(64)
  })

  it.each(scaling)('%s is read in linear time', (_name, build, small, large) => {
    expect(growth(build(small), build(large))).toBeLessThan(64)
  })

  it('a line of backtick runs no run closes is read beside a line without them', () => {
    const retrying = `${retryingRuns}${singles}`
    const twin = `${'x'.repeat(retryingRuns.length)}${singles}`
    expect(
      growth(
        () => maskMarkdownCode(twin),
        () => maskMarkdownCode(retrying)
      )
    ).toBeLessThan(4)
  })

  it.each(unclosedOpeners)(
    'BlockNote reads many unclosed %s in linear time',
    (_name, line, openers) => {
      expect(
        growth(
          () => markdownToHTML(line(openers)),
          () => markdownToHTML(line(openers * 16))
        )
      ).toBeLessThan(64)
    }
  )

  it.each(pipeRows)('%s does not try every split of the pipes', (_name, build) => {
    expect(repeatedGrowth(build(SHORT_PIPES), build(LONG_PIPES))).toBeLessThan(16)
  })

  it('a long table row ends a paragraph in linear time', () => {
    // A reader that tries every split of the pipes never returns on the long row, so the short rows of
    // `pipeRows` come first and fail it in seconds.
    const short = pipes(SHORT_PIPES)
    const long = pipes(LONG_PIPES)
    expect(
      repeatedGrowth(
        () => endsParagraphBefore(short),
        () => endsParagraphBefore(long)
      )
    ).toBeLessThan(16)
    expect(
      growth(
        () => endsParagraphBefore(pipes(3125)),
        () => endsParagraphBefore(pipes(50_000))
      )
    ).toBeLessThan(64)
  })
})
