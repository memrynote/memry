const fs = require('node:fs')
const path = require('node:path')
const { createCanvas, loadImage } = require('@napi-rs/canvas')

const ROOT = '/Users/h4yfans/workspace/personal/memry'
const CAP = path.join(ROOT, 'marketing/tutorials/yt-002/out/captures')
const SKY = path.join(ROOT, '.social/youtube/YT-001/hf-preview-01/assets/sky.jpg')
const PREVIEW_DIR = path.join(ROOT, 'marketing/tutorials/yt-002/out/preview_frames')

const W = 2560,
  H = 1440
// Total: 13128 frames (218.800s @ 60fps)
// Segments rendered by this script (HyperFrames ticket covers [648,1056), closing covers [12660,13128)):
// seg 0: [0, 648)       -> 0.00s .. 10.80s (Cold open: MemryNote -> Cmd+Q -> TextEdit)
// seg 1: [1056, 12660)  -> 17.60s .. 211.00s (Main walkthrough: MemryNote -> Finder -> TextEdit -> Reopened MemryNote)
const RANGES = [
  [0, 648],
  [1056, 2990],
  [2990, 4924],
  [4924, 6858],
  [6858, 8792],
  [8792, 10726],
  [10726, 12660]
]

const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x))
const ease = (x) => x * x * x * (10 + x * (-15 + x * 6))
const lerp = (a, b, u) => a + (b - a) * u

// Source metadata: logical dimensions (lw, lh) and floating window rect (rx, ry, rw, rh) at 2560x1440
const SOURCES = {
  mem_open: {
    file: '05_sidebar_restored.png',
    lw: 1550,
    lh: 900,
    rx: 92,
    ry: 30,
    rw: 2376,
    rh: 1380,
    dark: false
  },
  mem_hidden: {
    file: '02_note_sidebar_hidden.png',
    lw: 1550,
    lh: 900,
    rx: 92,
    ry: 30,
    rw: 2376,
    rh: 1380,
    dark: false
  },
  mem_prio: {
    file: '03_priority_popover.png',
    lw: 1550,
    lh: 900,
    rx: 92,
    ry: 30,
    rw: 2376,
    rh: 1380,
    dark: false
  },
  mem_date: {
    file: '04_date_popover.png',
    lw: 1550,
    lh: 900,
    rx: 92,
    ry: 30,
    rw: 2376,
    rh: 1380,
    dark: false
  },
  mem_menu: {
    file: '06_more_menu_reveal_hover.png',
    lw: 1550,
    lh: 900,
    rx: 92,
    ry: 30,
    rw: 2376,
    rh: 1380,
    dark: false
  },
  finder: {
    file: '07_finder_harbor.png',
    lw: 1248,
    lh: 702,
    rx: 53,
    ry: 30,
    rw: 2454,
    rh: 1380,
    dark: true
  },
  te_open: {
    file: '08_textedit_unchecked.png',
    lw: 1248,
    lh: 702,
    rx: 53,
    ry: 30,
    rw: 2454,
    rh: 1380,
    dark: true
  },
  te_unsaved: {
    file: '09_textedit_checked_unsaved.png',
    lw: 1248,
    lh: 702,
    rx: 53,
    ry: 30,
    rw: 2454,
    rh: 1380,
    dark: true
  },
  te_saved: {
    file: '10_textedit_checked_saved.png',
    lw: 1248,
    lh: 702,
    rx: 53,
    ry: 30,
    rw: 2454,
    rh: 1380,
    dark: true
  },
  mem_checked: {
    file: '11_reopened_checked.png',
    lw: 1550,
    lh: 900,
    rx: 92,
    ry: 30,
    rw: 2376,
    rh: 1380,
    dark: false
  }
}

