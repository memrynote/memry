/**
 * OneNote ink and formula vectors (Step 32, #3549): runs `inkmlToSvg` and `mathmlToLatex`
 * (`@memry/importers/onenote`) over fixed inputs and records what they return. The Rust port
 * (`crates/memry-desktop/src/import/onenote/{inkml,mathml}.rs`) replays the file in
 * `crates/memry-desktop/tests/importer_onenote_ink_math.rs`.
 *
 * `MEMRY_WRITE_VECTORS=1` rewrites the committed file; without it the test fails when it
 * differs. The vectors freeze when the TypeScript is deleted: fix the Rust, not the vector.
 */
import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it } from 'vitest'
import { inkmlToSvg, mathmlToLatex } from '@memry/importers/onenote'

const ROOT = path.resolve(__dirname, '../../../../../..')
const VECTOR_FILE = path.join(
  ROOT,
  'packages/contracts/test-vectors/importers/onenote-ink-math.json'
)

const MATHML = [
  '<math><mfrac><mn>1</mn><mn>2</mn></mfrac></math>',
  '<math><msup><mi>x</mi><mn>2</mn></msup></math>',
  '<math><msub><mi>a</mi><mi>i</mi></msub></math>',
  '<math><msubsup><mi>x</mi><mn>0</mn><mn>2</mn></msubsup></math>',
  '<math><munderover><mo>∑</mo><mrow><mi>i</mi><mo>=</mo><mn>1</mn></mrow><mi>n</mi></munderover></math>',
  '<math><msqrt><mi>x</mi><mi>y</mi></msqrt></math>',
  '<math><mroot><mi>x</mi><mn>3</mn></mroot></math>',
  '<math><mi>α</mi><mo>×</mo><mi>β</mi><mo>≤</mo><mi>π</mi><mo>°</mo><mi>Ω</mi></math>',
  '<math><mi>sin</mi><mi>x</mi><mi>ln</mi><mi>Sin</mi></math>',
  `<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">
      <mi>x</mi><mo>=</mo>
      <mfrac>
        <mrow><mo>−</mo><mi>b</mi><mo>±</mo><msqrt><mrow><msup><mi>b</mi><mn>2</mn></msup><mo>−</mo><mn>4</mn><mi>a</mi><mi>c</mi></mrow></msqrt></mrow>
        <mrow><mn>2</mn><mi>a</mi></mrow>
      </mfrac>
    </math>`,
  '<math><mfenced open="[" close="]"><mi>a</mi><mi>b</mi></mfenced></math>',
  '<math><mfenced><mi>a</mi><mi>b</mi></mfenced></math>',
  '<math><mfenced open="{" close="}" separators=";,"><mi>a</mi><mi>b</mi><mi>c</mi></mfenced></math>',
  '<math><mfenced separators="  "><mi>a</mi><mi>b</mi></mfenced></math>',
  '<math><mtable><mtr><mtd><mn>1</mn></mtd><mtd><mn>2</mn></mtd></mtr><mtr><mtd><mn>3</mn></mtd><mtd><mn>4</mn></mtd></mtr></mtable></math>',
  '<math><mtable><mtr><mtd><mn>1</mn></mtd><mi>z</mi></mtr><mi>w</mi></mtable></math>',
  '<math><mtext>speed %</mtext><mtext>  </mtext><mtext>a#b&amp;c</mtext></math>',
  '<math><mover><mi>v</mi><mo>→</mo></mover><mover><mi>x</mi><mo>‾</mo></mover><mover><mi>y</mi><mo>*</mo></mover></math>',
  '<math><munder><mi>x</mi><mo>_</mo></munder><munder><mi>lim</mi><mi>n</mi></munder></math>',
  '<math><mover><mi>v</mi></mover><mfrac><mn>1</mn></mfrac><msup/></math>',
  '<math><semantics><mrow><mi>x</mi></mrow><annotation encoding="TeX">ignored</annotation><annotation-xml>z</annotation-xml></semantics></math>',
  '<math><mweird><mi>y</mi></mweird><mstyle><mspace/><ms>s</ms></mstyle></math>',
  '<math><mi>x</math>',
  '<math></math>',
  '<math><mi> </mi></math>',
  '<m:math xmlns:m="http://www.w3.org/1998/Math/MathML"><m:mi>q</m:mi></m:math>',
  '<math><mi>&lt;&gt;&amp;&quot;&apos;&#60;&#x3C;&nbsp;</mi></math>',
  '<math><mi>a</mi></math><math><mi>b</mi></math>',
  '<math><mi>a</mi></math>tail',
  '<?xml version="1.0"?><math><mi>a</mi></math>',
  '<math><!-- c --><mi>a</mi><![CDATA[<b>]]></math>',
  '<math><mi a="1" a="2">x</mi></math>',
  '<math><mi a=1>x</mi></math>',
  '<math><mi>x</mi >y z</math>',
  '<math>&bogus</math>',
  '<math><mi>\u00a0x\u00a0</mi></math>',
  'plain text',
  '',
  // fast-xml-parser's `maxNestedTags`: 101 open elements parse, 102 do not.
  `<math>${'<mrow>'.repeat(99)}<mi>x</mi>${'</mrow>'.repeat(99)}</math>`,
  `<math>${'<mrow>'.repeat(100)}<mi>x</mi>${'</mrow>'.repeat(100)}</math>`,
  '<math><mi>&amp;lt;</mi></math>',
  '<math><mi>a</mi><?pi x?><mi>b</mi></math>',
  ' <?xml version="1.0"?><math><mi>a</mi></math>',
  '<math><mi __proto__="1" __proto__="2">x</mi></math>',
  '<math\n><mi>x</mi></math >',
  '<math/>',
  '<math><mi>x</mi></math><!-- after -->',
  '<math><__proto__>x</__proto__></math>',
  '<math><mi>&#;</mi><mi>&abcdefghijklmnopqrstuvwxyz;</mi></math>',
  '<math><mfenced open="" close="" separators="|"><mi>a</mi><mi>b</mi></mfenced></math>',
  // An astral separator: `charAt(0)` takes its high surrogate, which the saved note holds as U+FFFD.
  '<math><mfenced separators="\u{1D465};"><mi>a</mi><mi>b</mi></mfenced></math>',
  // A `<![` section that is not CDATA: `substring` swaps its ends when it is shorter than `<![CDATA[`.
  '<math><mi><![x[a]]>y</mi></math>',
  '<math><mi><![CDATA[]]>y</mi></math>',
  '<math><mi><![\u{1D465}[]]>y</mi></math>',
  '<math><mi><![abcdefgh[ij]]>y</mi></math>'
]

