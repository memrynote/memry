import assert from 'node:assert/strict'

const followUp = 'Failed payment: How long should someone wait before trying again?'
const photo = 'img[src*="IMG_014"]'

export async function setup({ page, L, rec }) {
  page.setDefaultTimeout(8000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const state = await page.evaluate(async () => {
    const { vault, search: index, settings } = window.api
    const hits = []
    for (const text of ['retry later', 'balance pending']) {
      const response = await index.query({ text, types: ['note'], limit: 20 })
      hits.push(response.groups.flatMap((g) => g.results.map((r) => r.metadata.path)))
    }
    return [
      (await vault.getStatus()).path,
      innerWidth,
      innerHeight,
      devicePixelRatio,
      hits,
      await settings.getSidebarSectionOrder()
    ]
  })
  assert.match(state.shift(), /\/memry-e2e-agent-[^/]+\/Maya$/)
  assert.deepEqual(state, [
    1600,
    900,
    2,
    [['Harbor/IMG_015.png'], ['Harbor/Checkout review.md']],
    ['collections', 'projects', 'canvases', 'bookmarks', 'tags']
  ])
  await L('[data-testid="home-page"]').waitFor()
  await L('[data-tree-node-id="folder-Harbor"] [aria-label="Collapse folder"]').waitFor()
  assert.equal(await L('[role=dialog]:visible').count(), 0)
  rec.mouse = { x: 1150, y: 240 }
}

async function search({ rec, L, zoom, at }, query, match, start, finish) {
  await rec.key('Meta+k')
  const input = L('[cmdk-input]')
  await input.waitFor()
  zoom(560, 206, 3.9)
  await at(start)
  await rec.type(query, { cps: 9 })
  assert.equal(await input.inputValue(), query)
  const row = L('[cmdk-item][data-selected="true"]').filter({ hasText: match })
  await row.waitFor()
  await at(finish)
  assert.equal(await L('[cmdk-item]').count(), 1)
  assert(await row.isVisible())
  await rec.key('Enter')
  await input.waitFor({ state: 'hidden' })
}

async function file({ L }, id) {
  await L(`img[alt="${id}"]:visible`).waitFor()
}

async function sidebar({ rec, L, sleep }, title) {
  await rec.click(L('[data-tree-node-id]').filter({ hasText: title }).first())
  await sleep(260)
}

async function framePhoto({ L, sleep, zoom }) {
  const image = L(photo).first()
  await image.waitFor()
  await image.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'smooth' }))
  await sleep(700)
  const b = await image.boundingBox()
  assert(b.width > 500 && b.height > 300)
  zoom(b.x + 300, b.y + 30, 2.3)
}

