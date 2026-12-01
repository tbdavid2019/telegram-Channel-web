import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import timezone from 'dayjs/plugin/timezone.js'

dayjs.extend(utc)
dayjs.extend(timezone)

export const CHANNEL_HISTORY_TTL_MS = 1000 * 60 * 60 * 24 * 7
export const HOUR_MS = 1000 * 60 * 60
export const PRUNE_INTERVAL_MS = 60 * 1000
export const DEFAULT_MAX_JSON_MIGRATION_BYTES = 32 * 1024 * 1024

// Known scanner probe handles to discard during DB hygiene
export const SCANNER_PROBES = new Set([
  'credentials', 'kubeconfig', 'actuator', 'node_modules', 'id_ed25519',
  'printenv', 'drush', 'signup', 'wordpress', 'themes', 'devtools',
  'undefined', 'null', 'wp-admin', 'wp-login', '.env', 'config',
])

export function parsePositiveInt(val, fallback) {
  const n = Number.parseInt(val, 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export function parseNonNegativeInt(val, fallback) {
  const n = Number.parseInt(val, 10)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

export function getDbLimits() {
  const isAnyChannel = process.env.ANYCHANNEL === 'true'
  return {
    isAnyChannel,
    maxPostsPerChannel: parsePositiveInt(process.env.MAX_POSTS_PER_CHANNEL, isAnyChannel ? 500 : 1000),
    maxTotalPosts: parseNonNegativeInt(process.env.MAX_TOTAL_POSTS, isAnyChannel ? 50000 : 200000),
    maxHistoryChannels: parsePositiveInt(process.env.MAX_HISTORY_CHANNELS, 2000),
  }
}

export function isReadOnlyMode() {
  return process.env.DB_READ_ONLY === 'true'
}

export function isPublicPostWriteAllowed(postChan) {
  if (isReadOnlyMode()) return false
  if (process.env.ANYCHANNEL === 'true' && process.env.DB_PUBLIC_POST_WRITE === 'false') {
    const primaryChannel = (process.env.CHANNEL || '').toLowerCase().trim()
    return Boolean(primaryChannel && postChan === primaryChannel)
  }
  return true
}

/**
 * Determine which storage driver is active from environment variables.
 * Priority: explicit DB_DRIVER -> DATABASE_URL (postgres) -> ':memory:' -> sqlite.
 */
export function resolveDbDriver() {
  const raw = (process.env.DB_DRIVER || '').trim().toLowerCase()
  if (raw) {
    if (raw === 'sqlite' || raw === 'sqlite3') return 'sqlite'
    if (raw === 'postgres' || raw === 'postgresql' || raw === 'pg') return 'postgres'
    if (raw === 'memory' || raw === 'mem') return 'memory'
    if (raw === 'none' || raw === 'off' || raw === 'disabled') return 'none'
    throw new Error(`Unsupported DB_DRIVER "${process.env.DB_DRIVER}". Expected one of: sqlite, postgres, memory, none.`)
  }

  if (process.env.DATABASE_URL) {
    return 'postgres'
  }

  if (process.env.DB_PATH === ':memory:' || process.env.SQLITE_DB_PATH === ':memory:') {
    return 'memory'
  }

  return 'sqlite'
}

/**
 * Resolve the SQLite file path from environment variables without importing `node:path`.
 * Maps legacy `.json` DB_PATH values (e.g. `/app/data/posts.json`) to `.sqlite`.
 */
export function resolveSqlitePath() {
  const explicitSqlite = process.env.SQLITE_DB_PATH
  const defaultPath = new URL('../../data/posts.sqlite', import.meta.url).pathname
  const rawPath = explicitSqlite || process.env.DB_PATH || defaultPath

  if (rawPath === ':memory:') {
    return { sqlitePath: ':memory:', legacyJsonPath: null }
  }

  if (/\.json$/i.test(rawPath)) {
    return {
      sqlitePath: rawPath.replace(/\.json$/i, '.sqlite'),
      legacyJsonPath: rawPath,
    }
  }

  const lastSlash = Math.max(rawPath.lastIndexOf('/'), rawPath.lastIndexOf('\\'))
  const dir = lastSlash >= 0 ? rawPath.slice(0, lastSlash) : '.'
  const sep = lastSlash >= 0 ? rawPath[lastSlash] : '/'
  return {
    sqlitePath: rawPath,
    legacyJsonPath: `${dir}${sep}posts.json`,
  }
}

export function extractLocalDate(datetime, tz = process.env.TIMEZONE || 'Asia/Taipei') {
  try {
    return dayjs(datetime).tz(tz).format('YYYY-MM-DD')
  } catch {
    return String(datetime || '').split('T')[0]
  }
}

export function isValidChannelName(ch) {
  return Boolean(ch && ch !== 'undefined' && ch !== 'null' && !SCANNER_PROBES.has(ch))
}

export function isValidHistoryHandle(handle) {
  return /^[a-zA-Z0-9_]{3,64}$/.test(handle || '')
}

export function getHourBucket(timestamp) {
  return Math.floor(timestamp / HOUR_MS) * HOUR_MS
}

export function normalizeHistoryEntry(entry, now = Date.now()) {
  const cutoff = now - CHANNEL_HISTORY_TTL_MS
  const hourlyVisits = { ...(entry?.hourlyVisits || {}) }
  let lastVisitedAt = Number(entry?.lastVisitedAt) || 0

  if (Array.isArray(entry?.visits)) {
    for (const rawTs of entry.visits) {
      const ts = Number(rawTs)
      if (Number.isFinite(ts) && ts >= cutoff) {
        const bucket = getHourBucket(ts)
        hourlyVisits[bucket] = (hourlyVisits[bucket] || 0) + 1
        if (ts > lastVisitedAt) lastVisitedAt = ts
      }
    }
  }

  let rollingCount = 0
  for (const [bucketStr, count] of Object.entries(hourlyVisits)) {
    const bucketTs = Number(bucketStr)
    const numCount = Number(count) || 0
    if (!Number.isFinite(bucketTs) || bucketTs < cutoff || numCount <= 0) {
      delete hourlyVisits[bucketStr]
    } else {
      rollingCount += numCount
      if (bucketTs > lastVisitedAt) lastVisitedAt = bucketTs
    }
  }

  const totalVisits = Math.max(Number(entry?.totalVisits) || 0, rollingCount)
  return {
    handle: String(entry?.handle || '').toLowerCase(),
    title: String(entry?.title || '').slice(0, 200),
    avatar: String(entry?.avatar || '').slice(0, 1000),
    description: String(entry?.description || '').slice(0, 500),
    hourlyVisits,
    rollingCount,
    totalVisits,
    lastVisitedAt: lastVisitedAt || now,
  }
}

export function hydrateRecentChannelRow(row, now) {
  const cutoff = now - CHANNEL_HISTORY_TTL_MS
  let hourlyVisits = {}
  if (row.hourly_visits && typeof row.hourly_visits === 'object') {
    hourlyVisits = { ...row.hourly_visits }
  } else {
    try {
      hourlyVisits = JSON.parse(row.hourly_visits || '{}')
    } catch {
      hourlyVisits = {}
    }
  }

  let rollingCount = 0
  let lastVisitedAt = Number(row.last_visited_at) || 0
  for (const [bucketStr, count] of Object.entries(hourlyVisits)) {
    const bucketTs = Number(bucketStr)
    const numCount = Number(count) || 0
    if (Number.isFinite(bucketTs) && bucketTs >= cutoff && numCount > 0) {
      rollingCount += numCount
      if (bucketTs > lastVisitedAt) lastVisitedAt = bucketTs
    }
  }

  if (rollingCount <= 0) return null
  return {
    handle: row.handle,
    title: row.title || `@${row.handle}`,
    avatar: row.avatar || '',
    description: row.description || '',
    count: rollingCount,
    totalVisits: Math.max(Number(row.total_visits) || 0, rollingCount),
    lastVisitedAt,
  }
}

export function dbIsAdToBool(val) {
  if (val === 1 || val === true) return true
  if (val === 0 || val === false) return false
  return undefined
}

export function boolToDbIsAd(val) {
  if (val === true) return 1
  if (val === false) return 0
  return null
}

export function rowToPost(row) {
  const obj = {
    id: Number(row.id),
    channel: row.channel,
    datetime: row.datetime,
    date: row.date,
    title: row.title || '',
    created_at: row.created_at,
  }
  const isAd = dbIsAdToBool(row.is_ad)
  if (isAd !== undefined) obj.isAd = isAd
  return obj
}

export function computeNextChannelVisitState(existing, { handle, title, avatar, description }, now = Date.now()) {
  const currentBucket = getHourBucket(now)
  const cutoff = now - CHANNEL_HISTORY_TTL_MS

  let nextTitle = String(title || '').slice(0, 200)
  let nextAvatar = String(avatar || '').slice(0, 1000)
  let nextDescription = String(description || '').slice(0, 500)
  let hourlyVisits = {}
  let rollingCount = 0
  let totalVisits = 1

  if (existing) {
    nextTitle = nextTitle || existing.title || ''
    nextAvatar = nextAvatar || existing.avatar || ''
    nextDescription = nextDescription || existing.description || ''

    if (existing.hourly_visits && typeof existing.hourly_visits === 'object') {
      hourlyVisits = { ...existing.hourly_visits }
    } else {
      try {
        hourlyVisits = JSON.parse(existing.hourly_visits || '{}')
      } catch {
        hourlyVisits = {}
      }
    }

    for (const [bucketStr, count] of Object.entries(hourlyVisits)) {
      const bucketTs = Number(bucketStr)
      const numCount = Number(count) || 0
      if (!Number.isFinite(bucketTs) || bucketTs < cutoff || numCount <= 0) {
        delete hourlyVisits[bucketStr]
      } else {
        rollingCount += numCount
      }
    }

    hourlyVisits[currentBucket] = (hourlyVisits[currentBucket] || 0) + 1
    rollingCount += 1
    totalVisits = Math.max(Number(existing.total_visits) || 0, rollingCount - 1) + 1
  } else {
    hourlyVisits[currentBucket] = 1
    rollingCount = 1
    totalVisits = 1
  }

  return {
    handle,
    title: nextTitle,
    avatar: nextAvatar,
    description: nextDescription,
    hourlyVisits,
    rollingCount,
    totalVisits,
    lastVisitedAt: now,
  }
}