// Shot timeline [startTimeSec, sourceKey] — synced to Whisper word timestamps!
const shots = [
  [0.0, 'mem_open'], // 0:00 "If I quit the app right now, can I still read this release note? I'll press Command Q..."
  [5.65, 'te_open'], // 0:05.65 "...open the Markdown file in TextEdit, and here it is—every line still readable."
  [10.8, 'mem_open'], // (10.80..17.60 replaced by HyperFrames ticket; returns to mem_open at 17.60!)
  [42.15, 'mem_hidden'], // 0:42.15 "Let me hide the sidebar so we can see the full task row clearly."
  [50.65, 'mem_prio'], // 0:50.65 "If I click the priority icon on the left, you can see it's set to High."
  [54.45, 'mem_hidden'], // 0:54.45 "I'll close that, and on the right, next to the Harbor Beta project badge..."
  [59.05, 'mem_date'], // 0:59.05 "...if I click the date chip, the calendar opens to Friday, December 25th."
  [69.85, 'mem_hidden'], // 1:09.85 close popover cleanly
  [72.9, 'mem_open'], // 1:12.90 "I'll restore the sidebar..."
  [75.1, 'mem_menu'], // 1:15.10 "...click the note menu in the top right, and choose Reveal in Finder."
  [77.95, 'finder'], // 1:17.95 "That opens the Harbor folder with Harbor Beta Notes already highlighted..."
  [86.1, 'mem_open'], // 1:26.10 "Next, I'll switch back to MemryNote and press Command Q to quit the app completely."
  [89.4, 'finder'], // 1:29.40 MemryNote quits -> back on Finder with Harbor Beta Notes.md selected!
  [91.85, 'te_open'], // 1:31.85 "Now I'll open that file in TextEdit." (stays in TextEdit through Scene 6, 7, 8, start of 9!)
  [187.35, 'te_unsaved'], // 3:07.35 "I'll type an X inside the brackets in TextEdit..." (title shows — Edited, [x] appears!)
  [190.75, 'te_saved'], // 3:10.75 "...and press Command S to save." (— Edited clears!)
  [192.4, 'mem_checked'] // 3:12.40 "Now I'll reopen MemryNote and open Harbor Beta Notes. Look at the task row..."
]

