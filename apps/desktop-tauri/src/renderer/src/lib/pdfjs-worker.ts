/**
 * The one owner of PDF.js's engine setup for every react-pdf view (the note's
 * PDF block and the full-page viewer). `GlobalWorkerOptions` is a process-wide
 * singleton, so a second module that sets it overrides this one.
 *
 * pdfjs-dist 5's main build calls `Promise.withResolvers` without a polyfill.
 * WebKit ships it only from Safari 17.4 (WebKitGTK 2.44), below the app's
 * declared floor (macOS 13, older WebKitGTK), so every PDF failed to load
 * there. The calls run when a document loads, not when the module evaluates,
 * so defining it here, before any view renders, is early enough. The worker
 * comes from the legacy build of the same version, which polyfills its own
 * thread with core-js.
 *
 * @module lib/pdfjs-worker
 */

import { pdfjs } from 'react-pdf'
// oxlint-disable-next-line import/default -- Vite's `?url` suffix default-exports the asset URL; the linter cannot resolve the query import
import pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

function withResolvers<T>(this: PromiseConstructor): PromiseWithResolvers<T> {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new this<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

if (typeof Promise.withResolvers !== 'function') {
  Object.defineProperty(Promise, 'withResolvers', {
    configurable: true,
    writable: true,
    value: withResolvers
  })
}

pdfjs.GlobalWorkerOptions.workerSrc = pdfjsWorker
