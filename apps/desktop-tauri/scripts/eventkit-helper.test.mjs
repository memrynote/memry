// The macOS Calendar helper keeps answering after EventKit posts EKEventStoreChanged from the
// helper's own main queue, as `-[EKEventStore _accessStatusChanged]` does after the first Allow
// (#7342). The helper is built from the real main.swift (both shells) plus a small Objective-C
// object whose constructor turns SIGUSR1 into that post, so the run never asks for Calendar
// access and never reads a calendar: it only sends unknown-method requests.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const sources = {
  tauri: join(repoRoot, 'apps/desktop-tauri/eventkit/main.swift'),
  electron: join(repoRoot, 'apps/desktop/native/eventkit/main.swift')
}
// A deadlocked helper never answers; this only stops the test from hanging with it.
const WATCHDOG_MS = 30_000

const injector = `
#import <EventKit/EventKit.h>
#include <signal.h>

static dispatch_source_t source;

__attribute__((constructor)) static void memry_test_inject(void) {
  signal(SIGUSR1, SIG_IGN);
  source = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGUSR1, 0,
                                  dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0));
  dispatch_source_set_event_handler(source, ^{
    dispatch_async(dispatch_get_main_queue(), ^{
      [[NSNotificationCenter defaultCenter] postNotificationName:EKEventStoreChangedNotification
                                                          object:nil];
    });
  });
  dispatch_resume(source);
}
`

const workDir =
  process.platform === 'darwin' ? mkdtempSync(join(tmpdir(), 'memry-eventkit-test-')) : null
after(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true })
})

function buildHelper(name, source) {
  const injectorSource = join(workDir, 'inject.m')
  const injectorObject = join(workDir, 'inject.o')
  writeFileSync(injectorSource, injector)
  execFileSync('xcrun', ['clang', '-fobjc-arc', '-c', injectorSource, '-o', injectorObject])
  const binary = join(workDir, `memry-eventkit-${name}`)
  execFileSync('xcrun', [
    'swiftc',
    '-swift-version',
    '5',
    '-framework',
    'EventKit',
    source,
    injectorObject,
    '-o',
    binary
  ])
  return binary
}

function startHelper(binary) {
  const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] })
  const pending = []
  const queued = []
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    const waiter = pending.findIndex((entry) => entry.match(message))
    if (waiter === -1) {
      queued.push(message)
    } else {
      pending.splice(waiter, 1)[0].resolve(message)
    }
  })
  const next = (label, match) => {
    const index = queued.findIndex(match)
    if (index !== -1) return Promise.resolve(queued.splice(index, 1)[0])
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`the helper sent no ${label} within ${WATCHDOG_MS} ms`)),
        WATCHDOG_MS
      )
      pending.push({
        match,
        resolve: (message) => {
          clearTimeout(timer)
          resolve(message)
        }
      })
    })
  }
  const ping = async (id) => {
    child.stdin.write(`${JSON.stringify({ id, method: 'ping' })}\n`)
    return next(`answer to request ${id}`, (message) => message.id === id)
  }
  return { child, next, ping }
}

test('the Tauri and Electron helpers are the same file', () => {
  assert.equal(readFileSync(sources.tauri, 'utf8'), readFileSync(sources.electron, 'utf8'))
})

for (const [name, source] of Object.entries(sources)) {
  test(
    `${name} helper answers after a store change posted on its main queue`,
    { skip: process.platform !== 'darwin' && 'the EventKit helper is macOS only' },
    async () => {
      const helper = startHelper(buildHelper(name, source))
      try {
        assert.deepEqual(await helper.next('ready', (message) => message.event === 'ready'), {
          event: 'ready',
          protocol: 1
        })
        // An answer means dispatchMain() is serving the main queue, the state the app is in
        // when the user clicks Allow.
        assert.equal((await helper.ping(1)).error.code, 'unknown_method')

        helper.child.kill('SIGUSR1')
        assert.deepEqual(await helper.next('changed', (message) => message.event === 'changed'), {
          event: 'changed'
        })
        assert.equal((await helper.ping(2)).error.code, 'unknown_method')
      } finally {
        helper.child.kill()
      }
    }
  )
}
