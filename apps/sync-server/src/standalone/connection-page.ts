import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { Handler } from 'hono'
import type { AppContext } from '../types'

const copy = {
  en: {
    title: 'Connect to your server',
    open: 'Open in MemryNote',
    scan: 'On another device, scan this code with the camera.',
    confirm: 'Check this address in the app before you connect.',
    signIn:
      'The link and QR code share only the address. Sign in with a one-use code from the server terminal. To unlock existing notes, use a trusted device or your recovery phrase.'
  },
  tr: {
    title: 'Sunucunuza bağlanın',
    open: 'MemryNote’ta aç',
    scan: 'Başka bir cihazda bu kodu kamerayla tarayın.',
    confirm: 'Bağlanmadan önce uygulamada bu adresi kontrol edin.',
    signIn:
      'Bağlantı ve QR kodu yalnızca adresi paylaşır. Sunucu terminalinden aldığınız tek kullanımlık kodla oturum açın. Mevcut notlarınızı açmak için güvenilir bir cihaz veya kurtarma ifadenizi kullanın.'
  },
  ar: {
    title: 'اتصل بخادمك',
    open: 'افتح في MemryNote',
    scan: 'امسح الرمز بكاميرا الجهاز الآخر.',
    confirm: 'تحقق من هذا العنوان في التطبيق قبل الاتصال.',
    signIn:
      'لا يشارك الرابط ورمز الاستجابة السريعة سوى العنوان. سجّل الدخول برمز يُستخدم مرة واحدة من طرفية الخادم. لفتح ملاحظاتك الحالية، استخدم جهازًا موثوقًا أو عبارة الاسترداد.'
  }
}

const style = `
:root { color-scheme: light dark; --paper: #fff; --ink: #37352f; --quiet: #595750; }
@media (prefers-color-scheme: dark) {
  :root { --paper: #121212; --ink: #eee; --quiet: #bcbab6; }
}
body { background: var(--paper); color: var(--ink); font: 1rem/1.5 system-ui, sans-serif; margin: 0; }
main { max-inline-size: 32rem; margin-inline: auto; padding: clamp(2rem, 9vh, 6rem) 1.5rem; overflow-wrap: anywhere; }
h1 { font: 600 2rem/1.2 ui-serif, Georgia, serif; margin-block: .5rem 1.5rem; }
bdi { display: block; font: 1rem/1.5 ui-monospace, monospace; }
p { color: var(--quiet); margin-block: .5rem 1.5rem; }
a { display: inline-block; padding: .75rem 1rem; border-radius: 8px; font-weight: 600; background: var(--ink); color: var(--paper); text-decoration: none; }
a:hover { text-decoration: underline; }
a:focus-visible { outline: 3px solid var(--ink); outline-offset: 4px; }
figure { margin: 2rem 0 1.5rem; }
img { display: block; inline-size: min(100%, 13rem); margin-block-start: .75rem; image-rendering: pixelated; }
`
const hash = createHash('sha256').update(style).digest('base64')
export const pagePolicy = `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; style-src 'sha256-${hash}'; img-src data:`

export function connectionPage(origin: string): Handler<AppContext> {
  const link = 'memry://connect?origin=' + encodeURIComponent(origin)
  let png: string | undefined
  return (c) => {
    png ??= execFileSync('qrencode', ['-o', '-', '-s', '8', '-l', 'M'], {
      input: link,
      timeout: 5000
    }).toString('base64')
    const language = c.req.header('accept-language')?.toLowerCase().split(/[-,;]/, 1)[0]
    const lang = language === 'ar' || language === 'tr' ? language : 'en'
    const t = copy[lang]
    c.header('Content-Language', lang)
    c.header('Vary', 'Accept-Language')
    return c.html(`<!doctype html>
<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t.title} | MemryNote</title>
<style>${style}</style>
</head>
<body>
<main>
<strong>MemryNote</strong>
<h1>${t.title}</h1>
<bdi dir="ltr">${origin}</bdi>
<p>${t.confirm}</p>
<a href="${link}" rel="noreferrer">${t.open}</a>
<figure>
<figcaption>${t.scan}</figcaption>
<img src="data:image/png;base64,${png}" alt="">
</figure>
<p>${t.signIn}</p>
</main>
</body>
</html>`)
  }
}
