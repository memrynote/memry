import { appendFileSync } from 'node:fs'
import { test as base } from '../../fixtures/sync-auth-fixtures'
import { openLink } from './a7-transport'
export { expect } from '../../fixtures/sync-auth-fixtures'

export function markPhase(phase: string): void {
  const file = process.env.A7_PHASE_FILE
  if (!file || !/^[a-z0-9:_-]+$/.test(phase)) return
  try {
    appendFileSync(file, `${phase}\n`, 'utf8')
  } catch {
    // ignore phase write errors
  }
}

export const test = base.extend<{
  link: Awaited<ReturnType<typeof openLink>>
  syncServerUrl: string
}>({
  link: async ({ syncBootstrap }, runTest) => {
    markPhase('fixture:sync-bootstrap-ok')
    const link = await openLink(syncBootstrap.serverUrl)
    markPhase('fixture:link-open')
    try {
      await runTest(link)
    } finally {
      await link.close()
      markPhase('fixture:link-close')
    }
  },
  syncServerUrl: async ({ link }, runTest) => {
    await runTest(link.url)
  }
})
