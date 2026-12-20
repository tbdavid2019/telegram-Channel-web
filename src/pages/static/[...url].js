const targetWhitelist = [
  't.me',
  'telegram.org',
  'telegram.me',
  'telegram.dog',
  'cdn-telegram.org',
  'telesco.pe',
  'yandex.ru',
]

const MAX_REDIRECTS = 3

function isDisallowedHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
    /^::ffff:/.test(host) ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    /^fe80:/.test(host) ||
    host === '::1' ||
    host === '0.0.0.0'
  )
}

function validateTargetUrl(rawUrl) {
  const target = new URL(rawUrl)
  if (!['http:', 'https:'].includes(target.protocol)) {
    return { ok: false, status: 400, message: 'Invalid protocol' }
  }
  const hostname = target.hostname.toLowerCase()
  if (isDisallowedHost(hostname)) {
    return { ok: false, status: 403, message: 'Forbidden' }
  }
  const isWhitelisted = targetWhitelist.some(
    domain => hostname === domain || hostname.endsWith('.' + domain)
  )
  if (!isWhitelisted) {
    return { ok: false, status: 403, message: 'Forbidden: domain not permitted' }
  }
  return { ok: true, target }
}

export async function GET({ params, url }) {
  try {
    const rawTarget = params.url.includes('?') ? params.url : params.url + url.search
    let check = validateTargetUrl(rawTarget)
    if (!check.ok) {
      return new Response(check.message, { status: check.status })
    }

    let currentUrl = check.target.toString()
    let response

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; TelegramChannelWebProxy/1.0)',
          'Accept': '*/*',
        },
      })

      const location = response.headers.get('location')
      if (response.status >= 300 && response.status < 400 && location) {
        if (hop === MAX_REDIRECTS) {
          return new Response('Too many redirects', { status: 502 })
        }
        const nextUrl = new URL(location, currentUrl).toString()
        check = validateTargetUrl(nextUrl)
        if (!check.ok) {
          return new Response('Forbidden redirect target', { status: 403 })
        }
        currentUrl = check.target.toString()
        continue
      }
      break
    }

    return new Response(response.body, {
      status: response.status,
      headers: {
        'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream',
        'Cache-Control': response.headers.get('Cache-Control') || 'public, max-age=86400',
      },
    })
  }
  catch {
    return new Response('Upstream proxy error', { status: 502 })
  }
}

