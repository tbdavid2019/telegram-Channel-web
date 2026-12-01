import path from 'path'
import { fileURLToPath } from 'url'
import fs from 'fs'
import { DatabaseSync } from 'node:sqlite'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import timezone from 'dayjs/plugin/timezone.js'
import { detectIsAd, fastHeuristicCheck } from '../ad-detector.js'

dayjs.extend(utc)
dayjs.extend(timezone)

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const CHANNEL_HISTORY_TTL_MS = 1000 * 60 * 60 * 24 * 7
const HOUR_MS = 1000 * 60 * 60
const DEFAULT_MAX_JSON_MIGRATION_BYTES = 32 * 1024 * 1024 // 32 MB safety limit to avoid OOM on bloated legacy posts.json
const PRUNE_INTERVAL_MS = 60 * 1000

// Known scanner probe handles to discard during DB hygiene
const SCANNER_PROBES = new Set([
  'credentials', 'kubeconfig', 'actuator', 'node_modules', 'id_ed25519',
  'printenv', 'drush', 'signup', 'wordpress', 'themes', 'devtools',
  'undefined', 'null', 'wp-admin', 'wp-login', '.env', 'config',
])

let dbInstance = null
let activeDbPath = ''
let lastGlobalPruneAt = 0
let lastHistoryPruneAt = 0

