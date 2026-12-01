const BOT_UA_PATTERN = /(?:\bbot\b|crawler|spider|slurp|bingpreview|facebookexternalhit|bytespider|claudebot|gptbot|oai-searchbot|ccbot|ahrefs|semrush|mj12bot|dotbot|petalbot|yandex|baiduspider|duckduckbot|applebot|google-extended|amazonbot|python-requests|python-urllib|httpx|aiohttp|scrapy|\bcurl\/|\bwget\/|go-http-client|okhttp|axios\/|node-fetch|headlesschrome|playwright|puppeteer)/i

const DEEP_CRAWLER_PATH_PATTERN = /^\/(?:[a-zA-Z0-9_]+\/)?(?:before|after|posts|date)\/|^\/search\//i

const PAGINATION_PATH_PATTERN = /^\/(?:[a-zA-Z0-9_]+\/)?(?:before|after|date)\//i

const STATIC_OR_SYSTEM_PATH_PATTERN = /^(?:\/_astro\/|\/fonts\/|\/static\/|\/rules\/|\/docs\/|\/\.well-known\/|\/api\/turnstile-verify$)|^\/(?:robots\.txt|site\.webmanifest|llms\.txt|favicon(?:-32x32)?\.(?:svg|png|ico)|apple-touch-icon\.png|icon-(?:192|512)\.png|og-image\.(?:png|svg))$/i

/**
 * Extract the real client IP, prioritizing Cloudflare and reverse-proxy headers.
 */
export function getClientIp(request, context) {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim()
  if (cfIp) return cfIp

  const xff = request.headers.get('x-forwarded-for')
  if (xff) {
    const first = xff.split(',')[0]?.trim()
    if (first) return first
  }

  const realIp = request.headers.get('x-real-ip')?.trim()
  if (realIp) return realIp

  return context?.clientAddress || 'unknown'
}

/**
 * Detect automated crawlers, scrapers, and headless clients from User-Agent.
 */
export function isBotUserAgent(userAgent = '') {
  if (!userAgent || typeof userAgent !== 'string') return false
  return BOT_UA_PATTERN.test(userAgent)
}

/**
 * Identify deep history / search / pagination routes frequently hammered by crawlers.
 */
export function isDeepCrawlerPath(pathname = '') {
  return DEEP_CRAWLER_PATH_PATTERN.test(pathname)
}

/**
 * Identify infinite-pagination / calendar-trap requests (`before`, `after`, `date`, `?month=`).
 */
export function isPaginationOrCalendarRequest(pathname = '', searchParams = null) {
  if (PAGINATION_PATH_PATTERN.test(pathname)) return true
  if (searchParams && searchParams.has('month')) return true
  return false
}

/**
 * Identify static assets and machine-discovery endpoints exempt from rate limiting.
 */
export function isStaticOrSystemPath(pathname = '') {
  return STATIC_OR_SYSTEM_PATH_PATTERN.test(pathname)
}

/**
 * Validate Telegram numeric post/cursor IDs (positive integers only).
 */
export function isValidNumericId(value) {
  if (value === undefined || value === null) return false
  const str = String(value).trim()
  if (!/^\d{1,12}$/.test(str)) return false
  return Number.parseInt(str, 10) > 0
}

/**
 * Validate YYYY-MM-DD calendar date strings.
 */
export function isValidDateParam(value) {
  if (!value || typeof value !== 'string') return false
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

/**
 * Bounded in-memory sliding-window rate limiter to shield upstream Telegram & DB from crawler floods.
 */
export function createRateLimiter({ maxEntries = 10000 } = {}) {
  const buckets = new Map()
  let lastCleanupAt = 0

  function cleanup(now, windowMs) {
    if (now - lastCleanupAt < Math.min(windowMs, 30000) && buckets.size < maxEntries) {
      return
    }
    lastCleanupAt = now
    for (const [key, entry] of buckets) {
      if (now >= entry.resetAt) {
        buckets.delete(key)
      }
    }
    // Evict oldest entries if map still exceeds cap (e.g. distributed spoofed IPs)
    while (buckets.size >= maxEntries) {
      const oldestKey = buckets.keys().next().value
      if (oldestKey === undefined) break
      buckets.delete(oldestKey)
    }
  }

  return function checkLimit(key, { maxRequests = 60, windowMs = 60000, now = Date.now() } = {}) {
    if (maxRequests <= 0 || windowMs <= 0) {
      return { allowed: true, remaining: Infinity, retryAfterSec: 0 }
    }

    cleanup(now, windowMs)

    const existing = buckets.get(key)
    if (!existing || now >= existing.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + windowMs })
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - 1),
        retryAfterSec: Math.ceil(windowMs / 1000),
      }
    }

    existing.count += 1
    // Refresh insertion order for LRU-like eviction
    buckets.delete(key)
    buckets.set(key, existing)

    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000))
    const allowed = existing.count <= maxRequests
    return {
      allowed,
      remaining: Math.max(0, maxRequests - existing.count),
      retryAfterSec,
    }
  }
}