// Camera keyframes [startSec, durationSec, zoom, cx, cy] in current shot's logical coordinates!
// Note: whenever the shot switches between MemryNote (1550x900) and Finder/TextEdit (1248x702),
// we snap camera cleanly at that cut (duration=0.001) so there's zero cross-coordinate drift!
const camera = [
  [-1, 0.001, 1.0, 775, 450],
  // Scene 1: Cold open (0.00..10.80)
  [0.0, 0.001, 1.0, 775, 450],
  [1.4, 2.4, 1.1, 820, 480], // subtle push on Harbor Beta Notes
  [5.65, 0.001, 1.0, 624, 351], // cut to TextEdit full window
  [6.1, 2.2, 1.06, 590, 310], // gentle ease keeping title bar + full line unclipped before 0:10!

  // Scene 2 return (17.60..22.10) & Scene 3 (22.10..41.30): MemryNote wide -> body
  [17.6, 0.001, 1.0, 775, 450],
  [26.2, 1.4, 1.12, 740, 470], // slight focus showing Harbor sidebar + note body
  [31.0, 1.3, 1.18, 860, 520], // frame Offline drafts, wiki links, Review export copy

  // Scene 4 (41.30..69.90): Hide sidebar -> Priority High -> Date Dec 25 -> Summary
  [41.3, 0.8, 1.0, 775, 450], // pull out cleanly for sidebar toggle
  [42.15, 0.001, 1.0, 775, 450], // sidebar hidden, layout settled
  [45.5, 1.3, 1.24, 730, 590], // ease in on task row with paragraph visible above
  [50.2, 0.9, 1.3, 640, 665], // focus left side + High priority popover
  [55.3, 1.1, 1.28, 895, 560], // glide smoothly right onto Dec 25 + Harbor Beta + December 2026 calendar!
  [63.5, 1.2, 1.2, 765, 565], // hold full row + calendar in view for summary

  // Scene 5 (69.90..91.20): Restore sidebar -> More menu -> Reveal in Finder -> Quit
  [69.85, 0.9, 1.0, 775, 450], // pull back to full window
  [73.9, 0.9, 1.22, 1260, 310], // zoom gently toward top-right note menu & Reveal in Finder
  [77.95, 0.001, 1.0, 624, 351], // cut to isolated Finder Harbor folder
  [78.5, 1.3, 1.0, 624, 351], // full Finder window keeping Name, Size, and Kind: Markdown 100% visible!
  [86.1, 0.001, 1.0, 775, 450], // back to MemryNote for Cmd+Q
  [89.4, 0.001, 1.0, 624, 351], // MemryNote quit -> clean Finder window

  // Scene 6 (91.20..140.50): Open in TextEdit -> walk frontmatter -> body -> task line
  [91.85, 0.001, 1.0, 624, 351], // cut to TextEdit (unchecked)
  [93.6, 1.4, 1.08, 575, 290], // top YAML frontmatter (title bar + all lines unclipped)
  [105.5, 1.4, 1.05, 595, 325], // heading, Offline drafts paragraph, wiki links (full line unclipped!)
  [116.8, 1.4, 1.1, 560, 355], // bottom task line `- [ ] Review export copy {task:...}` with full context

  // Scene 7 (140.50..154.20): Facecam Beat 2 — calm steady hold on TextEdit (keep bottom-right clear!)
  [140.6, 1.2, 1.06, 585, 325], // clean framing leaving bottom-right 384px circle completely clear

  // Scene 8 (154.20..180.80): Caveat on {task:...} ID
  [156.5, 1.3, 1.14, 540, 365], // crisp focus on `{task:8kNMqkJ5_zEycXXmw8pjC}` with title/prose readable

  // Scene 9 (180.80..205.50): Edit [ ] -> [x] in TextEdit -> Save -> Reopen MemryNote
  [184.5, 1.2, 1.12, 545, 355], // frame `- [ ] Review export copy` + top title bar for `— Edited` -> saved
  [189.2, 1.1, 1.04, 600, 320], // show top title bar clearing `— Edited` on Cmd+S along with `[x]` line!
  [192.4, 0.001, 1.0, 775, 450], // cut to reopened MemryNote on Harbor Beta Notes (checked off!)
  [195.2, 1.2, 1.26, 875, 595], // zoom cleanly onto checked-off task row, High priority, Dec 25, Harbor Beta

  // Scene 10 (205.50..211.00): Pull back smoothly to full MemryNote before HyperFrames closing card at 211.00
  [205.6, 1.5, 1.0, 775, 450]
]

