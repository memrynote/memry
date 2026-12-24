import { describe, expect, it } from 'vitest'
import { extractStickyPasteText, type StickyClipboardData } from './sticky-paste'

function clipboard(entries: Record<string, string>): StickyClipboardData {
  const types = Object.keys(entries)
  return {
    types,
    getData: (type: string) => entries[type] ?? ''
  }
}

describe('extractStickyPasteText', () => {
  it('keeps enclosing lists, headings, and code blocks when Chromium places StartFragment inside them', () => {
    expect(
      extractStickyPasteText(
        clipboard({
          'text/html':
            'Version:0.9\r\nStartHTML:00000097\r\n<html><body><ul><!--StartFragment--><li>First item</li><li>Second item</li><!--EndFragment--></ul></body></html>',
          'text/plain': 'First item\nSecond item'
        })
      )
    ).toBe('- First item\n- Second item')

    expect(
      extractStickyPasteText(
        clipboard({
          'text/html':
            '<html><body><pre><code class="language-ts"><!--StartFragment-->const a = 1\nconst b = 2<!--EndFragment--></code></pre></body></html>',
          'text/plain': 'const a = 1\nconst b = 2'
        })
      )
    ).toBe('```ts\nconst a = 1\nconst b = 2\n```')

    expect(
      extractStickyPasteText(
        clipboard({
          'text/html':
            '<html><body><h3><!--StartFragment-->Key findings<!--EndFragment--></h3></body></html>',
          'text/plain': 'Key findings'
        })
      )
    ).toBe('### Key findings')
  })

  it('prefers semantic HTML over plain text even when code inside HTML contains hash comments or backticks', () => {
    const html = [
      '<p>Try this:</p>',
      '<h3>Steps</h3>',
      '<ul><li>Run it</li><li>Check logs</li></ul>',
      '<pre><code class="language-bash"># Start server\nnpm start</code></pre>'
    ].join('')
    const plain = 'Try this:\n\nSteps\n\nRun it\n\nCheck logs\n\n# Start server\nnpm start'

    expect(extractStickyPasteText(clipboard({ 'text/html': html, 'text/plain': plain }))).toBe(
      [
        'Try this:',
        '',
        '### Steps',
        '',
        '- Run it',
        '- Check logs',
        '',
        '```bash',
        '# Start server',
        'npm start',
        '```'
      ].join('\n')
    )
  })

  it('prefers markdown text/plain ahead of wrapper-only HTML, preserves VS Code plain text, and uses Memry plain markdown for blocknote/html', () => {
    expect(
      extractStickyPasteText(
        clipboard({
          'text/html': '<div>### Summary</div><div>- first item</div><div>- second item</div>',
          'text/plain': '### Summary\n\n- first item\n- second item'
        })
      )
    ).toBe('### Summary\n\n- first item\n- second item')

    expect(
      extractStickyPasteText(
        clipboard({
          'vscode-editor-data': '{"mode":"typescript"}',
          'text/html': '<div><span>const a = 1</span></div><div><span>const b = 2</span></div>',
          'text/plain': 'const a = 1\r\nconst b = 2'
        })
      )
    ).toBe('const a = 1\nconst b = 2')

    expect(
      extractStickyPasteText(
        clipboard({
          'blocknote/html': '<p>copied</p>',
          'text/html': '<p>copied</p>',
          'text/plain': '- copied'
        })
      )
    ).toBe('- copied')
  })

  it('unwraps Google Docs normal-weight bold containers, keeps leading text in bare HTML fragments, and trims leading space after <br>', () => {
    expect(
      extractStickyPasteText(
        clipboard({
          'text/html':
            '<b style="font-weight:normal"><p>Paragraph one.</p><p>Line one<br>\n  Line two</p></b>',
          'text/plain': 'Paragraph one.\nLine one\nLine two'
        })
      )
    ).toBe('Paragraph one.\n\nLine one\nLine two')

    expect(
      extractStickyPasteText(
        clipboard({
          'text/html': 'Hello <strong>world</strong> and <a href="https://example.com">docs</a>',
          'text/plain': 'Hello world and docs'
        })
      )
    ).toBe('Hello **world** and [docs](https://example.com)')
  })

  it('normalizes WebKit Apple-converted-space, multi-paragraph list items, empty headings, and whitespace-only emphasis', () => {
    expect(
      extractStickyPasteText(
        clipboard({
          'text/html':
            '<h3></h3><ul><li><p>First sentence.</p><p>Second sentence.</p></li></ul><p>a<span class="Apple-converted-space">\u00a0</span><strong>   </strong>b</p>',
          'text/plain': 'First sentence.\nSecond sentence.\na b'
        })
      )
    ).toBe('- First sentence. Second sentence.\n\na b')
  })

  it('handles large internal whitespace runs inside emphasis in linear time and returns null for image-only payloads', () => {
    const spaced = `a${' '.repeat(25_000)}b`
    expect(
      extractStickyPasteText(
        clipboard({
          'text/html': `<p><strong>${spaced}</strong></p>`,
          'text/plain': spaced
        })
      )
    ).toBe('**a b**')

    expect(extractStickyPasteText(clipboard({}))).toBeNull()
  })

  it('preserves sibling nested lists, wrapped nested lists, code blocks and line breaks inside list items, and custom web component blocks', () => {
    expect(
      extractStickyPasteText(
        clipboard({
          'text/html': '<ul><li>Parent</li><ul><li>Child A</li><li>Child B</li></ul></ul>',
          'text/plain': 'Parent\nChild A\nChild B'
        })
      )
    ).toBe('- Parent\n  - Child A\n  - Child B')

    expect(
      extractStickyPasteText(
        clipboard({
          'text/html': '<ul><li><div>Parent</div><div><ul><li>Child</li></ul></div></li></ul>',
          'text/plain': 'Parent\nChild'
        })
      )
    ).toBe('- Parent\n  - Child')

    expect(
      extractStickyPasteText(
        clipboard({
          'text/html':
            '<ol><li><p>Run this:</p><pre><code class="language-bash">npm install\nnpm start</code></pre></li><li><p>Run <code>npm test</code><br>Then check logs</p></li></ol>',
          'text/plain': 'Run this:\nnpm install\nnpm start\nRun npm test\nThen check logs'
        })
      )
    ).toBe(
      [
        '1. Run this:',
        '   ```bash',
        '   npm install',
        '   npm start',
        '   ```',
        '2. Run `npm test`  ',
        '   Then check logs'
      ].join('\n')
    )

    expect(
      extractStickyPasteText(
        clipboard({
          'text/html':
            '<message-content><p>First paragraph.</p><h3>Key findings</h3><ul><li><p>One.</p><strong>Two.</strong></li></ul></message-content>',
          'text/plain': 'First paragraph.\nKey findings\nOne.\nTwo.'
        })
      )
    ).toBe('First paragraph.\n\n### Key findings\n\n- One. **Two.**')
  })

  it('keeps wrapper-only div HTML as indented plain text, normalizes unicode bullets, and escapes tricky markdown syntax', () => {
    expect(
      extractStickyPasteText(
        clipboard({
          'text/html': '<div>function foo() {</div><div>    return 1;</div><div>}</div>',
          'text/plain': 'function foo() {\n    return 1;\n}'
        })
      )
    ).toBe('function foo() {\n    return 1;\n}')

    expect(
      extractStickyPasteText(
        clipboard({
          'text/html': '<p>• one</p><p>• two</p>',
          'text/plain': '• one\n• two'
        })
      )
    ).toBe('- one\n- two')

    expect(
      extractStickyPasteText(
        clipboard({
          'text/html':
            '<h3>Title<br>Subtitle</h3><p>Check<a href="https://example.com"> [1] </a>and <a href="https://example.com">C:\\</a> and <a href="https://example.com">Line 1<br>Line 2</a> and <a href="https://example.com"><code>Array[T]</code></a> and <code>a`b\nc</code></p><p><a href="https://github.com/org/repo"><img src="https://img.shields.io/badge/ci-ok-green" alt="Figure [1]"></a></p><pre class="language-ts"><code class="hljs">```ts\nx\n\ny\n```</code></pre><blockquote></blockquote><table><tr><th>Type</th></tr><tr><td>a | b</td></tr></table>',
          'text/plain': 'Title Subtitle'
        })
      )
    ).toBe(
      [
        '### Title Subtitle',
        '',
        'Check [\\[1\\]](https://example.com) and [C:\\\\](https://example.com) and [Line 1 Line 2](https://example.com) and [`Array[T]`](https://example.com) and ``a`b c``',
        '',
        '[![Figure \\[1\\]](https://img.shields.io/badge/ci-ok-green)](https://github.com/org/repo)',
        '',
        '````ts',
        '```ts',
        'x',
        '',
        'y',
        '```',
        '````',
        '',
        '| Type |',
        '| --- |',
        '| a \\| b |'
      ].join('\n')
    )
  })
})
