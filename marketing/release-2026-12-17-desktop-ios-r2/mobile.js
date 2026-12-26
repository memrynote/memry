// Portrait recordings use real pixels throughout. Camera poses are [film time, [x, y, width]].
const MOBILE = []
const mobileFrames = new Map()

window.buildMobile = function () {
  const root = $('mobile')
  root.style.clipPath = 'inset(146px 0 0)'
  const status = el('div', '', $('type'), `<b>iOS · ${T.iosStatus}</b>`)
  status.style.cssText =
    'position:absolute;left:112px;top:70px;font-size:54px;line-height:1.15;letter-spacing:-.025em;color:#ff8c50;white-space:nowrap'
  MOBILE.status = status
  for (const clip of T.ios.clips) {
    const card = el('div', '', root)
    card.style.cssText =
      'position:absolute;overflow:hidden;border-radius:42px 42px 0 0;transform-origin:0 0;box-shadow:0 0 0 2px #f3efe830,0 36px 100px #0008'
    const cv = el('canvas', '', card)
    cv.style.cssText = 'display:block;width:100%;height:auto'
    cv.width = clip.source.width
    cv.height = clip.source.height
    card.style.width = `${clip.source.width}px`
    const head = makeHead({
      x: 112,
      y: 294,
      label: clip.label,
      lines: clip.lines,
      size: clip.headingSize ?? 112,
      sub: clip.sub
    })
    head.label.style.fontSize = '46px'
    head.label.style.letterSpacing = '.055em'
    head.label.style.marginBottom = '24px'
    MOBILE.push({
      clip,
      card,
      head,
      clock: mobileClock(clip.map),
      context: cv.getContext('2d', { alpha: false }),
      frame: -1
    })
  }
}

function mobileClock(points) {
  const widths = points.slice(1).map(([t], i) => t - points[i][0])
  const rates = points.slice(1).map(([, time], i) => (time - points[i][1]) / widths[i])
  const slopes = [rates[0]]
  for (let i = 1; i < rates.length; i++) {
    const [a, b] = [widths[i - 1], widths[i]]
    const [left, right] = [rates[i - 1], rates[i]]
    slopes.push(left * right <= 0 ? 0 : (3 * (a + b)) / ((2 * b + a) / left + (b + 2 * a) / right))
  }
  slopes.push(rates.at(-1))
  return (t) => {
    const end = points.findIndex(([time]) => time > t)
    if (end === 0) return points[0][1]
    if (end < 0) return points.at(-1)[1]
    const i = end - 1
    const p = inv(t, points[i][0], points[end][0])
    const p2 = p * p
    const p3 = p2 * p
    return (
      (2 * p3 - 3 * p2 + 1) * points[i][1] +
      (p3 - 2 * p2 + p) * widths[i] * slopes[i] +
      (-2 * p3 + 3 * p2) * points[end][1] +
      (p3 - p2) * widths[i] * slopes[end]
    )
  }
}

function mobilePose(clip, t) {
  const keys = clip.camera
  if (t < keys[0][0]) return clip.establish
  const nextCut = keys.findIndex(([at]) => at > t && clip.cuts?.includes(at))
  const end = nextCut < 0 ? keys.length : nextCut
  const first = keys.findLastIndex(([at], i) => i < end && (i === 0 || clip.cuts?.includes(at)))
  return trackR(keys.slice(first, end), t)
}

function mobileFrame(source, f) {
  const key = `${source.id}/${String(f).padStart(5, '0')}.jpg`
  if (mobileFrames.has(key)) return mobileFrames.get(key)
  const img = new Image()
  img.src = `frames/${key}`
  const ready = img.decode().then(() => img)
  mobileFrames.set(key, ready)
  if (mobileFrames.size > 24) mobileFrames.delete(mobileFrames.keys().next().value)
  return ready
}

window.renderMobile = function (t) {
  const { start, out, clips } = T.ios
  const statusIn = oQuint(inv(t, start, start + 0.5))
  const statusOut = 1 - ioCub(inv(t, out[0] - 0.2, out[1] - 0.5))
  const statusAlpha = clips.length ? statusIn * statusOut : 0
  show(MOBILE.status, statusAlpha > 0.001)
  css(MOBILE.status, 'opacity', statusAlpha.toFixed(3))
  css(MOBILE.status, 'transform', `translateY(${(1 - statusIn) * 22}px)`)
  const paint = []
  for (const scene of MOBILE) {
    const { clip, card, head, clock, context } = scene
    const on = t >= clip.in[0] && t < clip.out[1]
    show(card, on)
    renderHead(head, t, clip.head, clip.headOut, { sub: clip.subAt })
    if (!on) continue
    // Editorial reframes leave the live capture clock continuous.
    const [x, y, width] = mobilePose(clip, t)
    const enter = oQuint(inv(t, ...clip.in))
    const exit = iCub(inv(t, ...clip.out))
    const scale = width / clip.source.width
    const dx = (1 - enter) * (W - x + 40)
    css(
      card,
      'transform',
      `translate(${x + dx - (x + width + 80) * exit}px,${y}px) scale(${scale})`
    )
    const time = clock(t)
    const f = Math.min(clip.source.frames - 1, Math.max(0, Math.round(time * clip.source.fps)))
    if (scene.frame === f) continue
    paint.push(
      mobileFrame(clip.source, f).then((img) => {
        context.drawImage(img, 0, 0, clip.source.width, clip.source.height)
        scene.frame = f
        return f
      })
    )
  }
  return paint.length ? Promise.all(paint) : undefined
}