// Pointer keyframes [startSec, durSec, x, y, arcY] in current shot's logical coordinates
// Use durSec=0.001 on shot cuts; hide pointer offscreen (-100,-100) during Facecam Beat 2!
const pointer = [
  [-1, 0.001, 900, 420, 0],
  // Scene 1
  [0.0, 0.001, 880, 480, 0],
  [2.1, 1.3, 730, 505, -18], // hover near release note
  [5.65, 0.001, 500, 320, 0], // TextEdit cold open
  [6.2, 1.4, 310, 300, -14], // glide over Offline drafts
  [8.1, 1.2, 260, 472, 16], // glide down to task checkbox line

  // Scene 2 return & Scene 3
  [17.6, 0.001, 780, 350, 0],
  [22.2, 1.0, 160, 197, -25], // Harbor Beta Notes in sidebar
  [26.5, 1.2, 710, 145, -20], // title Harbor Beta Notes
  [31.5, 1.0, 720, 502, 18], // Offline drafts stay on this device
  [34.8, 0.8, 775, 535, 10], // Harbor Beta link
  [36.0, 0.7, 710, 560, 8], // Receipt copy link
  [38.6, 1.0, 735, 655, 14], // Review export copy task

  // Scene 4: Click sidebar toggle -> Priority -> Close -> Date chip
  [41.3, 0.75, 150, 20, -30], // move to Toggle Sidebar button
  [42.15, 0.001, 150, 20, 0],
  [46.0, 1.3, 620, 655, 25], // move to task row
  [49.7, 0.85, 514, 655, -12], // click Priority icon on left!
  [51.5, 0.8, 565, 716, 10], // rest near High 2 ✓
  [53.95, 0.45, 320, 420, -15], // click away to close priority popover
  [56.0, 1.1, 1016, 655, -18], // point to Harbor Beta project badge
  [58.15, 0.8, 923, 655, -10], // click Dec 25 date chip!
  [60.6, 1.0, 1006, 572, -12], // point cleanly AT Friday Dec 25 without covering digit!
  [69.4, 0.45, 320, 420, -15], // click away to close date popover

  // Scene 5: Restore sidebar -> More menu -> Reveal in Finder -> Finder -> Back to MemryNote
  [71.8, 0.95, 150, 20, -25], // click Toggle Sidebar to restore
  [72.9, 0.001, 150, 20, 0],
  [73.85, 1.1, 1511, 55, -20], // click note More actions (⋮) in top right
  [75.5, 1.1, 1340, 507, 20], // hover/click Reveal in Finder
  [77.95, 0.001, 460, 260, 0], // Finder opens
  [79.2, 1.1, 185, 154, -15], // point to Harbor Beta Notes.md
  [82.8, 1.3, 210, 235, 12], // sweep beside sibling Harbor .md files
  [86.1, 0.001, 775, 450, 0], // back to MemryNote
  [89.4, 0.001, 185, 154, 0], // MemryNote quit -> back on Finder

  // Scene 6: TextEdit walkthrough
  [91.85, 0.001, 320, 220, 0],
  [94.2, 1.2, 180, 120, -15], // YAML frontmatter
  [98.8, 1.2, 210, 215, 10], // project: Harbor Beta
  [106.0, 1.1, 280, 272, 12], // heading
  [108.0, 0.9, 310, 297, 8], // Offline drafts stay on this device
  [111.5, 1.1, 370, 348, 10], // wiki links
  [117.5, 1.2, 220, 470, 16], // task checkbox line
  [123.0, 1.0, 525, 492, -10], // point cleanly below {task:...} without covering text
  [129.0, 1.4, 360, 545, 12], // empty space below showing no due date/priority

  // Scene 7: Facecam Beat 2 (zero clicking — park pointer gently out of the way)
  [140.6, 0.9, -80, -80, 0],

  // Scene 8: Caveat on {task:...}
  [154.5, 0.001, 640, 550, 0],
  [157.4, 1.1, 525, 494, -16], // point right beneath {task:8kNMqkJ5_zEycXXmw8pjC}

  // Scene 9: Type X in TextEdit -> Save -> Reopen MemryNote
  [184.5, 1.1, 55, 488, -15], // move right to [ ] brackets
  [187.35, 0.001, 66, 492, 0], // [x] typed!
  [190.75, 0.001, 66, 492, 0], // Cmd+S saved!
  [192.4, 0.001, 780, 460, 0], // Reopened MemryNote!
  [196.2, 1.1, 618, 672, -18], // point cleanly below green checkmark circle
  [200.0, 0.8, 646, 674, -8], // point cleanly below High priority bars
  [201.4, 0.95, 1050, 674, -14], // point cleanly below Dec 25 date chip
  [205.6, 1.2, 775, 440, -15] // relax to center before closing card
]

// Click ripple timestamps (sec)
const clicks = [
  -10,
  42.1, // Toggle Sidebar (hide)
  50.6, // Priority icon
  54.4, // Close priority popover
  59.0, // Dec 25 date chip
  69.8, // Close date popover
  72.85, // Toggle Sidebar (restore)
  75.05, // Note More actions (⋮)
  77.85, // Reveal in Finder
  91.75, // Open in TextEdit
  187.15 // Click inside [ ] brackets
]

