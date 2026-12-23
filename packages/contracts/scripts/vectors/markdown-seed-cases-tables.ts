/**
 * More inputs for the `markdown-seed.json` class, in
 * [`MARKDOWN_SEED_CASES`](./markdown-seed-cases.ts): the table marker lines
 * desktop writes above a pipe table (`@memry/shared/block-markers`,
 * `table-colors`, `table-align` and `table-layout`), which set props on the
 * table's cells and its column widths.
 */

const TABLE = '| a | b |\n| --- | --- |\n| c | d |'

export const MARKDOWN_SEED_TABLE_CASES: ReadonlyArray<{
  name: string
  markdown: string
  pins: string
}> = [
  {
    name: 'table marker: cell colours',
    markdown: `<!-- table-colors:{"0:1":{"textColor":"red"},"1:0":{"textColor":"blue","backgroundColor":"yellow"}} -->\n${TABLE}`,
    pins: 'the header cell b takes a text colour and the body cell c both colours, and the other cells keep the defaults'
  },
  {
    name: 'table marker: cell alignments',
    markdown: `<!-- table-align:{"0:0":"center","1:1":"right","1:0":"justify"} -->\n${TABLE}`,
    pins: 'each named cell takes its text alignment, the marker leaves no text'
  },
  {
    name: 'table marker: column widths',
    markdown: `<!-- table-layout:{"columnWidths":[120,null]} -->\n${TABLE}`,
    pins: "the first column's cells hold the width and the second column's hold none"
  },
  {
    name: 'table marker: a fractional column width',
    markdown: `<!-- table-layout:{"columnWidths":[120.5,200]} -->\n${TABLE}`,
    pins: 'a width that is no whole number is kept as written'
  },
  {
    name: 'table marker: a layout longer and a layout shorter than the table',
    markdown: `<!-- table-layout:{"columnWidths":[100,150,200]} -->\n${TABLE}\n\n<!-- table-layout:{"columnWidths":[90]} -->\n${TABLE}`,
    pins: 'a layout is cut to the two columns of the table it sits above, and a short one leaves the columns it does not reach without a width'
  },
  {
    name: 'table marker: all three stacked',
    markdown: `<!-- table-colors:{"0:0":{"backgroundColor":"gray"}} -->\n<!-- table-align:{"0:0":"center","1:1":"right"} -->\n<!-- table-layout:{"columnWidths":[null,180]} -->\n${TABLE}\n\nafter`,
    pins: 'the three markers set one table, in any of their orders, and the paragraph after it keeps the defaults'
  },
  {
    name: 'table marker: the layout above the colours and the alignments',
    markdown: `<!-- table-layout:{"columnWidths":[140,160]} -->\n<!-- table-align:{"1:0":"center"} -->\n<!-- table-colors:{"1:0":{"textColor":"green"}} -->\n${TABLE}`,
    pins: 'the order the marker lines come in changes nothing, as each sets a different prop'
  },
  {
    name: 'table marker: keys naming cells the table lacks',
    markdown: `<!-- table-colors:{"0:0":{"textColor":"red"},"5:0":{"textColor":"blue"},"0:9":{"textColor":"blue"}} -->\n<!-- table-align:{"7:7":"center","1:1":"right"} -->\n${TABLE}`,
    pins: 'a key for a missing row or cell is skipped, and the cells that exist take theirs'
  },
  {
    name: 'table marker: above a block that is no table',
    markdown:
      '<!-- table-colors:{"0:0":{"textColor":"red"}} -->\n<!-- table-align:{"0:0":"center"} -->\n<!-- table-layout:{"columnWidths":[120]} -->\npara\n\n<!-- table-layout:{"columnWidths":[120]} -->\n- item',
    pins: 'on a block that is no table the markers change nothing, and the lines are still consumed'
  },
  {
    name: 'table marker: beside a colour marker',
    markdown: `<!-- colors:{"textColor":"blue","backgroundColor":"gray"} -->\n<!-- table-colors:{"1:1":{"textColor":"red"}} -->\n<!-- align:center -->\n${TABLE}`,
    pins: "the table's own props are its text colour only, so the background colour and the alignment drop, and the table colour marker sets its cell"
  },
  {
    name: 'table marker: colour values outside the palette and an empty cell object',
    markdown: `<!-- table-colors:{"0:0":{"textColor":"#ff0000","backgroundColor":""},"0:1":{},"1:1":{"textColor":"default"}} -->\n${TABLE}`,
    pins: 'a cell takes any string as its colour, an empty object sets nothing, and a default colour is the default'
  },
  {
    name: 'table marker: two layouts stacked',
    markdown: `<!-- table-layout:{"columnWidths":[100,null]} -->\n<!-- table-layout:{"columnWidths":[null,250]} -->\n${TABLE}\n\n<!-- table-layout:{"columnWidths":[100,200]} -->\n<!-- table-layout:{"columnWidths":[300]} -->\n${TABLE}`,
    pins: 'a later layout sets the widths it has and keeps the widths an earlier one set where it has a null or none'
  },
  {
    name: 'table marker: above a table with a blank header row',
    markdown:
      '<!-- table-colors:{"0:0":{"textColor":"red"}} -->\n|  |  |\n| --- | --- |\n| c | d |',
    pins: 'a blank header row builds no header, so row 0 is the first body row'
  }
]
