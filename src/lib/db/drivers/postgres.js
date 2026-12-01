import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import timezone from 'dayjs/plugin/timezone.js'
import {
  CHANNEL_HISTORY_TTL_MS,
  PRUNE_INTERVAL_MS,
  dbIsAdToBool,
  getDbLimits,
  getHourBucket,
  hydrateRecentChannelRow,
  isValidHistoryHandle,
  parsePositiveInt,
  rowToPost,
} from '../shared.js'

dayjs.extend(utc)
dayjs.extend(timezone)

/**
 * PostgreSQL database driver (`DB_DRIVER=postgres` or auto-selected when `DATABASE_URL` is set).
 * Uses pure-JS `pg` Pool, safe for multi-replica Docker/Node and Edge-compatible PostgreSQL proxies.
 */
export function createPostgresDriver({ poolOverride = null } = {}) {
  let pool = poolOverride
  let activeUrl = ''
  let poolInitPromise = null
  let lastGlobalPruneAt = 0
  let lastHistoryPruneAt = 0

  async function ensureSchema(pgPool) {
    await pgPool.query(`
      CREATE TABLE IF NOT EXISTS posts (
        channel TEXT NOT NULL,
        id BIGINT NOT NULL,
        datetime TEXT NOT NULL,
        date TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        is_ad SMALLINT,
        created_at TEXT NOT NULL,
        updated_at BIGINT NOT NULL DEFAULT 0,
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
        hourly_visits JSONB NOT NULL DEFAULT '{}'::jsonb,
        rolling_count INTEGER NOT NULL DEFAULT 0,
        total_visits BIGINT NOT NULL DEFAULT 0,
        last_visited_at BIGINT NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_channel_history_rank
        ON channel_history (rolling_count DESC, last_visited_at DESC);
    `)
  }

  async function getPool() {
    if (poolOverride) {
      if (!poolInitPromise) {
        poolInitPromise = ensureSchema(poolOverride).then(() => poolOverride).catch(err => {
          poolInitPromise = null
          throw err
        })
      }
      return poolInitPromise
    }

    const connectionString = process.env.DATABASE_URL || ''
    if (!connectionString) {
      throw new Error('DATABASE_URL is required when DB_DRIVER=postgres.')
    }

    if (pool && activeUrl === connectionString && poolInitPromise) {
      return poolInitPromise
    }

    if (pool && activeUrl !== connectionString) {
      const oldPool = pool
      pool = null
      poolInitPromise = null
      activeUrl = ''
      try { await oldPool.end() } catch {}
    }

    if (!poolInitPromise || activeUrl !== connectionString) {
      activeUrl = connectionString
      poolInitPromise = (async () => {
        const pgModule = await import('pg')
        const Pool = pgModule.Pool || pgModule.default?.Pool
        const useSsl = process.env.PG_SSL === 'true' || /sslmode=require/i.test(connectionString)

        const newPool = new Pool({
          connectionString,
          max: parsePositiveInt(process.env.PG_POOL_MAX, 10),
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis: 5000,
          ...(useSsl ? { ssl: { rejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED !== 'false' } } : {}),
        })

        try {
          await ensureSchema(newPool)
          pool = newPool
          return newPool
        } catch (err) {
          pool = null
          activeUrl = ''
          poolInitPromise = null
          try { await newPool.end() } catch {}
          throw err
        }
      })()
    }

    return poolInitPromise
  }

  async function prunePostsCapacity(client, touchedChannels) {
    const { maxPostsPerChannel, maxTotalPosts } = getDbLimits()

    if (maxPostsPerChannel > 0 && touchedChannels.size > 0) {
      for (const ch of touchedChannels) {
        const countRes = await client.query('SELECT COUNT(*)::int AS cnt FROM posts WHERE channel = $1', [ch])
        if ((countRes.rows[0]?.cnt || 0) > maxPostsPerChannel) {
          await client.query(`
            DELETE FROM posts
            WHERE channel = $1
              AND id NOT IN (
                SELECT id FROM posts WHERE channel = $1 ORDER BY id DESC LIMIT $2
              )
          `, [ch, maxPostsPerChannel])
        }
      }
    }

    const now = Date.now()
    if (maxTotalPosts > 0 && now - lastGlobalPruneAt >= PRUNE_INTERVAL_MS) {
      lastGlobalPruneAt = now
      const totalRes = await client.query('SELECT COUNT(*)::int AS cnt FROM posts')
      const total = totalRes.rows[0]?.cnt || 0
      if (total > maxTotalPosts) {
        const target = Math.floor(maxTotalPosts * 0.9)
        const excess = total - target
        if (excess > 0) {
          await client.query(`
            DELETE FROM posts
            WHERE (channel, id) IN (
              SELECT channel, id FROM posts ORDER BY updated_at ASC, id ASC LIMIT $1
            )
          `, [excess])
        }
      }
    }
  }

  async function pruneChannelHistoryTable(pgPool, now = Date.now()) {
    const cutoff = now - CHANNEL_HISTORY_TTL_MS
    const { maxHistoryChannels } = getDbLimits()

    await pgPool.query('DELETE FROM channel_history WHERE last_visited_at < $1 OR rolling_count <= 0', [cutoff])

    const totalRes = await pgPool.query('SELECT COUNT(*)::int AS cnt FROM channel_history')
    if ((totalRes.rows[0]?.cnt || 0) > maxHistoryChannels) {
      await pgPool.query(`
        DELETE FROM channel_history
        WHERE handle NOT IN (
          SELECT handle FROM channel_history
          ORDER BY rolling_count DESC, last_visited_at DESC
          LIMIT $1
        )
      `, [maxHistoryChannels])
    }
  }

  return {
    name: 'postgres',

    async getExistingAdMap(pairs) {
      const result = new Map()
      if (pairs.length === 0) return result

      const pgPool = await getPool()
      const byChannel = new Map()
      for (const { channel, id } of pairs) {
        let list = byChannel.get(channel)
        if (!list) {
          list = []
          byChannel.set(channel, list)
        }
        list.push(id)
      }

      for (const [channel, ids] of byChannel) {
        const res = await pgPool.query(
          'SELECT id, is_ad FROM posts WHERE channel = $1 AND id = ANY($2::bigint[])',
          [channel, ids],
        )
        for (const row of res.rows) {
          result.set(`${channel}:${Number(row.id)}`, dbIsAdToBool(row.is_ad))
        }
      }
      return result
    },

    async applyPostWrites(writes, touchedChannels) {
      if (writes.length === 0) return
      const pgPool = await getPool()
      const client = await pgPool.connect()
      try {
        await client.query('BEGIN')
        for (const op of writes) {
          if (op.mode === 'insert') {
            await client.query(`
              INSERT INTO posts (channel, id, datetime, date, title, is_ad, created_at, updated_at)
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
              ON CONFLICT (channel, id) DO UPDATE SET
                is_ad = COALESCE(EXCLUDED.is_ad, posts.is_ad),
                updated_at = EXCLUDED.updated_at
            `, [op.channel, op.id, op.datetime, op.date, op.title, op.isAdDb, op.createdAt, op.updatedAt])
          } else {
            await client.query(
              'UPDATE posts SET is_ad = $1, updated_at = $2 WHERE channel = $3 AND id = $4',
              [op.isAdDb, op.updatedAt, op.channel, op.id],
            )
          }
        }
        await prunePostsCapacity(client, touchedChannels)
        await client.query('COMMIT')
      } catch (err) {
        try { await client.query('ROLLBACK') } catch {}
        console.error('Error writing posts to PostgreSQL:', err)
      } finally {
        client.release()
      }
    },

    async updatePostAdStatuses(updates) {
      if (updates.length === 0) return
      const pgPool = await getPool()
      const client = await pgPool.connect()
      const nowMs = Date.now()
      try {
        await client.query('BEGIN')
        for (const res of updates) {
          await client.query(
            'UPDATE posts SET is_ad = $1, updated_at = $2 WHERE channel = $3 AND id = $4',
            [res.isAdDb, nowMs, res.channel, res.id],
          )
        }
        await client.query('COMMIT')
      } catch (err) {
        try { await client.query('ROLLBACK') } catch {}
        console.warn('[AdDetector] PostgreSQL update error:', err.message)
      } finally {
        client.release()
      }
    },

    async recordChannelVisit({ handle, title = '', avatar = '', description = '' }) {
      const pgPool = await getPool()
      const now = Date.now()
      const cutoff = now - CHANNEL_HISTORY_TTL_MS
      const currentBucket = String(getHourBucket(now))
      const safeTitle = String(title || '').slice(0, 200)
      const safeAvatar = String(avatar || '').slice(0, 1000)
      const safeDescription = String(description || '').slice(0, 500)

      // Single atomic upsert prunes expired >7d buckets, recalculates rolling_count, and avoids lost updates
      await pgPool.query(`
        INSERT INTO channel_history (handle, title, avatar, description, hourly_visits, rolling_count, total_visits, last_visited_at)
        VALUES ($1, $2, $3, $4, jsonb_build_object($5::text, 1), 1, 1, $6)
        ON CONFLICT (handle) DO UPDATE SET
          title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE channel_history.title END,
          avatar = CASE WHEN EXCLUDED.avatar <> '' THEN EXCLUDED.avatar ELSE channel_history.avatar END,
          description = CASE WHEN EXCLUDED.description <> '' THEN EXCLUDED.description ELSE channel_history.description END,
          hourly_visits = (
            SELECT COALESCE(jsonb_object_agg(kv.k, kv.v::int), '{}'::jsonb)
            FROM jsonb_each_text(
              jsonb_set(
                channel_history.hourly_visits,
                ARRAY[$5::text],
                to_jsonb(COALESCE((channel_history.hourly_visits ->> $5::text)::int, 0) + 1),
                true
              )
            ) AS kv(k, v)
            WHERE kv.k ~ '^[0-9]+$' AND kv.k::bigint >= $7::bigint AND kv.v::int > 0
          ),
          rolling_count = (
            SELECT COALESCE(SUM(kv.v::int), 0)::int
            FROM jsonb_each_text(
              jsonb_set(
                channel_history.hourly_visits,
                ARRAY[$5::text],
                to_jsonb(COALESCE((channel_history.hourly_visits ->> $5::text)::int, 0) + 1),
                true
              )
            ) AS kv(k, v)
            WHERE kv.k ~ '^[0-9]+$' AND kv.k::bigint >= $7::bigint AND kv.v::int > 0
          ),
          total_visits = channel_history.total_visits + 1,
          last_visited_at = GREATEST(channel_history.last_visited_at, EXCLUDED.last_visited_at)
      `, [
        handle,
        safeTitle,
        safeAvatar,
        safeDescription,
        currentBucket,
        now,
        cutoff,
      ])

      if (now - lastHistoryPruneAt >= PRUNE_INTERVAL_MS) {
        lastHistoryPruneAt = now
        await pruneChannelHistoryTable(pgPool, now)
      }
    },

    async getRecentChannels(limit = 10, { pinHandle = '' } = {}) {
      const pgPool = await getPool()
      const now = Date.now()
      const cutoff = now - CHANNEL_HISTORY_TTL_MS
      const fetchLimit = Math.max(limit * 4, 50)

      const res = await pgPool.query(`
        SELECT handle, title, avatar, description, hourly_visits, rolling_count, total_visits, last_visited_at
        FROM channel_history
        WHERE last_visited_at >= $1 AND rolling_count > 0
        ORDER BY rolling_count DESC, last_visited_at DESC
        LIMIT $2
      `, [cutoff, fetchLimit])

      const resultMap = new Map()
      for (const row of res.rows) {
        const hydrated = hydrateRecentChannelRow(row, now)
        if (hydrated) {
          resultMap.set(hydrated.handle.toLowerCase(), hydrated)
        }
      }

      const normalizedPin = pinHandle ? pinHandle.toLowerCase() : ''
      if (normalizedPin && !resultMap.has(normalizedPin)) {
        const pinRes = await pgPool.query(`
          SELECT handle, title, avatar, description, hourly_visits, rolling_count, total_visits, last_visited_at
          FROM channel_history
          WHERE handle = $1 AND last_visited_at >= $2
        `, [normalizedPin, cutoff])
        if (pinRes.rows[0]) {
          const hydratedPin = hydrateRecentChannelRow(pinRes.rows[0], now)
          if (hydratedPin) resultMap.set(normalizedPin, hydratedPin)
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
      const pgPool = await getPool()
      const res = await pgPool.query(`
        SELECT handle, title, avatar, description, last_visited_at
        FROM channel_history
        ORDER BY last_visited_at DESC
        LIMIT 500
      `)
      return res.rows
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

      const pgPool = await getPool()
      const targetChannel = channel ? channel.toLowerCase().trim() : null
      const todayStart = dayjs().tz(tz).startOf('day')
      const cutoffStr = todayStart.subtract(numDays - 1, 'day').format('YYYY-MM-DD')
      const tomorrowStr = todayStart.add(1, 'day').format('YYYY-MM-DD')

      const res = targetChannel
        ? await pgPool.query(`
            SELECT date, COUNT(*)::int AS count
            FROM posts
            WHERE channel = $1 AND date >= $2 AND date < $3
            GROUP BY date
            ORDER BY date DESC
          `, [targetChannel, cutoffStr, tomorrowStr])
        : await pgPool.query(`
            SELECT date, COUNT(*)::int AS count
            FROM posts
            WHERE date >= $1 AND date < $2
            GROUP BY date
            ORDER BY date DESC
          `, [cutoffStr, tomorrowStr])

      return res.rows.map(r => ({ date: r.date, count: Number(r.count) }))
    },

    async getDatesByMonth(yearMonth, channel = '') {
      const pgPool = await getPool()
      const targetChannel = channel ? channel.toLowerCase().trim() : null
      const likePattern = `${yearMonth}%`

      const res = targetChannel
        ? await pgPool.query(`
            SELECT date, COUNT(*)::int AS count
            FROM posts
            WHERE channel = $1 AND date LIKE $2
            GROUP BY date
            ORDER BY date ASC
          `, [targetChannel, likePattern])
        : await pgPool.query(`
            SELECT date, COUNT(*)::int AS count
            FROM posts
            WHERE date LIKE $1
            GROUP BY date
            ORDER BY date ASC
          `, [likePattern])

      return res.rows.map(r => ({ date: r.date, count: Number(r.count) }))
    },

    async getPostsBetween(startDate, endDate, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
      const pgPool = await getPool()
      const targetChannel = channel ? channel.toLowerCase().trim() : null
      const startMs = dayjs.tz(startDate, tz).startOf('day').valueOf()
      const endMs = dayjs.tz(endDate, tz).add(1, 'day').startOf('day').valueOf()

      const minDate = dayjs(startDate).subtract(1, 'day').format('YYYY-MM-DD')
      const maxDate = dayjs(endDate).add(1, 'day').format('YYYY-MM-DD')

      const res = targetChannel
        ? await pgPool.query(`
            SELECT id, channel, datetime, date, title, is_ad, created_at
            FROM posts
            WHERE channel = $1 AND date >= $2 AND date <= $3
            ORDER BY id ASC
          `, [targetChannel, minDate, maxDate])
        : await pgPool.query(`
            SELECT id, channel, datetime, date, title, is_ad, created_at
            FROM posts
            WHERE date >= $1 AND date <= $2
            ORDER BY id ASC
          `, [minDate, maxDate])

      const results = []
      for (const row of res.rows) {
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
      const pgPool = await getPool()
      const targetChannel = channel ? channel.toLowerCase().trim() : null
      const res = targetChannel
        ? await pgPool.query(`
            SELECT id, channel, datetime, date, title, is_ad, created_at
            FROM posts
            WHERE channel = $1 AND date = $2
            ORDER BY id ASC
          `, [targetChannel, date])
        : await pgPool.query(`
            SELECT id, channel, datetime, date, title, is_ad, created_at
            FROM posts
            WHERE date = $1
            ORDER BY id ASC
          `, [date])

      return res.rows.map(rowToPost)
    },

    async getTotalPostCount(channel = '') {
      const pgPool = await getPool()
      if (!channel) {
        const res = await pgPool.query('SELECT COUNT(*)::int AS cnt FROM posts')
        return Number(res.rows[0]?.cnt || 0)
      }
      const targetChannel = channel.toLowerCase().trim()
      const res = await pgPool.query('SELECT COUNT(*)::int AS cnt FROM posts WHERE channel = $1', [targetChannel])
      return Number(res.rows[0]?.cnt || 0)
    },

    async close() {
      if (pool && !poolOverride) {
        const oldPool = pool
        pool = null
        activeUrl = ''
        poolInitPromise = null
        try { await oldPool.end() } catch {}
      }
    },
  }
}