// Brush underlines [startSec, endSec, x1, x2, y, strokeW] in current shot's logical coordinates!
const underlines = [
  // Scene 1: TextEdit cold open
  [6.9, 10.5, 11, 468, 311, 3.4], // Offline drafts stay on this device.
  [8.5, 10.55, 11, 328, 486, 3.4], // - [ ] Review export copy

  // Scene 3: MemryNote overview
  [31.8, 34.6, 604, 842, 511, 3.4], // Offline drafts stay on this device.
  [35.2, 37.2, 728, 818, 542, 3.0], // Harbor Beta link
  [36.15, 37.4, 661, 759, 569, 3.0], // Receipt copy link
  [39.2, 41.2, 664, 790, 665, 3.4], // Review export copy

  // Scene 4: Priority High & Friday Dec 25
  [52.6, 54.35, 522, 618, 725, 3.2], // High 2 ✓ in priority menu
  [56.7, 58.6, 969, 1063, 668, 3.2], // Harbor Beta badge
  [61.0, 64.5, 974, 1008, 571, 3.4], // Friday 25 in December 2026 calendar
  [66.2, 69.5, 505, 525, 667, 3.2], // High priority bars (recap)
  [67.5, 69.5, 889, 957, 668, 3.2], // Dec 25 chip (recap)

  // Scene 5: Reveal in Finder & Finder row
  [76.4, 77.85, 1245, 1405, 521, 3.2], // Reveal in Finder menu item
  [79.6, 83.4, 42, 212, 168, 3.0], // Harbor Beta Notes.md in Finder

  // Scene 6: TextEdit breakdown
  [94.4, 101.2, 11, 212, 232, 3.4], // YAML frontmatter block bottom
  [108.0, 111.4, 11, 468, 311, 3.4], // Offline drafts stay on this device.
  [119.2, 123.0, 11, 328, 486, 3.4], // - [ ] Review export copy
  [123.3, 126.2, 342, 710, 486, 3.4], // {task:8kNMqkJ5_zEycXXmw8pjC}
  [126.0, 128.9, 11, 328, 486, 3.4], // paragraph + checkbox stay readable

  // Scene 8: Caveat — keep {task:...} alone
  [158.0, 164.0, 342, 710, 486, 3.8], // {task:8kNMqkJ5_zEycXXmw8pjC}

  // Scene 9: Edit [x] & Reopened MemryNote proof!
  [187.4, 191.8, 11, 76, 486, 3.8], // - [x] in TextEdit
  [197.0, 204.8, 606, 790, 666, 3.4], // Checked off Review export copy
  [200.2, 204.8, 636, 652, 667, 3.4], // High priority intact
  [201.4, 204.8, 1016, 1084, 668, 3.4] // Dec 25 intact
]

function tween(rows, t) {
  const i = rows.findLastIndex((v) => v[0] <= t)
  const [start, d, ...end] = rows[i]
  if (i === 0 || d <= 0.002) return end
  const prev = rows[i - 1].slice(2)
  const u = ease(clamp((t - start) / d))
  const v = end.map((n, k) => lerp(prev[k], n, u))
  if (rows === pointer) v[1] += end[2] * 4 * u * (1 - u)
  return v
}

async function main() {
  const sky = await loadImage(SKY)
  const imgs = {}
  for (const [k, meta] of Object.entries(SOURCES)) {
    imgs[k] = await loadImage(path.join(CAP, meta.file))
  }

  const can = createCanvas(W, H)
  const ctx = can.getContext('2d')
  const mode = process.argv[2]

  if (mode === 'test') {
    fs.mkdirSync(PREVIEW_DIR, { recursive: true })
    const sampleTimes = [
      2.5, 8.8, 28.0, 36.5, 47.0, 52.8, 61.5, 76.8, 80.5, 97.0, 124.5, 146.0, 160.0, 188.0, 191.2,
      200.5
    ]
    for (const t of sampleTimes) {
      renderFrame(ctx, sky, imgs, t)
      const fn = `preview_${String(Math.round(t * 10)).padStart(4, '0')}.jpg`
      fs.writeFileSync(path.join(PREVIEW_DIR, fn), can.toBuffer('image/jpeg', 92))
    }
    console.log('Wrote', sampleTimes.length, 'preview frames to', PREVIEW_DIR)
    return
  }

  const segIdx = Number(mode)
  const [f0, f1] = RANGES[segIdx]
  // Pre-render the static sky backdrop + soft window shadow once per window geometry (15x faster!)
  const bgCache = {}
  for (const key of ['mem', 'ext']) {
    const c = createCanvas(W, H)
    const g = c.getContext('2d')
    g.drawImage(sky, 0, 0, W, H)
    const rx = key === 'mem' ? 92 : 53,
      rw = key === 'mem' ? 2376 : 2454
    g.save()
    g.shadowColor = 'rgba(3, 30, 44, 0.34)'
    g.shadowBlur = 44
    g.shadowOffsetY = 16
    g.fillStyle = key === 'mem' ? '#ffffff' : '#1e1e1e'
    g.beginPath()
    g.roundRect(rx, 30, rw, 1380, 20)
    g.fill()
    g.restore()
    bgCache[key] = c
  }
  let lastBg = ''
  for (let frame = f0; frame < f1; frame++) {
    const t = frame / 60
    const shotKey = shots.findLast((v) => v[0] <= t)[1]
    const bgKey = SOURCES[shotKey].dark ? 'ext' : 'mem'
    if (bgKey !== lastBg) {
      ctx.drawImage(bgCache[bgKey], 0, 0)
      lastBg = bgKey
    }
    renderWindowOnly(ctx, imgs, shotKey, t)
    const pixels = can.data()
    let offset = 0
    while (offset < pixels.length) offset += fs.writeSync(1, pixels, offset, pixels.length - offset)
  }
}

