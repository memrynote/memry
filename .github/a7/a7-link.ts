import { test as base } from '../../fixtures/sync-auth-fixtures'
import { openLink } from './a7-transport'
export { expect } from '../../fixtures/sync-auth-fixtures'

export const test = base.extend<{
  link: Awaited<ReturnType<typeof openLink>>
  syncServerUrl: string
}>({
  link: async ({ syncBootstrap }, runTest) => {
    const link = await openLink(syncBootstrap.serverUrl)
    try {
      await runTest(link)
    } finally {
      await link.close()
    }
  },
  syncServerUrl: async ({ link }, runTest) => {
    await runTest(link.url)
  }
})