const INK = `<?xml version="1.0" encoding="UTF-8"?>
<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML">
  <inkml:definitions>
    <inkml:brush xml:id="br1">
      <inkml:brushProperty name="color" value="#FF0000"/>
      <inkml:brushProperty name="width" value="100"/>
      <inkml:brushProperty name="height" value="100"/>
      <inkml:brushProperty name="transparency" value="0.5"/>
    </inkml:brush>
  </inkml:definitions>
  <inkml:trace brushRef="#br1">100 200, 300 400, 500 600</inkml:trace>
</inkml:ink>`

const INKML = [
  INK,
  `${INK}\n--MultipartBoundary--`,
  '<ink xmlns="http://www.w3.org/2003/InkML"><trace>5 5</trace></ink>',
  '<ink><trace brushRef="#missing">0 0, 10 10</trace></ink>',
  '<ink><trace>0.5 0.5, 1 1</trace></ink>',
  '<ink><trace>0.125 7.5e-1, 2.5 3</trace></ink>',
  '',
  '   ',
  '<ink></ink>',
  '<ink><trace></trace></ink>',
  'not xml <<<',
  '<ink xmlns="http://www.w3.org/2003/InkML"><definitions><brush xml:id="b"><brushProperty name="transparency" value="160"/></brush></definitions><trace brushRef="#b">0 0, 10 10</trace></ink>',
  '<ink><definitions><brush xml:id="b"><brushProperty name="color" value="#000&quot; onload=&quot;alert(1)"/></brush></definitions><trace brushRef="#b">0 0, 5 5</trace></ink>',
  "<ink><trace>0 0, 'x y, 10 10</trace></ink>",
  '<ink><definitions><brush xml:id="b"><brushProperty name="width" value="thick"/></brush></definitions><trace brushRef="#b">0 0, 5 5</trace></ink>',
  '<ink><definitions><brush id="b"><brushProperty name="width" value="0.05"/><brushProperty name="transparency" value="0.375"/><brushProperty name="color" value=" rgb(1, 2, 3) "/></brush></definitions><trace brushRef="b">1 2 3, 4 5 6, 7</trace></ink>',
  '<ink><trace>1 1</trace><traceGroup><trace>2 2, 3 3</trace></traceGroup><trace>4 4, 5 5</trace></ink>',
  '<ink><traceGroup><trace>2 2</trace></traceGroup><trace>4 4</trace><traceGroup><trace>9 9</trace></traceGroup></ink>',
  '<ink><trace>12abc 3, -4 +5, 1e3 2E2, .5 5., Infinity 1</trace></ink>',
  '<ink><trace>-2.5 -0.00005, 2.5 0.00015</trace></ink>',
  '<ink><trace>99999999999999999999999 1, 0 0</trace></ink>',
  '<ink><trace>1\n2,\n3 4</trace></ink>',
  '<ink><trace>1\t2, 3\u00a04</trace></ink>',
  '<ink><definitions><brush xml:id="a"><brushProperty name="width" value="10"/></brush><brush xml:id="a"><brushProperty name="width" value="20"/></brush><brush><brushProperty name="width" value="30"/></brush></definitions><trace brushRef="#a">0 0, 1 1</trace></ink>',
  '<ink><definitions><brush xml:id="b"><brushProperty name="transparency" value="-3"/><brushProperty name="height" value="x"/><brushProperty name="color" value="&lt;&gt;"/></brush></definitions><trace brushRef="#b">0 0, 1 1</trace></ink>',
  '<ink><definitions><brush xml:id="b"><brushProperty name="transparency" value="300"/><brushProperty value="1"/><brushProperty name="width"/></brush></definitions><trace brushRef="#b" xml:id="t">0 0, 1 1</trace></ink>',
  '<ink><trace>0 0, 1 1</trace></ink>--boundary\n<ink><trace>5 5</trace></ink>',
  '<inkml:ink><inkml:trace>1 1, 2 2</inkml:trace></inkml:ink>',
  '<ink><trace><![CDATA[1 1, 2 2]]></trace></ink>',
  '<ink><trace>1 1, 2 2<!-- c --></trace></ink>',
  '<ink><trace>1 1, 2 2</ink>',
  '<ink><trace>3 3, 4 4</trace>',
  `<ink>${'<g>'.repeat(99)}<trace>1 1, 2 2</trace>${'</g>'.repeat(99)}</ink>`,
  `<ink>${'<g>'.repeat(100)}<trace>1 1, 2 2</trace>${'</g>'.repeat(100)}</ink>`,
  '<ink><b2><trace>1 1</trace></b2><x><trace>5 5</trace></x><2><trace>3 3, 4 4</trace></2><10><trace>7 7</trace></10><1><trace>2 2, 9 9</trace></1><01><trace>8 8</trace></01></ink>',
  '<ink><__proto__><trace>1 1</trace></__proto__></ink>',
  '<ink><trace>1 1, 2 2</trace><?pi a="b"?></ink>',
  '<inkml:ink xmlns:inkml="x"><inkml:definitions><inkml:brush xml:id="b"><inkml:brushProperty name="color" value="#00FF00"/></inkml:brush></inkml:definitions><inkml:trace\tinkml:brushRef="#b">1 1, 2 2</inkml:trace><trace a:b:brushRef="#b">3 3, 4 4</trace></inkml:ink>',
  '<ink><trace>1 1, <x/>2 2</trace><trace a="1">3 3<x/>, 4 4</trace></ink>',
  '<ink><trace brushRef=\'#b\' brushRef="#c">1 1, 2 2</trace><brush id="c"><brushProperty name="width" value="5"/></brush></ink>',
  '<ink><trace>1 1, 2 2</trace',
  '<ink><trace>1 1, 2 2</trace><!-- open',
  '<ink><trace a="1>1 1, 2 2</trace></ink>',
  '<ink><trace>1 1, 2 2</trace><![CDATA[x</ink>',
  '<ink><trace><![x[]]>1 1, 2 2</trace></ink>'
]

function buildVectors() {
  return {
    // `toWellFormed`: the note on disk holds U+FFFD where the LaTeX has a lone surrogate.
    mathml: MATHML.map((input) => ({
      input,
      output: mathmlToLatex(input)?.toWellFormed() ?? null
    })),
    inkml: INKML.map((input) => ({ input, output: inkmlToSvg(input) }))
  }
}

describe('OneNote ink and formula vectors', () => {
  it('match the committed file', () => {
    const json = `${JSON.stringify(buildVectors(), null, 2)}\n`
    if (process.env.MEMRY_WRITE_VECTORS === '1') {
      fs.mkdirSync(path.dirname(VECTOR_FILE), { recursive: true })
      fs.writeFileSync(VECTOR_FILE, json)
    }
    expect(fs.readFileSync(VECTOR_FILE, 'utf8')).toBe(json)
  })
})