function renderWindowOnly(ctx, imgs, shotKey, t) {
  const src = SOURCES[shotKey]
  const img = imgs[shotKey]
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(src.rx, src.ry, src.rw, src.rh, 20)
  ctx.clip()
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'medium'

  const [z, rawCx, rawCy] = tween(camera, t)
  const cx = clamp(rawCx, src.lw / (2 * z), src.lw - src.lw / (2 * z))
  const cy = clamp(rawCy, src.lh / (2 * z), src.lh - src.lh / (2 * z))
  const s = (src.rh / src.lh) * z
  const x0 = src.rx + src.rw / 2 - cx * s
  const y0 = src.ry + src.rh / 2 - cy * s

  ctx.translate(x0, y0)
  ctx.scale(s, s)
  ctx.drawImage(img, 0, 0, src.lw, src.lh)

  const ulColor = src.dark ? '#25ccb8' : '#119a8a'
  for (const [a, b, x1, x2, y, w] of underlines) {
    if (t < a || t > b) continue
    const r = lerp(x1, x2, 1 - Math.pow(1 - clamp((t - a) / 0.42), 3))
    const l = r - x1
    ctx.save()
    ctx.globalAlpha = clamp((b - t) / 0.25) * 0.92
    ctx.fillStyle = ulColor
    ctx.beginPath()
    ctx.moveTo(x1, y)
    ctx.bezierCurveTo(x1 + l * 0.19, y - w * 0.86, x1 + l * 0.82, y - w * 0.69, r, y - 0.25)
    ctx.bezierCurveTo(x1 + l * 0.86, y + w * 0.14, x1 + l * 0.18, y + w * 0.68, x1, y)
    ctx.fill()
    ctx.restore()
  }

  const [px, py] = tween(pointer, t)
  if (px >= -20 && py >= -20) {
    const dt = t - clicks.findLast((a) => a <= t)
    ctx.translate(px, py)
    ctx.scale(2.15 / s, 2.15 / s)
    if (dt >= 0 && dt < 0.34) {
      ctx.beginPath()
      ctx.arc(0, 0, 8 + (24 * dt) / 0.34, 0, 2 * Math.PI)
      ctx.strokeStyle = `rgba(15, 161, 142, ${(0.72 * (1 - dt / 0.34)).toFixed(3)})`
      ctx.lineWidth = 2.2
      ctx.stroke()
    }
    ctx.save()
    ctx.shadowColor = 'rgba(0,0,0,0.35)'
    ctx.shadowBlur = 5
    ctx.shadowOffsetY = 3
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(0.7, 23)
    ctx.lineTo(6, 17.6)
    ctx.lineTo(10.5, 27)
    ctx.lineTo(15, 25)
    ctx.lineTo(10.3, 15.7)
    ctx.lineTo(18.6, 15.5)
    ctx.closePath()
    ctx.strokeStyle = '#ffffff'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 2.8
    ctx.stroke()
    ctx.shadowColor = 'transparent'
    ctx.fillStyle = '#111215'
    ctx.fill()
    ctx.restore()
  }
  ctx.restore()
}

