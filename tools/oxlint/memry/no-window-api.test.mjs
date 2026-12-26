import { describe, it } from 'node:test'
import { RuleTester } from 'oxlint/plugins-dev'
import plugin from './index.mjs'

RuleTester.describe = describe
RuleTester.it = it

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'ts' } } })

tester.run('no-window-api', plugin.rules['no-window-api'], {
  valid: [
    'const api = createClient(); api.x()',
    'client?.api.x()',
    "client['api']",
    'frame.window.api',
    'document.api',
    'parent.api',
    'top.api',
    'window[api]',
    'window.apiClient',
    'function read(window) { return (window as Client).api }',
    'const self = client; self?.api',
    "function read(globalThis) { return globalThis['api'] }"
  ],
  invalid: [
    'window.api.x()',
    'globalThis.api',
    'self.api',
    "window['api']",
    'window?.api?.x()',
    "globalThis?.['api']",
    'self[`api`]',
    '(window as Window).api',
    '(<Window>self).api',
    "(globalThis satisfies Window)!?.['api' as const]"
  ].map((code) => ({ code, errors: [{ messageId: 'legacyApi' }] }))
})
