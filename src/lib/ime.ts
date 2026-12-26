export const IME_POST_COMPOSITION_GUARD_MS = 120

export interface ImeKeyboardEventLike {
  key?: string
  keyCode?: number
  which?: number
  isComposing?: boolean
}

export function isImeKeyEvent(event?: ImeKeyboardEventLike | null): boolean {
  if (!event) return false
  return Boolean(
    event.isComposing
    || event.keyCode === 229
    || event.which === 229
    || event.key === 'Process',
  )
}

export function createImeGuard(options?: { now?: () => number, graceMs?: number }) {
  const now = options?.now ?? (() => Date.now())
  const graceMs = options?.graceMs ?? IME_POST_COMPOSITION_GUARD_MS
  let composing = false
  let lastEndedAt = Number.NEGATIVE_INFINITY
  let blockSubmitUntil = Number.NEGATIVE_INFINITY

  const inGrace = () => {
    const elapsed = now() - lastEndedAt
    return elapsed >= 0 && elapsed < graceMs
  }

  return {
    onCompositionStart() {
      composing = true
      blockSubmitUntil = Number.NEGATIVE_INFINITY
    },
    onCompositionEnd() {
      composing = false
      lastEndedAt = now()
    },
    onBlur() {
      composing = false
    },
    isComposing(event?: ImeKeyboardEventLike | null) {
      return composing || isImeKeyEvent(event) || inGrace()
    },
    handleEnterKeyDown(event: KeyboardEvent | (ImeKeyboardEventLike & { preventDefault?: () => void })) {
      if (event.key !== 'Enter') return false
      if (composing || isImeKeyEvent(event) || inGrace()) {
        event.preventDefault?.()
        blockSubmitUntil = Math.max(blockSubmitUntil, now() + graceMs)
        return true
      }
      blockSubmitUntil = Number.NEGATIVE_INFINITY
      return false
    },
    shouldIgnoreSubmit() {
      const t = now()
      if (composing || inGrace() || t < blockSubmitUntil) {
        blockSubmitUntil = Number.NEGATIVE_INFINITY
        return true
      }
      blockSubmitUntil = Number.NEGATIVE_INFINITY
      return false
    },
  }
}

export function attachImeFormGuard(form: HTMLFormElement | null, input?: HTMLElement | null) {
  const guard = createImeGuard()
  if (!form) return guard
  const target = input || form

  target.addEventListener('compositionstart', () => guard.onCompositionStart())
  target.addEventListener('compositionend', () => guard.onCompositionEnd())
  target.addEventListener('blur', () => guard.onBlur())
  target.addEventListener('keydown', (e) => {
    guard.handleEnterKeyDown(e as KeyboardEvent)
  })
  form.addEventListener('submit', (e) => {
    if (guard.shouldIgnoreSubmit()) {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
  }, true)

  return guard
}