function parsePositiveInt(val, fallback) {
  const n = Number.parseInt(val, 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function parseNonNegativeInt(val, fallback) {
  const n = Number.parseInt(val, 10)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

function getDbLimits() {
  const isAnyChannel = process.env.ANYCHANNEL === 'true'
  return {
    isAnyChannel,
    maxPostsPerChannel: parsePositiveInt(process.env.MAX_POSTS_PER_CHANNEL, isAnyChannel ? 500 : 1000),
    maxTotalPosts: parseNonNegativeInt(process.env.MAX_TOTAL_POSTS, isAnyChannel ? 50000 : 200000),
    maxHistoryChannels: parsePositiveInt(process.env.MAX_HISTORY_CHANNELS, 2000),
  }
}

function isReadOnlyMode() {
  return process.env.DB_READ_ONLY === 'true'
}

function isPublicPostWriteAllowed(postChan) {
  if (isReadOnlyMode()) return false
  if (process.env.ANYCHANNEL === 'true' && process.env.DB_PUBLIC_POST_WRITE === 'false') {
    const primaryChannel = (process.env.CHANNEL || '').toLowerCase().trim()
    return Boolean(primaryChannel && postChan === primaryChannel)
  }
  return true
}

/**
 * Resolve the SQLite file path from environment variables.
 * Seamlessly maps legacy `.json` DB_PATH values (e.g. `/app/data/posts.json`) to `.sqlite`.
 */
export function resolveSqlitePath() {
  const explicitSqlite = process.env.SQLITE_DB_PATH
  const rawPath = explicitSqlite || process.env.DB_PATH || path.join(__dirname, '../../data/posts.sqlite')

  if (rawPath === ':memory:') {
    return { sqlitePath: ':memory:', legacyJsonPath: null }
  }

  if (/\.json$/i.test(rawPath)) {
    return {
      sqlitePath: rawPath.replace(/\.json$/i, '.sqlite'),
      legacyJsonPath: rawPath,
    }
  }

  return {
    sqlitePath: rawPath,
    legacyJsonPath: path.join(path.dirname(rawPath), 'posts.json'),
  }
}

function extractLocalDate(datetime, tz = process.env.TIMEZONE || 'Asia/Taipei') {
  try {
    return dayjs(datetime).tz(tz).format('YYYY-MM-DD')
  } catch {
    return String(datetime || '').split('T')[0]
  }
}

function isValidChannelName(ch) {
  return Boolean(ch && ch !== 'undefined' && ch !== 'null' && !SCANNER_PROBES.has(ch))
}

function isValidHistoryHandle(handle) {
  return /^[a-zA-Z0-9_]{3,64}$/.test(handle || '')
}

function getHourBucket(timestamp) {
  return Math.floor(timestamp / HOUR_MS) * HOUR_MS
}

function normalizeHistoryEntry(entry, now = Date.now()) {
  const cutoff = now - CHANNEL_HISTORY_TTL_MS
  const hourlyVisits = { ...(entry?.hourlyVisits || {}) }
  let lastVisitedAt = Number(entry?.lastVisitedAt) || 0

  // Migrate legacy raw visits array if present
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

function initSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA busy_timeout = 5000;
    PRAGMA cache_size = -16000;

    CREATE TABLE IF NOT EXISTS posts (
      channel TEXT NOT NULL,
      id INTEGER NOT NULL,
      datetime TEXT NOT NULL,
      date TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      is_ad INTEGER,
      created_at TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (channel, id)
    );

    CREATE INDEX IF NOT EXISTS idx_posts_channel_date ON posts (channel, date, id);
    CREATE INDEX IF NOT EXISTS idx_posts_date ON posts (date);
    CREATE INDEX IF NOT EXISTS idx_posts_updated_at ON posts (updated_at, id);

    CREATE TABLE IF NOT EXISTS channel_history (
      handle TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      avatar TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      hourly_visits TEXT NOT NULL DEFAULT '{}',
      rolling_count INTEGER NOT NULL DEFAULT 0,
      total_visits INTEGER NOT NULL DEFAULT 0,
      last_visited_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_channel_history_rank
      ON channel_history (rolling_count DESC, last_visited_at DESC);

    CREATE TABLE IF NOT EXISTS db_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)
}

function migrateLegacyJsonIfNeeded(db, legacyJsonPath) {
  if (!legacyJsonPath || !fs.existsSync(legacyJsonPath)) return

  const metaRow = db.prepare('SELECT value FROM db_meta WHERE key = ?').get('legacy_json_migrated')
  if (metaRow) return

  // Skip if DB already has posts or channel_history populated directly
  const existingPostCount = db.prepare('SELECT COUNT(*) AS cnt FROM posts').get()?.cnt || 0
  const existingHistoryCount = db.prepare('SELECT COUNT(*) AS cnt FROM channel_history').get()?.cnt || 0
  if (existingPostCount > 0 || existingHistoryCount > 0) {
    db.prepare('INSERT OR REPLACE INTO db_meta (key, value) VALUES (?, ?)').run('legacy_json_migrated', 'skipped_non_empty')
    return
  }

  let stat
  try {
    stat = fs.statSync(legacyJsonPath)
    if (!stat.isFile()) return
  } catch {
    return
  }

  const maxBytes = parsePositiveInt(process.env.MAX_JSON_MIGRATION_BYTES, DEFAULT_MAX_JSON_MIGRATION_BYTES)
  if (stat.size > maxBytes) {
    console.warn(
      `[DB] Skipping automatic migration of oversized legacy JSON (${(stat.size / (1024 * 1024)).toFixed(1)} MB > ${(maxBytes / (1024 * 1024)).toFixed(1)} MB): ${legacyJsonPath}`,
    )
    db.prepare('INSERT OR REPLACE INTO db_meta (key, value) VALUES (?, ?)').run('legacy_json_migrated', 'skipped_oversized')
    return
  }

  try {
    const raw = fs.readFileSync(legacyJsonPath, 'utf-8')
    const parsed = JSON.parse(raw)
    const { maxPostsPerChannel, maxTotalPosts } = getDbLimits()
    const rawPosts = Array.isArray(parsed.posts) ? parsed.posts : []
    const rawHistory = Array.isArray(parsed.channelHistory) ? parsed.channelHistory : []

    const now = Date.now()
    const channelCounts = new Map()
    let importedPosts = 0

    const insertPost = db.prepare(`
      INSERT INTO posts (channel, id, datetime, date, title, is_ad, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(channel, id) DO NOTHING
    `)

    const insertHistory = db.prepare(`
      INSERT INTO channel_history (handle, title, avatar, description, hourly_visits, rolling_count, total_visits, last_visited_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(handle) DO NOTHING
    `)

    db.exec('BEGIN IMMEDIATE')
    try {
      for (const p of rawPosts) {
        if (!p || !p.id || !p.datetime) continue
        const ch = (p.channel || '').toLowerCase().trim()
        if (!isValidChannelName(ch)) continue

        const postId = Number.parseInt(p.id, 10)
        if (!Number.isFinite(postId) || postId <= 0) continue

        const chCount = channelCounts.get(ch) || 0
        if (chCount >= maxPostsPerChannel) continue
        if (maxTotalPosts > 0 && importedPosts >= maxTotalPosts) break

        let isAdVal = null
        if (p.isAd === true) {
          const fast = fastHeuristicCheck(p.text || p.title || '', ch)
          isAdVal = fast === false ? 0 : 1
        } else if (p.isAd === false) {
          isAdVal = 0
        }

        const date = p.date || extractLocalDate(p.datetime)
        insertPost.run(
          ch,
          postId,
          p.datetime,
          date,
          String(p.title || '').substring(0, 200),
          isAdVal,
          p.created_at || new Date(now).toISOString(),
          now,
        )
        channelCounts.set(ch, chCount + 1)
        importedPosts += 1
      }

      for (const entry of rawHistory) {
        const norm = normalizeHistoryEntry(entry, now)
        if (!isValidHistoryHandle(norm.handle) || norm.rollingCount <= 0) continue
        insertHistory.run(
          norm.handle,
          norm.title,
          norm.avatar,
          norm.description,
          JSON.stringify(norm.hourlyVisits),
          norm.rollingCount,
          norm.totalVisits,
          norm.lastVisitedAt,
        )
      }

      db.prepare('INSERT OR REPLACE INTO db_meta (key, value) VALUES (?, ?)').run('legacy_json_migrated', 'done')
      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch {}
      throw err
    }

    if (importedPosts > 0 || rawHistory.length > 0) {
      console.log(`[DB] Migrated ${importedPosts} posts and history from legacy JSON into SQLite.`)
    }
  } catch (error) {
    console.warn('[DB] Legacy JSON migration skipped due to error:', error.message)
    try {
      db.prepare('INSERT OR REPLACE INTO db_meta (key, value) VALUES (?, ?)').run('legacy_json_migrated', 'error')
    } catch {}
  }
}

function getDb() {
  const { sqlitePath, legacyJsonPath } = resolveSqlitePath()
  if (dbInstance && activeDbPath === sqlitePath) {
    return dbInstance
  }

  if (dbInstance && activeDbPath !== sqlitePath) {
    try { dbInstance.close() } catch {}
    dbInstance = null
    activeDbPath = ''
  }

  if (sqlitePath !== ':memory:') {
    const dataDir = path.dirname(sqlitePath)
    if (!fs.existsSync(dataDir)) {
      console.log('Creating data directory:', dataDir)
      fs.mkdirSync(dataDir, { recursive: true })
    }
  }

  console.log('Database path:', sqlitePath)
  const db = new DatabaseSync(sqlitePath)
  initSchema(db)
  migrateLegacyJsonIfNeeded(db, legacyJsonPath)

  dbInstance = db
  activeDbPath = sqlitePath
  return dbInstance
}

/**
 * Close the open SQLite database connection (useful for graceful shutdown or test isolation).
 */
export function closeDb() {
  if (dbInstance) {
    try { dbInstance.close() } catch {}
    dbInstance = null
    activeDbPath = ''
  }
}

function rowToPost(row) {
  const obj = {
    id: Number(row.id),
    channel: row.channel,
    datetime: row.datetime,
    date: row.date,
    title: row.title || '',
    created_at: row.created_at,
  }
  if (row.is_ad === 1) obj.isAd = true
  else if (row.is_ad === 0) obj.isAd = false
  return obj
}

function dbIsAdToBool(val) {
  if (val === 1) return true
  if (val === 0) return false
  return undefined
}

function boolToDbIsAd(val) {
  if (val === true) return 1
  if (val === false) return 0
  return null
}

function prunePostsCapacity(db, touchedChannels) {
  const { maxPostsPerChannel, maxTotalPosts } = getDbLimits()

  // Enforce per-channel cap on touched channels
  if (maxPostsPerChannel > 0 && touchedChannels.size > 0) {
    const countStmt = db.prepare('SELECT COUNT(*) AS cnt FROM posts WHERE channel = ?')
    const deleteOldestChannelStmt = db.prepare(`
      DELETE FROM posts
      WHERE channel = ?
        AND id NOT IN (
          SELECT id FROM posts WHERE channel = ? ORDER BY id DESC LIMIT ?
        )
    `)
    for (const ch of touchedChannels) {
      const cnt = countStmt.get(ch)?.cnt || 0
      if (cnt > maxPostsPerChannel) {
        deleteOldestChannelStmt.run(ch, ch, maxPostsPerChannel)
      }
    }
  }

  // Enforce global cap periodically to protect ANYCHANNEL=true instances from unbounded growth
  const now = Date.now()
  if (maxTotalPosts > 0 && now - lastGlobalPruneAt >= PRUNE_INTERVAL_MS) {
    lastGlobalPruneAt = now
    const total = db.prepare('SELECT COUNT(*) AS cnt FROM posts').get()?.cnt || 0
    if (total > maxTotalPosts) {
      const target = Math.floor(maxTotalPosts * 0.9)
      const excess = total - target
      if (excess > 0) {
        db.prepare(`
          DELETE FROM posts
          WHERE rowid IN (
            SELECT rowid FROM posts ORDER BY updated_at ASC, id ASC LIMIT ?
          )
        `).run(excess)
      }
    }
  }
}

/**
 * Save multiple posts at once using indexed SQLite upserts.
 * Skips disk writes completely when all posts already exist unchanged.
 */
export function savePosts(posts, channel = '') {
  if (!posts || posts.length === 0) return

  const db = getDb()
  const selectExistingStmt = db.prepare('SELECT is_ad FROM posts WHERE channel = ? AND id = ?')
  const nowMs = Date.now()
  const nowIso = new Date(nowMs).toISOString()

  const writes = []
  const touchedChannels = new Set()

  for (const post of posts) {
    if (!post || !post.id || !post.datetime) continue

    const postChan = (channel || post.channel || '').toLowerCase().trim()
    if (!isValidChannelName(postChan)) continue

    const postId = Number.parseInt(post.id, 10)
    if (!Number.isFinite(postId) || postId <= 0) continue

    const existingRow = selectExistingStmt.get(postChan, postId)
    const existingIsAd = existingRow ? dbIsAdToBool(existingRow.is_ad) : undefined

    const text = post.text || post.title || ''
    const fastDecision = fastHeuristicCheck(text, postChan)

    let isAd
    if (fastDecision !== null) {
      isAd = fastDecision
    } else if (post.isAd !== undefined) {
      isAd = post.isAd
    } else if (existingIsAd !== undefined) {
      isAd = existingIsAd
    }

    if (isAd !== undefined) {
      post.isAd = isAd
    }

    if (!isPublicPostWriteAllowed(postChan)) {
      continue
    }

    if (existingRow) {
      // Only write if isAd status actually changed
      if (isAd !== undefined && existingIsAd !== isAd) {
        writes.push({
          mode: 'update',
          channel: postChan,
          id: postId,
          isAdDb: boolToDbIsAd(isAd),
          updatedAt: nowMs,
        })
        touchedChannels.add(postChan)
      }
    } else {
      const date = extractLocalDate(post.datetime)
      writes.push({
        mode: 'insert',
        channel: postChan,
        id: postId,
        datetime: post.datetime,
        date,
        title: post.title?.substring(0, 200) || '',
        isAdDb: boolToDbIsAd(isAd),
        createdAt: nowIso,
        updatedAt: nowMs,
      })
      touchedChannels.add(postChan)
    }
  }

  if (writes.length > 0) {
    const insertStmt = db.prepare(`
      INSERT INTO posts (channel, id, datetime, date, title, is_ad, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(channel, id) DO UPDATE SET
        is_ad = COALESCE(excluded.is_ad, posts.is_ad),
        updated_at = excluded.updated_at
    `)
    const updateAdStmt = db.prepare(`
      UPDATE posts SET is_ad = ?, updated_at = ? WHERE channel = ? AND id = ?
    `)

    db.exec('BEGIN IMMEDIATE')
    try {
      for (const op of writes) {
        if (op.mode === 'insert') {
          insertStmt.run(
            op.channel,
            op.id,
            op.datetime,
            op.date,
            op.title,
            op.isAdDb,
            op.createdAt,
            op.updatedAt,
          )
        } else {
          updateAdStmt.run(op.isAdDb, op.updatedAt, op.channel, op.id)
        }
      }
      prunePostsCapacity(db, touchedChannels)
      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch {}
      console.error('Error writing posts to SQLite:', err)
    }
  }

  // Asynchronously classify and memorize ads for unclassified posts
  queueAdClassification(posts, channel)
}

const inFlightAdKeys = new Set()

/**
 * Queue unclassified posts for background ad detection and SQLite memorization.
 * Operates asynchronously (fire-and-forget) to guarantee zero blocking on SSR.
 */
export function queueAdClassification(posts, channel = '') {
  if (process.env.AD_DETECTION_DISABLED === 'true' || isReadOnlyMode() || !Array.isArray(posts) || posts.length === 0) {
    return
  }

  setTimeout(async () => {
    const keysToProcess = []
    try {
      const db = getDb()
      const selectStmt = db.prepare('SELECT is_ad FROM posts WHERE channel = ? AND id = ?')

      const targetPosts = []
      for (const p of posts) {
        if (!p || !p.id) continue
        const effectiveChannel = (channel || p.channel || '').toLowerCase().trim()
        if (!isValidChannelName(effectiveChannel) || !isPublicPostWriteAllowed(effectiveChannel)) continue

        const postId = Number.parseInt(p.id, 10)
        if (!Number.isFinite(postId) || postId <= 0) continue

        const key = `${effectiveChannel}:${postId}`
        if (inFlightAdKeys.has(key)) continue

        const stored = selectStmt.get(effectiveChannel, postId)
        if (stored) {
          const text = p.text || p.title || ''
          const fastDecision = fastHeuristicCheck(text, effectiveChannel)
          const needsCorrection = stored.is_ad === 1 && fastDecision === false

          if (stored.is_ad === null || stored.is_ad === undefined || needsCorrection) {
            if (text.trim().length > 0) {
              inFlightAdKeys.add(key)
              keysToProcess.push(key)
              targetPosts.push({ key, effectiveChannel, id: postId, text, postRef: p })
            }
          }
        }
      }

      if (targetPosts.length === 0) return

      const classifiedResults = []
      const batchSize = 5
      for (let i = 0; i < targetPosts.length; i += batchSize) {
        const batch = targetPosts.slice(i, i + batchSize)
        await Promise.allSettled(
          batch.map(async item => {
            try {
              const isAd = await detectIsAd(item.text, { channel: item.effectiveChannel })
              classifiedResults.push({ ...item, isAd })
              item.postRef.isAd = isAd
            } catch (e) {
              console.warn(`[AdDetector] Error classifying post ${item.key}:`, e.message)
            }
          }),
        )
      }

      if (classifiedResults.length > 0 && dbInstance) {
        const nowMs = Date.now()
        const updateStmt = dbInstance.prepare('UPDATE posts SET is_ad = ?, updated_at = ? WHERE channel = ? AND id = ?')
        dbInstance.exec('BEGIN IMMEDIATE')
        try {
          for (const res of classifiedResults) {
            updateStmt.run(boolToDbIsAd(res.isAd), nowMs, res.effectiveChannel, res.id)
          }
          dbInstance.exec('COMMIT')
        } catch (err) {
          try { dbInstance.exec('ROLLBACK') } catch {}
          console.warn('[AdDetector] SQLite update error:', err.message)
        }
      }
    } catch (e) {
      console.warn('[AdDetector] Background classification worker error:', e.message)
    } finally {
      for (const key of keysToProcess) {
        inFlightAdKeys.delete(key)
      }
    }
  }, 10)
}

/**
 * Save or update a single post in the database
 */
export function savePost(post, channel = '') {
  savePosts([post], channel)
}

function pruneChannelHistoryTable(db, now = Date.now()) {
  const cutoff = now - CHANNEL_HISTORY_TTL_MS
  const { maxHistoryChannels } = getDbLimits()

  db.prepare('DELETE FROM channel_history WHERE last_visited_at < ? OR rolling_count <= 0').run(cutoff)

  const total = db.prepare('SELECT COUNT(*) AS cnt FROM channel_history').get()?.cnt || 0
  if (total > maxHistoryChannels) {
    db.prepare(`
      DELETE FROM channel_history
      WHERE handle NOT IN (
        SELECT handle FROM channel_history
        ORDER BY rolling_count DESC, last_visited_at DESC
        LIMIT ?
      )
    `).run(maxHistoryChannels)
  }
}

/**
 * Record a successful public channel visit without storing visitor identity.
 * Performs an O(1) single-row SQLite upsert instead of rewriting the full database.
 */
export function recordChannelVisit({ handle, title = '', avatar = '', description = '' } = {}) {
  const normalizedHandle = String(handle || '').toLowerCase()
  if (!isValidHistoryHandle(normalizedHandle) || isReadOnlyMode()) return

  const db = getDb()
  const now = Date.now()
  const currentBucket = getHourBucket(now)
  const cutoff = now - CHANNEL_HISTORY_TTL_MS

  const existing = db.prepare(`
    SELECT handle, title, avatar, description, hourly_visits, rolling_count, total_visits, last_visited_at
    FROM channel_history
    WHERE handle = ?
  `).get(normalizedHandle)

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

    try {
      hourlyVisits = JSON.parse(existing.hourly_visits || '{}')
    } catch {
      hourlyVisits = {}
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

  db.prepare(`
    INSERT INTO channel_history (handle, title, avatar, description, hourly_visits, rolling_count, total_visits, last_visited_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(handle) DO UPDATE SET
      title = excluded.title,
      avatar = excluded.avatar,
      description = excluded.description,
      hourly_visits = excluded.hourly_visits,
      rolling_count = excluded.rolling_count,
      total_visits = excluded.total_visits,
      last_visited_at = MAX(channel_history.last_visited_at, excluded.last_visited_at)
  `).run(
    normalizedHandle,
    nextTitle,
    nextAvatar,
    nextDescription,
    JSON.stringify(hourlyVisits),
    rollingCount,
    totalVisits,
    now,
  )

  if (now - lastHistoryPruneAt >= PRUNE_INTERVAL_MS) {
    lastHistoryPruneAt = now
    pruneChannelHistoryTable(db, now)
  }
}

function hydrateRecentChannelRow(row, now) {
  const cutoff = now - CHANNEL_HISTORY_TTL_MS
  let hourlyVisits = {}
  try {
    hourlyVisits = JSON.parse(row.hourly_visits || '{}')
  } catch {
    hourlyVisits = {}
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

/** Return the most-used public channels from the rolling seven-day window, with optional pinned slot. */
export function getRecentChannels(limit = 10, { pinHandle = '' } = {}) {
  const db = getDb()
  const now = Date.now()
  const cutoff = now - CHANNEL_HISTORY_TTL_MS
  const fetchLimit = Math.max(limit * 4, 50)

  const rows = db.prepare(`
    SELECT handle, title, avatar, description, hourly_visits, rolling_count, total_visits, last_visited_at
    FROM channel_history
    WHERE last_visited_at >= ? AND rolling_count > 0
    ORDER BY rolling_count DESC, last_visited_at DESC
    LIMIT ?
  `).all(cutoff, fetchLimit)

  const resultMap = new Map()
  for (const row of rows) {
    const hydrated = hydrateRecentChannelRow(row, now)
    if (hydrated) {
      resultMap.set(hydrated.handle.toLowerCase(), hydrated)
    }
  }

  const normalizedPin = pinHandle ? pinHandle.toLowerCase() : ''
  if (normalizedPin && !resultMap.has(normalizedPin)) {
    const pinRow = db.prepare(`
      SELECT handle, title, avatar, description, hourly_visits, rolling_count, total_visits, last_visited_at
      FROM channel_history
      WHERE handle = ? AND last_visited_at >= ?
    `).get(normalizedPin, cutoff)
    if (pinRow) {
      const hydratedPin = hydrateRecentChannelRow(pinRow, now)
      if (hydratedPin) {
        resultMap.set(normalizedPin, hydratedPin)
      }
    }
  }

  const result = Array.from(resultMap.values())
    .sort((a, b) => b.count - a.count || b.lastVisitedAt - a.lastVisitedAt)

  if (normalizedPin) {
    const pinnedItem = result.find(c => c.handle.toLowerCase() === normalizedPin)
    const others = result.filter(c => c.handle.toLowerCase() !== normalizedPin)
    if (pinnedItem) {
      return [pinnedItem, ...others.slice(0, Math.max(0, limit - 1))]
    }
    return others.slice(0, Math.max(0, limit))
  }

  return result.slice(0, Math.max(0, limit))
}

/** Return visited/user-entered channels from history suitable for recommendation pool */
export function getVisitedChannels() {
  const db = getDb()
  const rows = db.prepare(`
    SELECT handle, title, avatar, description, last_visited_at
    FROM channel_history
    ORDER BY last_visited_at DESC
    LIMIT 500
  `).all()

  return rows
    .filter(entry => entry.handle && isValidHistoryHandle(entry.handle))
    .map(entry => ({
      handle: entry.handle,
      title: entry.title || `@${entry.handle}`,
      avatar: entry.avatar || '',
      description: entry.description || '',
      category: '用戶探索',
      source: 'user_input',
      updatedAt: Number(entry.last_visited_at) || Date.now(),
    }))
}

/**
 * Get dates with posts (for calendar) using SQLite index scan.
 */
export function getDatesWithPosts(days = 30, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const numDays = Number(days)
  if (!Number.isFinite(numDays) || numDays <= 0) {
    return []
  }

  const db = getDb()
  const targetChannel = channel ? channel.toLowerCase().trim() : null
  const todayStart = dayjs().tz(tz).startOf('day')
  const cutoffStr = todayStart.subtract(numDays - 1, 'day').format('YYYY-MM-DD')
  const tomorrowStr = todayStart.add(1, 'day').format('YYYY-MM-DD')

  const rows = targetChannel
    ? db.prepare(`
        SELECT date, COUNT(*) AS count
        FROM posts
        WHERE channel = ? AND date >= ? AND date < ?
        GROUP BY date
        ORDER BY date DESC
      `).all(targetChannel, cutoffStr, tomorrowStr)
    : db.prepare(`
        SELECT date, COUNT(*) AS count
        FROM posts
        WHERE date >= ? AND date < ?
        GROUP BY date
        ORDER BY date DESC
      `).all(cutoffStr, tomorrowStr)

  return rows.map(r => ({ date: r.date, count: Number(r.count) }))
}

/**
 * Get dates comprising posts for a specific month using SQLite index scan.
 */
export function getDatesByMonth(yearMonth, channel = '', _tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const db = getDb()
  const targetChannel = channel ? channel.toLowerCase().trim() : null
  const likePattern = `${yearMonth}%`

  const rows = targetChannel
    ? db.prepare(`
        SELECT date, COUNT(*) AS count
        FROM posts
        WHERE channel = ? AND date LIKE ?
        GROUP BY date
        ORDER BY date ASC
      `).all(targetChannel, likePattern)
    : db.prepare(`
        SELECT date, COUNT(*) AS count
        FROM posts
        WHERE date LIKE ?
        GROUP BY date
        ORDER BY date ASC
      `).all(likePattern)

  return rows.map(r => ({ date: r.date, count: Number(r.count) }))
}

/**
 * Query posts within a human date range using Half-Open interval [Start, End + 1 day)
 * e.g. "9/1 ~ 9/9" includes up to 9/9 23:59:59.999 (< 9/10 00:00:00)
 */
export function getPostsBetween(startDate, endDate, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const db = getDb()
  const targetChannel = channel ? channel.toLowerCase().trim() : null
  const startMs = dayjs.tz(startDate, tz).startOf('day').valueOf()
  const endMs = dayjs.tz(endDate, tz).add(1, 'day').startOf('day').valueOf()

  // Widen SQL pre-filter by +/- 1 day to stay accurate across arbitrary caller timezones
  const minDate = dayjs(startDate).subtract(1, 'day').format('YYYY-MM-DD')
  const maxDate = dayjs(endDate).add(1, 'day').format('YYYY-MM-DD')

  const rows = targetChannel
    ? db.prepare(`
        SELECT id, channel, datetime, date, title, is_ad, created_at
        FROM posts
        WHERE channel = ? AND date >= ? AND date <= ?
        ORDER BY id ASC
      `).all(targetChannel, minDate, maxDate)
    : db.prepare(`
        SELECT id, channel, datetime, date, title, is_ad, created_at
        FROM posts
        WHERE date >= ? AND date <= ?
        ORDER BY id ASC
      `).all(minDate, maxDate)

  const results = []
  for (const row of rows) {
    if (!row.datetime) {
      if (row.date >= startDate && row.date <= endDate) {
        results.push(rowToPost(row))
      }
      continue
    }
    const postMs = new Date(row.datetime).getTime()
    if (postMs >= startMs && postMs < endMs) {
      results.push(rowToPost(row))
    }
  }
  return results
}

/**
 * Get post IDs for a specific date using Half-Open interval [Date 00:00:00, NextDay 00:00:00)
 */
export function getPostIdsByDate(date, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const db = getDb()
  const targetChannel = channel ? channel.toLowerCase().trim() : null

  const rows = targetChannel
    ? db.prepare(`
        SELECT id, channel, datetime, date, title, is_ad, created_at
        FROM posts
        WHERE channel = ? AND date = ?
        ORDER BY id ASC
      `).all(targetChannel, date)
    : db.prepare(`
        SELECT id, channel, datetime, date, title, is_ad, created_at
        FROM posts
        WHERE date = ?
        ORDER BY id ASC
      `).all(date)

  return rows.map(rowToPost)
}

/**
 * Get the first post ID for a specific date (for pagination)
 */
export function getFirstPostIdByDate(date, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const posts = getPostIdsByDate(date, channel, tz)
  return posts[0]?.id
}

/**
 * Get available dates for pagination (returns array of dates with posts)
 */
export function getAvailableDates(days = 30, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const dates = getDatesWithPosts(days, channel, tz)
  return dates.map(d => d.date)
}

/**
 * Get previous and next date relative to a given date
 */
export function getAdjacentDates(currentDate, days = 30, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const dates = getAvailableDates(days, channel, tz)
  const currentIndex = dates.indexOf(currentDate)

  if (currentIndex === -1) {
    return {
      prevDate: null,
      nextDate: null,
      currentIndex: -1,
      totalDates: dates.length,
    }
  }

  return {
    prevDate: currentIndex > 0 ? dates[currentIndex - 1] : null,
    nextDate: currentIndex < dates.length - 1 ? dates[currentIndex + 1] : null,
    currentIndex,
    totalDates: dates.length,
  }
}

/**
 * Get total post count
 */
export function getTotalPostCount(channel = '') {
  const db = getDb()
  if (!channel) {
    return Number(db.prepare('SELECT COUNT(*) AS cnt FROM posts').get()?.cnt || 0)
  }
  const targetChannel = channel.toLowerCase().trim()
  return Number(db.prepare('SELECT COUNT(*) AS cnt FROM posts WHERE channel = ?').get(targetChannel)?.cnt || 0)
}

export default {
  savePost,
  savePosts,
  queueAdClassification,
  getDatesWithPosts,
  getDatesByMonth,
  getPostsBetween,
  getPostIdsByDate,
  getFirstPostIdByDate,
  getAvailableDates,
  getAdjacentDates,
  getTotalPostCount,
  recordChannelVisit,
  getRecentChannels,
  getVisitedChannels,
  resolveSqlitePath,
  closeDb,
}
