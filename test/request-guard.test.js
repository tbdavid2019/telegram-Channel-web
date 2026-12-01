import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getClientIp,
  isBotUserAgent,
  isDeepCrawlerPath,
  isPaginationOrCalendarRequest,
  isStaticOrSystemPath,
  isValidNumericId,
  isValidDateParam,
  createRateLimiter,
} from '../src/lib/request-guard.js'

test('getClientIp prioritizes CF-Connecting-IP over X-Forwarded-For and clientAddress', () => {
  const req1 = new Request('https://telegram.david888.com/', {
    headers: {
      'cf-connecting-ip': '203.0.113.10',
      'x-forwarded-for': '198.51.100.2, 10.0.0.1',
    },
  })
  assert.equal(getClientIp(req1, { clientAddress: '127.0.0.1' }), '203.0.113.10')

  const req2 = new Request('https://telegram.david888.com/', {
    headers: {
      'x-forwarded-for': '198.51.100.2, 10.0.0.1',
    },
  })
  assert.equal(getClientIp(req2, { clientAddress: '127.0.0.1' }), '198.51.100.2')

  const req3 = new Request('https://telegram.david888.com/')
  assert.equal(getClientIp(req3, { clientAddress: '127.0.0.1' }), '127.0.0.1')
})

test('isBotUserAgent identifies crawlers and headless scrapers without flagging normal browsers', () => {
  assert.equal(isBotUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'), true)
  assert.equal(isBotUserAgent('Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)'), true)
  assert.equal(isBotUserAgent('python-requests/2.31.0'), true)
  assert.equal(isBotUserAgent('curl/8.4.0'), true)

  assert.equal(isBotUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'), false)
  assert.equal(isBotUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'), false)
})

test('route classification and parameter validators reject junk probes', () => {
  assert.equal(isDeepCrawlerPath('/oliservice/before/1234'), true)
  assert.equal(isDeepCrawlerPath('/oliservice/after/500'), true)
  assert.equal(isDeepCrawlerPath('/oliservice/posts/99'), true)
  assert.equal(isDeepCrawlerPath('/oliservice/date/2026-10-01'), true)
  assert.equal(isDeepCrawlerPath('/oliservice/'), false)

  assert.equal(isPaginationOrCalendarRequest('/oliservice/before/1234', new URLSearchParams()), true)
  assert.equal(isPaginationOrCalendarRequest('/oliservice/after/500', new URLSearchParams()), true)
  assert.equal(isPaginationOrCalendarRequest('/oliservice/date/2026-10-01', new URLSearchParams()), true)
  assert.equal(isPaginationOrCalendarRequest('/oliservice/posts/99', new URLSearchParams('month=2027-04')), true)
  assert.equal(isPaginationOrCalendarRequest('/oliservice/posts/99', new URLSearchParams()), false)
  assert.equal(isPaginationOrCalendarRequest('/oliservice/', new URLSearchParams()), false)

  assert.equal(isStaticOrSystemPath('/_astro/app.js'), true)
  assert.equal(isStaticOrSystemPath('/favicon.ico'), true)
  assert.equal(isStaticOrSystemPath('/oliservice/'), false)

  assert.equal(isValidNumericId('12345'), true)
  assert.equal(isValidNumericId('0'), false)
  assert.equal(isValidNumericId('-5'), false)
  assert.equal(isValidNumericId('abc'), false)
  assert.equal(isValidNumericId('../../etc/passwd'), false)

  assert.equal(isValidDateParam('2026-12-01'), true)
  assert.equal(isValidDateParam('2026-02-30'), false)
  assert.equal(isValidDateParam('invalid-date'), false)
})

test('createRateLimiter enforces sliding window limits and caps memory entries', () => {
  const check = createRateLimiter({ maxEntries: 3 })
  let now = 1000

  assert.equal(check('ip1', { maxRequests: 2, windowMs: 10000, now }).allowed, true)
  assert.equal(check('ip1', { maxRequests: 2, windowMs: 10000, now }).allowed, true)
  const blocked = check('ip1', { maxRequests: 2, windowMs: 10000, now })
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.retryAfterSec, 10)

  // Window reset restores allowance
  now += 10000
  assert.equal(check('ip1', { maxRequests: 2, windowMs: 10000, now }).allowed, true)

  // Bounded map eviction does not throw when unique keys exceed maxEntries
  for (let i = 0; i < 10; i += 1) {
    assert.equal(check(`flood_${i}`, { maxRequests: 5, windowMs: 10000, now }).allowed, true)
  }
})
