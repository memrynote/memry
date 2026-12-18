import { createServer, type ServerResponse } from 'node:http'
import { OCR_LANGUAGE_DATA } from '@memry/contracts/ocr-language-data'
import type { OcrLanguagesState } from '@memry/contracts/ocr-languages-api'
import { expect, test } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

const total = OCR_LANGUAGE_DATA.deu.bytes
const pack = Buffer.alloc(total)
let held: ServerResponse | undefined
let sent = 0
let limit = Math.floor(total / 10)

const server = createServer((request, response) => {
  if (request.url !== '/ocr/v1/deu.traineddata.gz') {
    response.writeHead(404).end()
    return
  }
  held = response
  response.writeHead(200, { 'content-length': total })
  // Pace writes beyond the 250 ms throttle. A single write can split across client reads.
  const timer = setInterval(() => {
    if (response.writableEnded || sent >= limit) return
    const next = Math.min(sent + 32 * 1024, limit)
    response.write(pack.subarray(sent, next))
    sent = next
  }, 350)
  response.once('close', () => clearInterval(timer))
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
if (!address || typeof address === 'string') throw new Error('Missing OCR loopback port')

test.use({ syncServerUrl: `http://127.0.0.1:${address.port}`, extraEnv: { MEMRY_ENV: 'staging' } })
test.afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

test('Settings shows German OCR progress before rejecting a corrupt pack', async ({ page }) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page
    .getByTestId('settings-nav')
    .getByRole('button', { name: 'General', exact: true })
    .click()
  const row = page.getByTestId('ocr-languages-setting')
  await row.getByTestId('ocr-languages-trigger').click()
  await page.getByRole('menuitemcheckbox', { name: 'Deutsch', exact: true }).click()
  await page.keyboard.press('Escape')

  const status = row.getByRole('status')
  await expect(status).toBeVisible()
  await status.scrollIntoViewIfNeeded()
  await expect(status).toHaveText(/^Downloading Deutsch: [1-9]%$/)
  if (!held || held.writableEnded || !sent) throw new Error('Expected a held German OCR response')
  limit = Math.floor(total * 0.6)
  await expect(status).toHaveText(/^Downloading Deutsch: [2-5]\d%$/)
  await expect(status).toBeVisible()
  expect(sent).toBeLessThan(total)

  // Correct length, deliberately wrong SHA-256: only the production pin can reject this body.
  held.end(pack.subarray(sent))
  await expect(status).toContainText('Deutsch: The downloaded data did not match')
  await expect(status.getByRole('button', { name: 'Retry' })).toBeVisible()
  const state = await invoke<OcrLanguagesState>(page, 'ocr_languages_get_state')
  expect(state.statuses.deu).toEqual({ state: 'failed', error: 'errors:ocrLanguages.corrupt' })
})
