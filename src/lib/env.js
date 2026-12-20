export function getEnv(env, Astro, name) {
  const cfEnv =
    (typeof globalThis !== 'undefined' ? globalThis.__cloudflareEnv : undefined) ??
    Astro?.locals?.cfContext?.env ??
    Astro?.locals?.runtime?.env
  const value =
    (typeof process !== 'undefined' ? process.env?.[name] : undefined) ??
    cfEnv?.[name] ??
    env?.[name]

  if (typeof value === 'string') {
    if (value.startsWith('"') && value.endsWith('"')) {
      return value.slice(1, -1)
    }
    if (value.startsWith("'") && value.endsWith("'")) {
      return value.slice(1, -1)
    }
  }
  return value
}

export const ASSET_VERSION = '20260908'
export const assetUrl = path => `${path}?v=${ASSET_VERSION}`