export const scenes = {
  async find(c) {
    await c.at(0.65)
    await search(c, 'retry later', 'IMG_015', 2.15, 5.35)
    await file(c, 'IMG_015')
    assert(c.rec.now() < 9)
    c.zoom(814, 416, 2.03)
    await c.at(9.5)
    c.zoom(950, 483, 1.35)
  },
  async review(c) {
    const { rec, L, at, unzoom, zoomOn, page } = c
    unzoom()
    await rec.click(L('[aria-label="Home"]').first())
    await at(3.3)
    await rec.click(L('[aria-label="Journal"]').first())
    await rec.glide(1185, 487)
    const reminder = page
      .getByText('Checkout review at 4. Bring the payment screens.', { exact: true })
      .last()
    await reminder.waitFor()
    await zoomOn(reminder, 3.55, { dx: -128, dy: -18 })
    await at(11.5)
    c.zoom(961, 496, 2.35)
    await at(14.4)
    unzoom()
  },
  async screens(c) {
    await sidebar(c, 'IMG_015')
    await file(c, 'IMG_015')
    c.zoom(944, 620, 1.61)
    await c.at(5.1)
    c.zoom(827, 425, 2.12)
    await c.at(9.5)
    c.unzoom()
    await c.at(10.3)
    await sidebar(c, 'IMG_016')
    await file(c, 'IMG_016')
    c.zoom(945, 423, 1.55)
    await c.at(13.35)
    c.zoom(1236, 586, 2.8)
    await c.at(15.7)
    c.zoom(1260, 395, 2.55)
    await c.at(18.4)
    c.unzoom()
  },
  async where(c) {
    const { at, zoom, rec, L } = c
    zoom(180, 392, 4.35)
    await rec.glide(225, 396)
    await at(2.5)
    await rec.glide(231, 426)
    await at(4.5)
    zoom(181, 295, 2.55)
    await at(8.1)
    await sidebar(c, 'Checkout review')
    await L(photo).first().waitFor()
    await rec.glide(1185, 355)
    zoom(833, 198, 2.95)
    await at(13.4)
    await framePhoto(c)
    await at(16.2)
    zoom(817, 423, 3.13)
  },
  async words(c) {
    await c.at(1.3)
    c.unzoom()
    await c.at(2.45)
    await sidebar(c, 'IMG_015')
    await file(c, 'IMG_015')
    c.zoom(733, 435, 2.85)
    await c.at(6.87)
    c.zoom(456, 110, 3.6)
    await c.at(9.18)
    c.zoom(943, 427, 1.48)
    await c.at(12.2)
    c.zoom(808, 422, 2.2)
  },
  async ocr(c) {
    const { page, rec, at, zoom, unzoom } = c
    await at(2.7)
    unzoom()
    await at(3.42)
    await rec.key('Meta+,')
    const general = page.getByText('General', { exact: true }).first()
    await general.waitFor()
    await rec.click(general)
    await rec.glide(844, 352)
    const row = page.getByText('Text recognition', { exact: true }).first()
    await row.waitFor()
    await c.zoomOn(row, 3.46, { dx: -95, dy: 17 })
    await at(10.65)
    const english = page.getByText('English', { exact: true }).last()
    await c.zoomOn(english, 3.4, { dx: -131, dy: -6 })
    await at(14.38)
    zoom(923, 264, 2.13)
    await at(18.8)
    unzoom()
    await at(19.45)
    await rec.key('Escape')
    await file(c, 'IMG_015')
    await rec.click(c.L('[aria-label="Home"]').first())
    await rec.glide(1113, 262)
  },
  async file(c) {
    await c.at(2.85)
    await search(c, 'retry later', 'IMG_015', 5.6, 10.58)
    await file(c, 'IMG_015')
    c.zoom(953, 464, 1.41)
    await c.at(13.3)
    c.zoom(812, 422, 2.04)
    await c.at(16.62)
    c.zoom(704, 445, 3.16)
  },
  async note(c) {
    await c.at(1)
    c.unzoom()
    await c.at(3.7)
    await search(c, 'balance pending', 'Checkout review', 5.12, 14.5)
    await c.L(photo).first().waitFor()
    c.zoom(922, 292, 2.16)
    await c.at(15.65)
    await framePhoto(c)
  },
  async question(c) {
    const { at, zoom, unzoom, rec, L, page, sleep } = c
    await at(2.3)
    zoom(868, 411, 2.92)
    await at(5.6)
    unzoom()
    await at(6.3)
    await rec.click(L('[data-sidebar="trigger"]'))
    await sleep(420)
    const last = L('.bn-editor p').filter({ hasText: 'the two-pass order before sign-off' }).last()
    await last.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'smooth' }))
    await sleep(640)
    const b = await last.boundingBox()
    zoom(b.x + 297, b.y + 25, 2.44)
    await rec.click(last, { dx: 158, pause: 80 })
    await rec.key('Meta+ArrowRight')
    await rec.key('Enter')
    await at(10.4)
    await rec.type(followUp, { cps: 14 })
    const line = page.getByText(followUp, { exact: true }).last()
    await line.waitFor()
    await rec.glide(b.x + 549, b.y + 90)
    const rect = await line.boundingBox()
    zoom(rect.x + 275, rect.y + 10, 2.68)
    await at(19.1)
    zoom(rect.x + 320, rect.y - 115, 1.83)
  },
  async try(c) {
    const text = await c.L('.bn-editor').innerText()
    assert.equal(text.split(followUp).length, 2)
    assert(!/retry later|balance pending/i.test(text))
    c.unzoom()
  }
}
