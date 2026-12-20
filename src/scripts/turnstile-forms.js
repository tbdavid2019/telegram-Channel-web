const protectedFormSelector = 'form[data-turnstile-action]'
const TURNSTILE_COOKIE_NAME = 'tg_turnstile_pass'

let globalWidgetId = null
let globalWidgetAction = null
let pendingResolver = null

let serverClearancePromise = null

function hasLocalClearance() {
  try {
    return sessionStorage.getItem(TURNSTILE_COOKIE_NAME) === '1'
  } catch {
    return false
  }
}

async function hasClearance() {
  if (hasLocalClearance()) return true
  if (!serverClearancePromise) {
    serverClearancePromise = fetch('/api/turnstile-verify', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
      .then(res => (res.ok ? res.json() : { cleared: false }))
      .then((data) => {
        if (data?.cleared) {
          markClearance()
          return true
        }
        return false
      })
      .catch(() => false)
      .finally(() => {
        serverClearancePromise = null
      })
  }
  return serverClearancePromise
}

function markClearance() {
  try {
    sessionStorage.setItem(TURNSTILE_COOKIE_NAME, '1')
  } catch {}
}

function loadTurnstileScript() {
  if (window.turnstile || document.getElementById('cf-turnstile-script')) return
  const script = document.createElement('script')
  script.id = 'cf-turnstile-script'
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
  script.async = true
  script.defer = true
  document.head.append(script)
}

function getGlobalContainer() {
  let container = document.getElementById('cf-turnstile-global')
  if (!container) {
    container = document.createElement('div')
    container.id = 'cf-turnstile-global'
    document.body.append(container)
  }
  container.style.cssText =
    'display:none;position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:99999;max-width:calc(100vw - 32px);padding:8px;background:var(--card-bg, #fff9e8);border:1px solid var(--card-border, #ddc58b);border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,0.18);'
  return container
}

function acquireTurnstileToken(action = 'channel_search') {
  if (hasLocalClearance()) return Promise.resolve('')
  if (pendingResolver) return Promise.resolve('')

  loadTurnstileScript()
  const container = getGlobalContainer()

  return new Promise((resolve) => {
    pendingResolver = resolve

    const checkReady = () => {
      if (!window.turnstile) {
        setTimeout(checkReady, 50)
        return
      }

      // Show container smoothly
      container.style.display = 'block'

      if (globalWidgetId !== null && globalWidgetAction !== action) {
        try {
          window.turnstile.remove(globalWidgetId)
        } catch {}
        globalWidgetId = null
        globalWidgetAction = null
      }

      if (globalWidgetId !== null) {
        try {
          window.turnstile.reset(globalWidgetId)
        } catch {
          globalWidgetId = null
          globalWidgetAction = null
        }
      }

      if (globalWidgetId === null) {
        const siteKey = container.dataset.sitekey || '0x4AAAAAAEvqf7unH6MrhIv2'
        try {
          globalWidgetAction = action
          globalWidgetId = window.turnstile.render(container, {
            sitekey: siteKey,
            action,
            size: 'flexible',
            theme: 'light',
            callback(token) {
              container.style.display = 'none'
              if (pendingResolver) {
                const cb = pendingResolver
                pendingResolver = null
                cb(token)
              }
            },
            'expired-callback'() {
              // Token expired before submission; next submit will re-render/reset.
            },
            'error-callback'() {
              container.style.display = 'none'
              if (pendingResolver) {
                const cb = pendingResolver
                pendingResolver = null
                cb('')
              }
            },
          })
        } catch {
          container.style.display = 'none'
          globalWidgetAction = null
          if (pendingResolver) {
            const cb = pendingResolver
            pendingResolver = null
            cb('')
          }
        }
      }
    }

    checkReady()
  })
}

// Preload Turnstile script quietly in background so it's warm when needed
if (typeof window !== 'undefined') {
  if (!hasLocalClearance()) {
    setTimeout(() => {
      hasClearance().then((cleared) => {
        if (!cleared) loadTurnstileScript()
      })
    }, 1000)
  }
}

// Intercept form submissions
document.addEventListener('submit', async (event) => {
  const form = event.target
  if (!(form instanceof HTMLFormElement) || !form.matches(protectedFormSelector)) return
  if (form.dataset.turnstileVerified === 'true') return

  // 1. Fast Path: If already cleared in this tab session, submit immediately with 0 delay!
  if (hasLocalClearance()) {
    form.dataset.turnstileVerified = 'true'
    return
  }

  // 2. Slow Path: Check HttpOnly clearance cookie via status endpoint, then show widget if needed
  event.preventDefault()
  event.stopImmediatePropagation()

  const clearedByCookie = await hasClearance()
  if (clearedByCookie) {
    form.dataset.turnstileVerified = 'true'
    form.requestSubmit()
    return
  }

  const submitBtn = form.querySelector('button[type="submit"]')
  const originalBtnText = submitBtn?.textContent || ''
  if (submitBtn) {
    submitBtn.disabled = true
    submitBtn.dataset.originalText = originalBtnText
    submitBtn.textContent = '驗證中…'
  }

  const action = form.dataset.turnstileAction || 'channel_search'

  try {
    const token = await acquireTurnstileToken(action)
    if (token) {
      // Verify token with backend
      const response = await fetch('/api/turnstile-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, action }),
      })

      const result = await response.json()
      if (response.ok && result.success) {
        markClearance()
      }
    }
  } catch (err) {
    console.warn('[Turnstile] Verification error, proceeding with fallback:', err)
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false
      submitBtn.textContent = submitBtn.dataset.originalText || originalBtnText
    }
    form.dataset.turnstileVerified = 'true'
    form.requestSubmit()
  }
}, true)
