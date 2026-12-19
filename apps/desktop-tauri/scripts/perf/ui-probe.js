// The in-page probe of the performance gate (#3558 Design, "Typing latency and note switch" and
// "Command round trip"). `uiProbe` is one plain function whose source the driver sends into the
// app's page, the same text for both apps: WebDriver `execute/async` for the Tauri e2e build,
// CDP `Runtime.evaluate` for the Electron release. Everything it uses lives inside it, because
// only its source crosses. It times in the page, so the driver's transport is not in the numbers,
// and it returns raw samples: `scripts/perf/run-ui-probe.mjs` reduces them, and only
// `scripts/perf/compare.mjs` holds a limit.
//
// Steps (`input.step`):
// - `note-ids`: `{ titles }` -> the id of each note title, from the app's notes list.
// - `open-note`: `{ id, title, first }` opens the note's tab and puts the caret at the end of the
//   paragraph that starts with `first`.
// - `type`: `{ count, gap, first }` types `count` characters `gap` ms apart with the browser's
//   `insertText` command (WebDriver key actions put no text into a contenteditable). A key's
//   latency runs from the command to the end of the first frame after the editor's DOM changed
//   (`requestAnimationFrame`, then a task). `handled` stops after the command and one task.
// - `prepare-switch`: `{ ids, first }` opens the Collections section, waits for every note's row
//   and opens the first note.
// - `switch`: `{ targets, gap }` clicks each target's sidebar row and times the click to the end
//   of the first frame in which a visible editor holds the target's heading.
// - `echo`: `{ warmup, calls, payload }` calls `e2e_perf_echo` `warmup` times, then times `calls`
//   sequential awaited calls. Answers null in Electron, which has no such command.
// - `note-count`: the number of notes the app lists.
// - `seed`: `{ prefix, projectId, taskFrom, taskCount, inboxFrom, inboxCount }` creates tasks in
//   the project (a new one when `projectId` is null) and text captures through the app's own
//   create commands, numbered from `taskFrom` and `inboxFrom`; answers `{ projectId }`. The driver
//   calls it in chunks, so one call stays inside the driver's script timeout.
// - `commands`: `{ calls, warmup, runs }` times each named hot command `runs` times after
//   `warmup` untimed calls, as the renderer sees it (the awaited call).

/**
 * @param {{ step: string } & Record<string, any>} input
 * @returns {Promise<unknown>}
 */
