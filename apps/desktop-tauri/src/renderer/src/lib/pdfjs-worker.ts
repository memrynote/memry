/**
 * The one owner of PDF.js's worker for every react-pdf view (the note's PDF
 * block and the full-page viewer). `GlobalWorkerOptions` is a process-wide
 * singleton, so a second module that sets it overrides this one.
 *
 * The worker is the legacy build: the modern one calls `Promise.withResolvers`
 * and `URL.parse` raw, which WebKit lacks below Safari 18 / WebKitGTK 2.46, and
 * the legacy one installs both with core-js. The main thread gets the legacy
 * build through the `pdfjs-dist` alias of `scripts/pdfjs-legacy-plugin.ts`.
 *
 * @module lib/pdfjs-worker
 */

import { pdfjs } from 'react-pdf'
// oxlint-disable-next-line import/default -- Vite's `?url` suffix default-exports the asset URL; the linter cannot resolve the query import
import pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = pdfjsWorker
