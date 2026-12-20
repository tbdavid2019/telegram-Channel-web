import { getEnv, ASSET_VERSION } from './lib/env.js'
import {
  getClientIp,
  isBotUserAgent,
  isDeepCrawlerPath,
  isPaginationOrCalendarRequest,
  isStaticOrSystemPath,
  createRateLimiter,
} from './lib/request-guard.js'
import {
  getTurnstileConfig,
  shouldBypassTurnstile,
  validateClearanceCookie,
  renderChallengePage,
  TURNSTILE_COOKIE_NAME,
} from './lib/turnstile.js'

const checkRateLimit = createRateLimiter({ maxEntries: 10000 })

function parseLimitInt(raw, fallback) {
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export async function onRequest(context, next) {
  const pathname = context.url.pathname
  const userAgent = context.request.headers.get('user-agent') || ''
  const clientIp = getClientIp(context.request, context)
  const isBot = isBotUserAgent(userAgent)

  context.locals.clientIp = clientIp
  context.locals.isBot = isBot

  const rateLimitEnabled =
    getEnv(import.meta.env, context, 'RATE_LIMIT_ENABLED') !== 'false' &&
    process.env.NODE_ENV !== 'test'

  if (rateLimitEnabled && !isStaticOrSystemPath(pathname)) {
    const windowMs = parseLimitInt(getEnv(import.meta.env, context, 'RATE_LIMIT_WINDOW_MS'), 60000)
    const isDeep = isDeepCrawlerPath(pathname)
    const maxRequests = isDeep
      ? parseLimitInt(
          getEnv(import.meta.env, context, isBot ? 'RATE_LIMIT_BOT_DEEP_MAX' : 'RATE_LIMIT_DEEP_MAX'),
          isBot ? 15 : 40,
        )
      : parseLimitInt(getEnv(import.meta.env, context, 'RATE_LIMIT_MAX'), 120)

    const bucketKey = `${isDeep ? 'deep' : 'std'}:${clientIp}`
    const limitResult = checkRateLimit(bucketKey, { maxRequests, windowMs })

    if (!limitResult.allowed) {
      return new Response('Too Many Requests', {
        status: 429,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Retry-After': String(limitResult.retryAfterSec),
          'Cache-Control': 'no-store',
        },
      })
    }
  }

  const turnstileConfig = getTurnstileConfig(import.meta.env, context)
  context.locals.TURNSTILE_SITE_KEY = turnstileConfig.siteKey
  context.locals.TURNSTILE_ENABLED = turnstileConfig.enabled

  const anyChannel = getEnv(import.meta.env, context, 'ANYCHANNEL') === 'true'
  const turnstileDeepGuard = getEnv(import.meta.env, context, 'TURNSTILE_DEEP_GUARD') !== 'false'
  const routePath = pathname.replace(/\/+$/, '') || '/'
  const isChannelSubmission = routePath === '/' && context.url.searchParams.has('channel')
  const isSearchSubmission = routePath === '/search/input' && Boolean(context.url.searchParams.get('q')?.trim())
  const isDeepPagination = anyChannel && turnstileDeepGuard && isPaginationOrCalendarRequest(pathname, context.url.searchParams)
  const requiresTurnstile = context.request.method === 'GET' && (isChannelSubmission || isSearchSubmission || isDeepPagination)

  if (turnstileConfig.enabled && requiresTurnstile && !shouldBypassTurnstile(pathname)) {
    const cookieHeader = context.request.headers.get('cookie') || ''
    const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${TURNSTILE_COOKIE_NAME}=([^;]+)`))
    const cookieValue = match ? decodeURIComponent(match[1]) : null

    const isCleared = cookieValue
      ? await validateClearanceCookie(cookieValue, turnstileConfig.secretKey, userAgent)
      : false

    if (!isCleared) {
      const challengeHtml = renderChallengePage({
        siteKey: turnstileConfig.siteKey,
        brand: '888 Telegram 頻道瀏覽器',
      })
      return new Response(challengeHtml, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
        },
      })
    }
  }

  const defaultChannel = getEnv(import.meta.env, context, 'CHANNEL')
  const channelParam = context.params?.channel

  if (!anyChannel && channelParam && channelParam.toLowerCase() !== defaultChannel?.toLowerCase()) {
    return context.redirect('/', 302)
  }

  context.locals.SITE_URL = `${import.meta.env.SITE ?? ''}${import.meta.env.BASE_URL}`
  context.locals.RSS_URL = `${context.locals.SITE_URL}rss.xml`
  context.locals.RSS_PREFIX = ''

  if (context.url.pathname.startsWith('/search') && context.params.q?.startsWith('#')) {
    const tag = context.params.q.replace('#', '')
    context.locals.RSS_URL = `${context.locals.SITE_URL}rss.xml?tag=${encodeURIComponent(tag)}`
    context.locals.RSS_PREFIX = `${tag} | `
  }

  const response = await next()
  const agentDiscoveryLinks = [
    '</llms.txt>; rel="describedby"; type="text/plain"',
    '</docs/agent-guide.md>; rel="describedby"; type="text/markdown"',
    '</.well-known/agent-skills/index.json>; rel="describedby"; type="application/json"',
    '</rss.xml>; rel="alternate"; type="application/rss+xml"',
    '</rss.json>; rel="alternate"; type="application/feed+json"',
  ]

  const faviconLinks = [
    `</favicon.svg?v=${ASSET_VERSION}>; rel="icon"; type="image/svg+xml"`,
    `</favicon-32x32.png?v=${ASSET_VERSION}>; rel="icon"; type="image/png"`,
    `</favicon.ico?v=${ASSET_VERSION}>; rel="shortcut icon"`,
  ]

  if (!response.bodyUsed) {
    response.headers.set('X-Content-Type-Options', 'nosniff')
    response.headers.set('X-Frame-Options', 'SAMEORIGIN')
    response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')

    if (response.headers.get('Content-type')?.includes('text/html')) {
      response.headers.set('Speculation-Rules', '"/rules/prefetch.json"')
      response.headers.set('Link', [...agentDiscoveryLinks, ...faviconLinks].join(', '))
    } else if (context.url.pathname === '/llms.txt') {
      response.headers.set('Link', faviconLinks.join(', '))
    }

    if (/^\/(?:favicon(?:-32x32)?|apple-touch-icon|icon-(?:192|512)|og-image)\.(?:svg|png|ico)$/.test(context.url.pathname)) {
      if (context.url.searchParams.has('v')) {
        response.headers.set('Cache-Control', 'public, max-age=31536000, immutable')
      } else {
        response.headers.set('Cache-Control', 'public, max-age=0, must-revalidate')
      }
    } else if (
      !response.headers.has('Cache-Control') &&
      (context.request.method === 'GET' || context.request.method === 'HEAD') &&
      response.status >= 200 &&
      response.status < 400
    ) {
      response.headers.set('Cache-Control', 'public, max-age=300, s-maxage=300')
    }
  }
  return response
}
