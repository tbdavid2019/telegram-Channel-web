import {
  getTurnstileConfig,
  verifyTurnstileToken,
  createClearanceCookie,
  validateClearanceCookie,
  TURNSTILE_COOKIE_NAME,
  TURNSTILE_COOKIE_MAX_AGE,
} from '../../lib/turnstile.js'
import { getClientIp } from '../../lib/request-guard.js'

const allowedActions = new Set(['site_access', 'channel_search', 'article_search'])

export async function GET(context) {
  const { request } = context
  const { secretKey, enabled } = getTurnstileConfig(import.meta.env, context)
  if (!enabled || !secretKey) {
    return Response.json(
      { cleared: true, bypassed: true },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const cookieHeader = request.headers.get('cookie') || ''
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${TURNSTILE_COOKIE_NAME}=([^;]+)`))
  const cookieValue = match ? decodeURIComponent(match[1]) : null
  const userAgent = request.headers.get('user-agent') || ''
  const cleared = cookieValue ? await validateClearanceCookie(cookieValue, secretKey, userAgent) : false

  return Response.json(
    { cleared },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

function getRequestHostname(request) {
  const origin = request.headers.get('origin')
  if (origin) {
    try {
      return new URL(origin).hostname.toLowerCase()
    } catch {
      return ''
    }
  }

  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0].trim()
  const host = forwardedHost || request.headers.get('host') || new URL(request.url).hostname
  try {
    return new URL(host.includes('://') ? host : `https://${host}`).hostname.toLowerCase()
  } catch {
    return ''
  }
}

export async function POST(context) {
  const { request } = context
  const { secretKey, enabled } = getTurnstileConfig(import.meta.env, context)

  if (!enabled || !secretKey) {
    return Response.json({ success: true, bypassed: true })
  }

  let body
  try {
    const contentType = request.headers.get('content-type') || ''
    if (contentType.includes('application/json')) {
      body = await request.json()
    } else {
      const formData = await request.formData()
      body = {
        token: formData.get('cf-turnstile-response') || formData.get('token'),
        action: formData.get('action') || undefined,
      }
    }
  } catch {
    return Response.json({ success: false, error: 'invalid-request-body' }, { status: 400 })
  }

  const token = body?.token
  if (!token || typeof token !== 'string') {
    return Response.json({ success: false, error: 'missing-token' }, { status: 400 })
  }
  const action = typeof body?.action === 'string' ? body.action : 'site_access'
  if (!allowedActions.has(action)) {
    return Response.json({ success: false, error: 'invalid-action' }, { status: 400 })
  }

  // Determine client IP using shared request guard helper
  const rawIp = getClientIp(request, context)
  const clientIp = rawIp === 'unknown' ? '' : rawIp

  const userAgent = request.headers.get('user-agent') || ''

  const result = await verifyTurnstileToken({
    secretKey,
    token,
    clientIp,
  })

  if (!result.success) {
    return Response.json(
      { success: false, error: result.error || 'verification-failed', details: result.errorCodes },
      { status: 403 }
    )
  }

  const verifiedAction = result.data?.action
  const verifiedHostname = String(result.data?.hostname || '').toLowerCase()
  const requestHost = getRequestHostname(request)

  // Resilient hostname matching: allow exact match, apex/subdomain match, or local development
  const isTrustedDavidDomain =
    requestHost === 'david888.com' || requestHost.endsWith('.david888.com')
  const hostnameMatches =
    Boolean(verifiedHostname) && (
      verifiedHostname === requestHost ||
      requestHost.endsWith(`.${verifiedHostname}`) ||
      verifiedHostname.endsWith(`.${requestHost}`) ||
      requestHost === 'localhost' ||
      requestHost === '127.0.0.1' ||
      (isTrustedDavidDomain && (verifiedHostname === 'david888.com' || verifiedHostname.endsWith('.david888.com')))
    )

  // Action matching (allow undefined action from certain mobile challenge modes)
  const actionMatches = !verifiedAction || verifiedAction === action

  if (!hostnameMatches || !actionMatches) {
    console.warn(`[Turnstile] Context mismatch: verifiedHost=${verifiedHostname}, requestHost=${requestHost}, verifiedAction=${verifiedAction}, expectedAction=${action}`)
    return Response.json({ success: false, error: 'verification-context-mismatch' }, { status: 403 })
  }

  // Create signed clearance cookie
  const cookieValue = await createClearanceCookie(secretKey, userAgent)
  const isSecure = request.url.startsWith('https:') || request.headers.get('x-forwarded-proto') === 'https'

  const cookieHeader = [
    `${TURNSTILE_COOKIE_NAME}=${cookieValue}`,
    'Path=/',
    `Max-Age=${TURNSTILE_COOKIE_MAX_AGE}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(isSecure ? ['Secure'] : []),
  ].join('; ')

  return Response.json(
    { success: true },
    {
      status: 200,
      headers: {
        'Set-Cookie': cookieHeader,
      },
    }
  )
}
