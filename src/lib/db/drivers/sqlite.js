import path from 'path'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import timezone from 'dayjs/plugin/timezone.js'
import { fastHeuristicCheck } from '../../ad-detector.js'
import {
  CHANNEL_HISTORY_TTL_MS,
  DEFAULT_MAX_JSON_MIGRATION_BYTES,
  PRUNE_INTERVAL_MS,
  computeNextChannelVisitState,
  dbIsAdToBool,
  extractLocalDate,
  getDbLimits,
  hydrateRecentChannelRow,
  isValidChannelName,
  isValidHistoryHandle,
  normalizeHistoryEntry,
  parsePositiveInt,
  resolveSqlitePath,
  rowToPost,
} from '../shared.js'

dayjs.extend(utc)
dayjs.extend(timezone)

/**
 * SQLite database driver (`DB_DRIVER=sqlite`, default).
 * Lazily imports `node:sqlite` and `node:fs` so non-Node runtimes using other drivers never fail to bundle.
 */
export function createSqliteDriver() {
  let dbInstance = null
  let activeDbPath = ''
  let lastGlobalPruneAt = 0
  let lastHistoryPruneAt = 0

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

  function migrateLegacyJsonIfNeeded(db, fs, legacyJsonPath) {
    if (!legacyJsonPath || !fs.existsSync(legacyJsonPath)) return

    const metaRow = db.prepare('SELECT value FROM db_meta WHERE key = ?').get('legacy_json_migrated')
    if (metaRow) return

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

  async function getDb() {
    const { sqlitePath, legacyJsonPath } = resolveSqlitePath()
    if (dbInstance && activeDbPath === sqlitePath) {
      return dbInstance
    }

    if (dbInstance && activeDbPath !== sqlitePath) {
      try { dbInstance.close() } catch {}
      dbInstance = null
      activeDbPath = ''
    }

    const [{ DatabaseSync }, fsModule] = await Promise.all([
      import('node:sqlite'),
      import('node:fs'),
    ])
    const fs = fsModule.default || fsModule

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
    migrateLegacyJsonIfNeeded(db, fs, legacyJsonPath)

    dbInstance = db
    activeDbPath = sqlitePath
    return dbInstance
  }

  function prunePostsCapacity(db, touchedChannels) {
    const { maxPostsPerChannel, maxTotalPosts } = getDbLimits()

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

  return {
    name: 'sqlite',

    async getExistingAdMap(pairs) {
      const db = await getDb()
      const stmt = db.prepare('SELECT is_ad FROM posts WHERE channel = ? AND id = ?')
      const result = new Map()
      for (const { channel, id } of pairs) {
        const row = stmt.get(channel, id)
        if (row) {
          result.set(`${channel}:${id}`, dbIsAdToBool(row.is_ad))
        }
      }
      return result
    },

    async applyPostWrites(writes, touchedChannels) {
      if (writes.length === 0) return
      const db = await getDb()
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
    },

    async updatePostAdStatuses(updates) {
      if (!dbInstance || updates.length === 0) return
      const nowMs = Date.now()
      const updateStmt = dbInstance.prepare('UPDATE posts SET is_ad = ?, updated_at = ? WHERE channel = ? AND id = ?')
      dbInstance.exec('BEGIN IMMEDIATE')
      try {
        for (const res of updates) {
          updateStmt.run(res.isAdDb, nowMs, res.channel, res.id)
        }
        dbInstance.exec('COMMIT')
      } catch (err) {
        try { dbInstance.exec('ROLLBACK') } catch {}
        console.warn('[AdDetector] SQLite update error:', err.message)
      }
    },

    async recordChannelVisit(params) {
      const db = await getDb()
      const now = Date.now()
      const existing = db.prepare(`
        SELECT handle, title, avatar, description, hourly_visits, rolling_count, total_visits, last_visited_at
        FROM channel_history
        WHERE handle = ?
      `).get(params.handle)

      const next = computeNextChannelVisitState(existing, params, now)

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
        next.handle,
        next.title,
        next.avatar,
        next.description,
        JSON.stringify(next.hourlyVisits),
        next.rollingCount,
        next.totalVisits,
        next.lastVisitedAt,
      )

      if (now - lastHistoryPruneAt >= PRUNE_INTERVAL_MS) {
        lastHistoryPruneAt = now
        pruneChannelHistoryTable(db, now)
      }
    },

    async getRecentChannels(limit = 10, { pinHandle = '' } = {}) {
      const db = await getDb()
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
        return pinnedItem
          ? [pinnedItem, ...others.slice(0, Math.max(0, limit - 1))]
          : others.slice(0, Math.max(0, limit))
      }

      return result.slice(0, Math.max(0, limit))
    },

    async getVisitedChannels() {
      const db = await getDb()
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
    },

    async getDatesWithPosts(days = 30, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
      const numDays = Number(days)
      if (!Number.isFinite(numDays) || numDays <= 0) return []

      const db = await getDb()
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
    },

    async getDatesByMonth(yearMonth, channel = '') {
      const db = await getDb()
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
    },

    async getPostsBetween(startDate, endDate, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
      const db = await getDb()
      const targetChannel = channel ? channel.toLowerCase().trim() : null
      const startMs = dayjs.tz(startDate, tz).startOf('day').valueOf()
      const endMs = dayjs.tz(endDate, tz).add(1, 'day').startOf('day').valueOf()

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
          if (row.date >= startDate && row.date <= endDate) results.push(rowToPost(row))
          continue
        }
        const postMs = new Date(row.datetime).getTime()
        if (postMs >= startMs && postMs < endMs) results.push(rowToPost(row))
      }
      return results
    },

    async getPostIdsByDate(date, channel = '') {
      const db = await getDb()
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
    },

    async getTotalPostCount(channel = '') {
      const db = await getDb()
      if (!channel) {
        return Number(db.prepare('SELECT COUNT(*) AS cnt FROM posts').get()?.cnt || 0)
      }
      const targetChannel = channel.toLowerCase().trim()
      return Number(db.prepare('SELECT COUNT(*) AS cnt FROM posts WHERE channel = ?').get(targetChannel)?.cnt || 0)
    },

    async close() {
      if (dbInstance) {
        try { dbInstance.close() } catch {}
        dbInstance = null
        activeDbPath = ''
      }
    },
  }
}
