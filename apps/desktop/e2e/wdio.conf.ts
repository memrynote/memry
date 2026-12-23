import { fileURLToPath } from 'node:url'

import { selectShardedSpecs } from './harness/shard-specs'
import { capability, sharedConfig } from './wdio.shared'

const specsRoot = fileURLToPath(new URL('./specs', import.meta.url))
const specs = process.env.MEMRY_E2E_SHARD
  ? selectShardedSpecs(specsRoot, process.env.MEMRY_E2E_SHARD)
  : ['./specs/**/*.e2e.ts']

export const config = {
  ...sharedConfig,
  specs,
  exclude: ['./specs/two-device/**'],
  // One app per worker. CI raises it to the runner's vCPU count (`MEMRY_E2E_WORKERS`).
  maxInstances: Number(process.env.MEMRY_E2E_WORKERS) || 2,
  capabilities: [capability()]
}
