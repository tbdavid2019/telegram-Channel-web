import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveDbDriver } from '../src/lib/db/shared.js'
import { createMemoryDriver } from '../src/lib/db/drivers/memory.js'
import { createNoneDriver } from '../src/lib/db/drivers/none.js'
import { createPostgresDriver } from '../src/lib/db/drivers/postgres.js'

test('resolveDbDriver detects sqlite, postgres, memory, none and throws on invalid driver', () => {
  const savedDriver = process.env.DB_DRIVER
  const savedUrl = process.env.DATABASE_URL
  const savedPath = process.env.DB_PATH

  try {
    delete process.env.DB_DRIVER
    delete process.env.DATABASE_URL
    delete process.env.DB_PATH
    assert.equal(resolveDbDriver(), 'sqlite')

    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/tg'
    assert.equal(resolveDbDriver(), 'postgres')

    process.env.DB_DRIVER = 'memory'
    assert.equal(resolveDbDriver(), 'memory')

    process.env.DB_DRIVER = 'none'
    assert.equal(resolveDbDriver(), 'none')

    delete process.env.DB_DRIVER
    delete process.env.DATABASE_URL
    process.env.DB_PATH = ':memory:'
    assert.equal(resolveDbDriver(), 'memory')

    process.env.DB_DRIVER = 'invalid_backend'
    assert.throws(() => resolveDbDriver(), /Unsupported DB_DRIVER/)
  } finally {
    if (savedDriver === undefined) delete process.env.DB_DRIVER
    else process.env.DB_DRIVER = savedDriver
    if (savedUrl === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = savedUrl
    if (savedPath === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = savedPath
  }
})

test('memory driver stores posts, enforces caps, and tracks channel visits without disk I/O', async () => {
  const savedMaxPer = process.env.MAX_POSTS_PER_CHANNEL
  process.env.MAX_POSTS_PER_CHANNEL = '2'

  try {
    const driver = createMemoryDriver()
    const touched = new Set(['memchan'])
    await driver.applyPostWrites([
      { mode: 'insert', channel: 'memchan', id: 1, datetime: '2026-10-01T10:00:00Z', date: '2026-10-01', title: '1', isAdDb: 0, createdAt: '2026-10-01T10:00:00Z', updatedAt: 1 },
      { mode: 'insert', channel: 'memchan', id: 2, datetime: '2026-10-02T10:00:00Z', date: '2026-10-02', title: '2', isAdDb: 0, createdAt: '2026-10-02T10:00:00Z', updatedAt: 2 },
      { mode: 'insert', channel: 'memchan', id: 3, datetime: '2026-10-03T10:00:00Z', date: '2026-10-03', title: '3', isAdDb: 1, createdAt: '2026-10-03T10:00:00Z', updatedAt: 3 },
    ], touched)

    assert.equal(await driver.getTotalPostCount('memchan'), 2)
    const dates = await driver.getDatesByMonth('2026-10', 'memchan')
    assert.deepEqual(dates, [
      { date: '2026-10-02', count: 1 },
      { date: '2026-10-03', count: 1 },
    ])

    await driver.recordChannelVisit({ handle: 'memchan', title: 'Memory Channel' })
    await driver.recordChannelVisit({ handle: 'memchan', title: 'Memory Channel' })
    const recent = await driver.getRecentChannels(5)
    assert.equal(recent.length, 1)
    assert.equal(recent[0].count, 2)
    await driver.close()
  } finally {
    if (savedMaxPer === undefined) delete process.env.MAX_POSTS_PER_CHANNEL
    else process.env.MAX_POSTS_PER_CHANNEL = savedMaxPer
  }
})

test('none driver performs stateless no-op reads and writes', async () => {
  const driver = createNoneDriver()
  await driver.applyPostWrites([
    { mode: 'insert', channel: 'test', id: 1, datetime: '2026-10-01T00:00:00Z', date: '2026-10-01', title: 'x', isAdDb: 0, createdAt: '2026-10-01T00:00:00Z', updatedAt: 1 },
  ], new Set(['test']))
  await driver.recordChannelVisit({ handle: 'test', title: 'Test' })

  assert.equal(await driver.getTotalPostCount(), 0)
  assert.deepEqual(await driver.getRecentChannels(), [])
  assert.deepEqual(await driver.getDatesByMonth('2026-10'), [])
})

test('postgres driver issues parameterized SQL schema, upserts, and queries through Pool', async () => {
  const executed = []
  const fakePosts = new Map()
  const fakeHistory = new Map()

  const handleQuery = async (sql, params = []) => {
    executed.push({ sql: sql.trim(), params })
    if (/CREATE TABLE IF NOT EXISTS/i.test(sql) || /^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql.trim())) {
      return { rows: [] }
    }
    if (/SELECT id, is_ad FROM posts WHERE channel = \$1 AND id = ANY/i.test(sql)) {
      const [ch, ids] = params
      const rows = ids
        .map(id => fakePosts.get(`${ch}:${id}`))
        .filter(Boolean)
      return { rows }
    }
    if (/INSERT INTO posts/i.test(sql)) {
      const [channel, id, datetime, date, title, isAd, createdAt, updatedAt] = params
      fakePosts.set(`${channel}:${id}`, { channel, id, datetime, date, title, is_ad: isAd, created_at: createdAt, updated_at: updatedAt })
      return { rows: [] }
    }
    if (/SELECT COUNT\(\*\)::int AS cnt FROM posts WHERE channel = \$1/i.test(sql)) {
      const [ch] = params
      let cnt = 0
      for (const row of fakePosts.values()) if (row.channel === ch) cnt += 1
      return { rows: [{ cnt }] }
    }
    if (/SELECT COUNT\(\*\)::int AS cnt FROM posts$/i.test(sql.trim())) {
      return { rows: [{ cnt: fakePosts.size }] }
    }
    if (/SELECT date, COUNT\(\*\)::int AS count\s+FROM posts\s+WHERE channel = \$1 AND date LIKE \$2/is.test(sql)) {
      const [ch, pat] = params
      const prefix = pat.replace(/%$/, '')
      const map = new Map()
      for (const row of fakePosts.values()) {
        if (row.channel === ch && row.date.startsWith(prefix)) {
          map.set(row.date, (map.get(row.date) || 0) + 1)
        }
      }
      return { rows: Array.from(map.entries()).map(([date, count]) => ({ date, count })) }
    }
    if (/SELECT .* FROM channel_history\s+WHERE handle = \$1/is.test(sql)) {
      const row = fakeHistory.get(params[0])
      return { rows: row ? [row] : [] }
    }
    if (/INSERT INTO channel_history/i.test(sql)) {
      const [handle, title, avatar, description, bucketKey, lastVisitedAt, cutoff] = params
      const existing = fakeHistory.get(handle)
      if (existing) {
        existing.title = title || existing.title
        existing.avatar = avatar || existing.avatar
        existing.description = description || existing.description
        existing.hourly_visits[bucketKey] = (existing.hourly_visits[bucketKey] || 0) + 1
        let rolling = 0
        for (const [k, v] of Object.entries(existing.hourly_visits)) {
          if (Number(k) < cutoff || v <= 0) delete existing.hourly_visits[k]
          else rolling += v
        }
        existing.rolling_count = rolling
        existing.total_visits += 1
        existing.last_visited_at = Math.max(existing.last_visited_at, lastVisitedAt)
      } else {
        fakeHistory.set(handle, {
          handle,
          title,
          avatar,
          description,
          hourly_visits: { [bucketKey]: 1 },
          rolling_count: 1,
          total_visits: 1,
          last_visited_at: lastVisitedAt,
        })
      }
      return { rows: [] }
    }
    if (/SELECT COUNT\(\*\)::int AS cnt FROM channel_history/i.test(sql)) {
      return { rows: [{ cnt: fakeHistory.size }] }
    }
    if (/SELECT .* FROM channel_history\s+WHERE last_visited_at >= \$1/is.test(sql)) {
      const [cutoff] = params
      return {
        rows: Array.from(fakeHistory.values()).filter(r => r.last_visited_at >= cutoff && r.rolling_count > 0),
      }
    }
    return { rows: [] }
  }

  const fakePool = {
    query: handleQuery,
    async connect() {
      return {
        query: handleQuery,
        release() {},
      }
    },
  }

  const driver = createPostgresDriver({ poolOverride: fakePool })

  await driver.applyPostWrites([
    { mode: 'insert', channel: 'pgchan', id: 10, datetime: '2026-10-12T10:00:00Z', date: '2026-10-12', title: 'PG Post', isAdDb: 0, createdAt: '2026-10-12T10:00:00Z', updatedAt: 100 },
  ], new Set(['pgchan']))

  const existing = await driver.getExistingAdMap([{ channel: 'pgchan', id: 10 }])
  assert.equal(existing.get('pgchan:10'), false)
  assert.equal(await driver.getTotalPostCount('pgchan'), 1)
  assert.deepEqual(await driver.getDatesByMonth('2026-10', 'pgchan'), [{ date: '2026-10-12', count: 1 }])

  await Promise.all([
    driver.recordChannelVisit({ handle: 'pgchan', title: 'PG Channel' }),
    driver.recordChannelVisit({ handle: 'pgchan', title: 'PG Channel' }),
  ])
  const recent = await driver.getRecentChannels(5)
  assert.equal(recent.length, 1)
  assert.equal(recent[0].handle, 'pgchan')
  assert.equal(recent[0].count, 2)
  assert.ok(executed.some(q => /CREATE TABLE IF NOT EXISTS posts/i.test(q.sql)), 'Schema initialization should run automatically')
})
