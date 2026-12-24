import { fileURLToPath } from 'node:url'

import { selectShardedTwoDeviceSpecs } from './harness/shard-specs'
import { capability, sharedConfig } from './wdio.shared'

const specsRoot = fileURLToPath(new URL('./specs', import.meta.url))

// Instances A and B; the launcher gives each a free port.
export const config = {
  ...sharedConfig,
  specs: process.env.MEMRY_E2E_SHARD
    ? selectShardedTwoDeviceSpecs(specsRoot, process.env.MEMRY_E2E_SHARD)
    : ['./specs/two-device/**/*.e2e.ts'],
  maxInstances: 1,
  capabilities: { A: { capabilities: capability() }, B: { capabilities: capability() } }
}