function renderFrame(ctx, sky, imgs, t) {
  // 1. Ocean sky backdrop
  ctx.drawImage(sky, 0, 0, W, H)

  const shotKey = shots.findLast((v) => v[0] <= t)[1]
  const src = SOURCES[shotKey]
  const img = imgs[shotKey]

  // 2. Subtle drop shadow behind floating window
  ctx.save()
  ctx.shadowColor = 'rgba(3, 30, 44, 0.34)'
  ctx.shadowBlur = 44
  ctx.shadowOffsetY = 16
  ctx.fillStyle = src.dark ? '#1e1e1e' : '#ffffff'
  ctx.beginPath()
  ctx.roundRect(src.rx, src.ry, src.rw, src.rh, 20)
  ctx.fill()
  ctx.restore()

  // 3. Clipped floating window viewport with quintic camera zoom/pan
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(src.rx, src.ry, src.rw, src.rh, 20)
  ctx.clip()
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'

  const [z, rawCx, rawCy] = tween(camera, t)
  const cx = clamp(rawCx, src.lw / (2 * z), src.lw - src.lw / (2 * z))
  const cy = clamp(rawCy, src.lh / (2 * z), src.lh - src.lh / (2 * z))
  const s = (src.rh / src.lh) * z
  const x0 = src.rx + src.rw / 2 - cx * s
  const y0 = src.ry + src.rh / 2 - cy * s

  ctx.translate(x0, y0)
  ctx.scale(s, s)
  ctx.drawImage(img, 0, 0, src.lw, src.lh)

  // 4. Organic brush underlines
  const ulColor = src.dark ? '#25ccb8' : '#119a8a'
  for (const [a, b, x1, x2, y, w] of underlines) {
    if (t < a || t > b) continue
    const r = lerp(x1, x2, 1 - Math.pow(1 - clamp((t - a) / 0.42), 3))
    const l = r - x1
    ctx.save()
    ctx.globalAlpha = clamp((b - t) / 0.25) * 0.92
    ctx.fillStyle = ulColor
    ctx.beginPath()
    ctx.moveTo(x1, y)
    ctx.bezierCurveTo(x1 + l * 0.19, y - w * 0.86, x1 + l * 0.82, y - w * 0.69, r, y - 0.25)
    ctx.bezierCurveTo(x1 + l * 0.86, y + w * 0.14, x1 + l * 0.18, y + w * 0.68, x1, y)
    ctx.fill()
    ctx.restore()
  }

  // 5. Crisp pointer & click ripple
  const [px, py] = tween(pointer, t)
  if (px >= -20 && py >= -20) {
    const dt = t - clicks.findLast((a) => a <= t)
    ctx.translate(px, py)
    ctx.scale(2.15 / s, 2.15 / s)
    if (dt >= 0 && dt < 0.34) {
      ctx.beginPath()
      ctx.arc(0, 0, 8 + (24 * dt) / 0.34, 0, 2 * Math.PI)
      ctx.strokeStyle = `rgba(15, 161, 142, ${(0.72 * (1 - dt / 0.34)).toFixed(3)})`
      ctx.lineWidth = 2.2
      ctx.stroke()
    }
    ctx.save()
    ctx.shadowColor = 'rgba(0,0,0,0.35)'
    ctx.shadowBlur = 5
    ctx.shadowOffsetY = 3
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(0.7, 23)
    ctx.lineTo(6, 17.6)
    ctx.lineTo(10.5, 27)
    ctx.lineTo(15, 25)
    ctx.lineTo(10.3, 15.7)
    ctx.lineTo(18.6, 15.5)
    ctx.closePath()
    ctx.strokeStyle = '#ffffff'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 2.8
    ctx.stroke()
    ctx.shadowColor = 'transparent'
    ctx.fillStyle = '#111215'
    ctx.fill()
    ctx.restore()
  }

  ctx.restore()
}

void (async () => {
  try {
    await main()
  } catch (e) {
    console.error(e)
    process.exit(1)
  }
})()
