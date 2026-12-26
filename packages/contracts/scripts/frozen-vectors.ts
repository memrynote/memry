import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import type { VectorClass } from './vector-classes.ts'

function repoPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !/[\\:\0]/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  )
}

/** Paths in FROZEN.json are repository-relative: some oracles live outside contracts. */
export function frozenClasses(
  dir: string,
  live: readonly VectorClass[],
  check: boolean
): Set<string> {
  const root = resolve(dir, '../../..')
  const rows: unknown = JSON.parse(readFileSync(join(dir, 'FROZEN.json'), 'utf8'))
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('invalid or empty FROZEN.json')

  const names = new Set<string>()
  const files = new Set<string>()
  const verifiers = new Set<string>()
  const failures: string[] = []
  for (const [index, row] of rows.entries()) {
    if (
      !row ||
      typeof row.class !== 'string' ||
      !row.class.trim() ||
      !repoPath(row.file) ||
      row.oracle !== 'electron-final' ||
      typeof row.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(row.sha256) ||
      !Array.isArray(row.verifiedBy) ||
      !row.verifiedBy.length
    ) {
      throw new Error(`invalid FROZEN.json row ${index + 1}`)
    }
    for (const test of row.verifiedBy) {
      if (!repoPath(test) || !test.endsWith('.rs')) throw new Error(`invalid verifier: ${row.file}`)
      verifiers.add(test)
    }
    names.add(row.class)
    const path = join(root, row.file)
    if (files.has(path)) throw new Error(`duplicate frozen file: ${row.file}`)
    files.add(path)
    if (!check) continue
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (
      !stat?.isFile() ||
      createHash('sha256').update(readFileSync(path)).digest('hex') !== row.sha256
    ) {
      failures.push(
        `frozen vector changed: ${row.file}; frozen vectors are regenerated only from commit electron-final`
      )
    }
  }
  for (const cls of live) {
    if (names.has(cls.name) || cls.files.some((file) => files.has(join(dir, file.path)))) {
      throw new Error(`live class overlaps FROZEN.json: ${cls.name}`)
    }
  }
  if (check) {
    for (const test of verifiers) {
      if (!lstatSync(join(root, test), { throwIfNoEntry: false })?.isFile()) {
        failures.push(`missing Rust verifier: ${test}`)
      }
    }
  }
  if (failures.length) throw new Error(failures.join('\n'))
  return names
}