export async function uiProbe(input) {
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the function body is serialized into the page, so every helper lives inside it
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the function body is serialized into the page, so every helper lives inside it
  const frame = () => new Promise((done) => requestAnimationFrame(() => done()))
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the function body is serialized into the page, so every helper lives inside it
  const task = () =>
    new Promise((done) => {
      const channel = new MessageChannel()
      channel.port1.addEventListener('message', () => done())
      channel.port1.start()
      channel.port2.postMessage(0)
    })

  // The commands the probe calls, by their Tauri name: the Tauri argument key and the Electron
  // preload function (`window.api`), which takes the same input object.
  const COMMANDS = {
    notes_list: ['options', (api) => api.notes.list],
    tasks_list: ['input', (api) => api.tasks.list],
    tasks_project_create: ['input', (api) => api.tasks.createProject],
    tasks_create: ['input', (api) => api.tasks.create],
    inbox_list: ['input', (api) => api.inbox.list],
    inbox_capture_text: ['input', (api) => api.inbox.captureText],
    calendar_get_range: ['input', (api) => api.calendar.getRange],
    search_query: ['input', (api) => api.search.query]
  }
  const tauri = window.__TAURI__?.core
  const call = (name, arg) => {
    const route = COMMANDS[name]
    if (!route) throw new Error(`the probe has no route for ${name}`)
    const [key, electron] = route
    if (tauri) return tauri.invoke(name, { [key]: arg })
    if (!window.api) throw new Error('neither window.__TAURI__ nor window.api is in the page')
    return electron(window.api)(arg)
  }
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the function body is serialized into the page, so every helper lives inside it
  const shows = (heading) =>
    [...document.querySelectorAll('.ProseMirror')].some(
      (editor) =>
        editor.offsetParent !== null &&
        [...editor.querySelectorAll('[data-content-type="heading"], h1, h2, h3, h4, h5, h6')].some(
          (node) => node.textContent.trim() === heading
        )
    )
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the function body is serialized into the page, so every helper lives inside it
  const row = (id) => document.querySelector(`[data-tree-node-id="${CSS.escape(id)}"]`)

  switch (input.step) {
    case 'note-ids': {
      const page = await call('notes_list', { limit: 1000 })
      const ids = {}
      for (const title of input.titles) {
        const note = page.notes.find((n) => n.title === title)
        if (!note) return null
        ids[title] = note.id
      }
      return ids
    }

    case 'note-count':
      return (await call('notes_list', { limit: 1 })).total

    case 'open-note': {
      const { id, title, first } = input
      const deadline = performance.now() + 60_000
      for (;;) {
        window.dispatchEvent(new CustomEvent('memry:test-open-note', { detail: { id, title } }))
        await sleep(500)
        const editors = [...document.querySelectorAll('.ProseMirror[contenteditable="true"]')]
        const editor = editors.find((e) => e.offsetParent !== null && e.textContent.includes(first))
        if (editor) {
          const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT)
          let node
          while ((node = walker.nextNode()) && !node.data.includes(first));
          if (!node) throw new Error('first paragraph not found')
          editor.focus()
          const range = document.createRange()
          range.setStart(node, node.data.length)
          range.collapse(true)
          const selection = window.getSelection()
          selection.removeAllRanges()
          selection.addRange(range)
          return { blocks: editor.querySelectorAll('[data-node-type="blockContainer"]').length }
        }
        if (performance.now() > deadline) throw new Error(`note ${id} did not open`)
      }
    }

    case 'type': {
      const { count, gap, first } = input
      const editor = document.activeElement?.closest('.ProseMirror')
      if (!editor) throw new Error('the editor lost focus')
      const line = () => {
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT)
        let node
        while ((node = walker.nextNode()) && !node.data.startsWith(first.slice(0, 12)));
        return node?.data.length ?? -1
      }
      const before = line()
      const latencies = []
      const handled = []
      const letters = 'abcdefghijklmnopqrstuvwxyz '
      for (let i = 0; i < count; i++) {
        await sleep(gap)
        let changed = false
        const observer = new MutationObserver(() => (changed = true))
        observer.observe(editor, { subtree: true, childList: true, characterData: true })
        const start = performance.now()
        // oxlint-disable-next-line typescript/no-deprecated -- the browser's own text insertion, as the e2e harness types (pw-compat/page.ts)
        document.execCommand('insertText', false, letters[i % letters.length])
        await task()
        handled.push(performance.now() - start)
        let painted = Infinity
        for (let f = 0; f < 120; f++) {
          await frame()
          await task()
          if (changed) {
            painted = performance.now()
            break
          }
        }
        observer.disconnect()
        latencies.push(painted - start)
      }
      return { latencies, handled, grew: line() - before }
    }

    case 'prepare-switch': {
      const { ids, first } = input
      const deadline = performance.now() + 60_000
      for (;;) {
        const header = document.querySelector('#section-header-collections')
        if (header && header.getAttribute('aria-expanded') !== 'true') header.click()
        const missing = ids.filter((id) => !row(id))
        if (missing.length === 0) break
        if (performance.now() > deadline)
          throw new Error(`no sidebar row for ${missing.join(', ')}`)
        await sleep(500)
      }
      row(first.id).click()
      while (!shows(first.heading)) {
        if (performance.now() > deadline) throw new Error(`note ${first.id} did not open`)
        await sleep(100)
      }
      return true
    }

    case 'switch': {
      const { targets, gap } = input
      const latencies = []
      for (const { id, heading } of targets) {
        await sleep(gap)
        const target = row(id)
        if (!target) throw new Error(`no sidebar row for note ${id}`)
        if (shows(heading)) throw new Error(`"${heading}" already shows before its click`)
        const start = performance.now()
        target.click()
        let shown
        // About 10 s of frames at 60 Hz.
        for (let f = 0; f < 600 && shown === undefined; f++) {
          await frame()
          await task()
          if (shows(heading)) shown = performance.now()
        }
        if (shown === undefined)
          throw new Error(`the editor never showed "${heading}" of note ${id}`)
        latencies.push(shown - start)
      }
      return latencies
    }

    case 'echo': {
      if (!tauri) return null
      const { warmup, calls, payload } = input
      for (let i = 0; i < warmup; i++) await tauri.invoke('e2e_perf_echo', { payload })
      const samples = []
      for (let i = 0; i < calls; i++) {
        const start = performance.now()
        const answer = await tauri.invoke('e2e_perf_echo', { payload })
        samples.push(performance.now() - start)
        if (answer !== payload) throw new Error(`e2e_perf_echo answered ${String(answer)}`)
      }
      return samples
    }

    case 'seed': {
      const { prefix, taskFrom, taskCount, inboxFrom, inboxCount } = input
      let { projectId } = input
      if (!projectId) {
        const created = await call('tasks_project_create', { name: `${prefix} project` })
        projectId = created?.project?.id
        if (!projectId) throw new Error(`tasks_project_create failed: ${JSON.stringify(created)}`)
      }
      for (let i = taskFrom; i < taskFrom + taskCount; i++) {
        const made = await call('tasks_create', { projectId, title: `${prefix} task ${i}` })
        if (!made?.success) throw new Error(`tasks_create ${i} failed: ${JSON.stringify(made)}`)
      }
      for (let i = inboxFrom; i < inboxFrom + inboxCount; i++) {
        const captured = await call('inbox_capture_text', {
          content: `${prefix} capture ${i}`,
          force: true
        })
        if (!captured?.success) {
          throw new Error(`inbox_capture_text ${i} failed: ${JSON.stringify(captured)}`)
        }
      }
      return { projectId }
    }

    case 'commands': {
      const { calls, warmup, runs } = input
      // Driver exceptions lose structured fields. Return the failing command, never samples.
      const invalid = (name, message) => {
        if (input.reportValidation) return { failedValidation: name }
        throw new Error(message)
      }
      const samples = {}
      for (const { name, arg, total, expectedHits, expectedNotes } of calls) {
        try {
          const command = name === 'inbox_search' ? 'search_query' : name
          if (expectedNotes !== undefined) {
            // These count live notes, not FTS rows. Check the actual hits after timing.
            const status = await (tauri
              ? tauri.invoke('vault_get_status')
              : window.api.vault.getStatus())
            const stats = await (tauri
              ? tauri.invoke('search_get_stats')
              : window.api.search.getStats())
            if (
              status.isOpen !== true ||
              status.isIndexing !== false ||
              status.error !== null ||
              stats.totalNotes !== expectedNotes
            ) {
              return invalid(
                name,
                `search_query not ready: open=${status.isOpen}, indexing=${status.isIndexing}, error=${status.error !== null}, notes=${stats.totalNotes}/${expectedNotes}`
              )
            }
          }
          for (let i = 0; i < warmup; i++) await call(command, arg)
          samples[name] = []
          for (let i = 0; i < runs; i++) {
            const start = performance.now()
            const result = await call(command, arg)
            samples[name].push(performance.now() - start)
            if (total !== undefined) {
              const field = { notes_list: 'notes', tasks_list: 'tasks', inbox_list: 'items' }[name]
              const count = result[field]?.length
              const expected = Math.min(total, arg.limit)
              const hasMore = total > expected
              if (count !== expected || result.total !== total || result.hasMore !== hasMore) {
                return invalid(
                  name,
                  `${name} expected ${expected} of ${total}, got ${count} of ${result.total}, hasMore=${result.hasMore}`
                )
              }
            }
            if (expectedNotes !== undefined) {
              const group = result.groups.find((g) => g.type === 'note')
              // Alias matches can also be exact. Require the seeded word in the title or highlighted body.
              const lexical = group?.results.some(
                (hit) =>
                  hit.type === 'note' &&
                  hit.metadata?.type === 'note' &&
                  !hit.metadata.matchedName &&
                  hit.matchType === 'exact' &&
                  typeof hit.id === 'string' &&
                  hit.id.trim() &&
                  (/\bparagraph\b/i.test(hit.title) || /<mark>paragraph<\/mark>/i.test(hit.snippet))
              )
              if (
                !lexical ||
                group.totalInGroup !== group.results.length ||
                !(result.totalCount >= group.totalInGroup)
              ) {
                return invalid(name, 'search_query expected a lexical note hit for "paragraph"')
              }
            }
            if (name === 'inbox_search') {
              // A title fallback can fill the page even when the FTS index is empty.
              const hits = result.groups.find((group) => group.type === 'inbox')?.results ?? []
              const ids = new Set()
              for (const hit of hits) {
                if (
                  hit.type === 'inbox' &&
                  hit.matchType === 'exact' &&
                  typeof hit.id === 'string' &&
                  hit.id
                ) {
                  ids.add(hit.id)
                }
              }
              if (hits.length !== expectedHits || ids.size !== expectedHits) {
                return invalid(
                  name,
                  `inbox_search expected ${expectedHits} distinct exact inbox hits, got ${ids.size} in ${hits.length} results`
                )
              }
            }
          }
        } catch (error) {
          if (!input.reportValidation) throw error
          return { failedCommand: name }
        }
      }
      return samples
    }

    default:
      throw new Error(`unknown probe step ${input.step}`)
  }
}
