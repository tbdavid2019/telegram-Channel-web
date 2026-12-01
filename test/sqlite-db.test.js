import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'telegram-reader-sqlite-'))

test('resolveSqlitePath maps legacy .json DB_PATH to .sqlite cleanly', async () => {
  process.env.DB_PATH = path.join(testRoot, 'legacy', 'posts.json')
  const { resolveSqlitePath } = await import('../src/lib/db/index.js?resolve-test')
  const resolved = resolveSqlitePath()
  assert.equal(resolved.sqlitePath, path.join(testRoot, 'legacy', 'posts.sqlite'))
  assert.equal(resolved.legacyJsonPath, path.join(testRoot, 'legacy', 'posts.json'))
})

test('SQLite database uses WAL mode and enforces ANYCHANNEL=true per-channel and global caps', async () => {
  const dir = path.join(testRoot, 'caps')
  fs.mkdirSync(dir, { recursive: true })
  process.env.DB_DRIVER = 'sqlite'
  process.env.DB_PATH = path.join(dir, 'posts.sqlite')
  process.env.ANYCHANNEL = 'true'
  process.env.MAX_POSTS_PER_CHANNEL = '3'
  process.env.MAX_TOTAL_POSTS = '10'
  process.env.AD_DETECTION_DISABLED = 'true'

  const db = await import(`../src/lib/db/index.js?caps-${Date.now()}`)

  await db.savePosts([
    { id: 1, datetime: '2026-10-01T10:00:00Z', title: 'p1' },
    { id: 2, datetime: '2026-10-02T10:00:00Z', title: 'p2' },
    { id: 3, datetime: '2026-10-03T10:00:00Z', title: 'p3' },
    { id: 4, datetime: '2026-10-04T10:00:00Z', title: 'p4' },
    { id: 5, datetime: '2026-10-05T10:00:00Z', title: 'p5' },
  ], 'chan_alpha')

  assert.equal(await db.getTotalPostCount('chan_alpha'), 3, 'Per-channel cap should retain newest 3 posts')
  const kept = await db.getPostsBetween('2026-10-01', '2026-10-06', 'chan_alpha')
  assert.deepEqual(kept.map(p => p.id), [3, 4, 5])

  // Verify WAL mode is active
  await db.closeDb()
  const raw = new DatabaseSync(process.env.DB_PATH)
  const modeRow = raw.prepare('PRAGMA journal_mode').get()
  assert.equal(modeRow.journal_mode, 'wal')
  raw.close()
})

test('DB_PUBLIC_POST_WRITE=false blocks arbitrary channel post writes while preserving primary channel', async () => {
  const dir = path.join(testRoot, 'public-write')
  fs.mkdirSync(dir, { recursive: true })
  process.env.DB_DRIVER = 'sqlite'
  process.env.DB_PATH = path.join(dir, 'posts.sqlite')
  process.env.ANYCHANNEL = 'true'
  process.env.CHANNEL = 'oliservice'
  process.env.DB_PUBLIC_POST_WRITE = 'false'
  process.env.AD_DETECTION_DISABLED = 'true'

  const db = await import(`../src/lib/db/index.js?pubwrite-${Date.now()}`)

  await db.savePosts([{ id: 10, datetime: '2026-10-10T10:00:00Z', title: 'Random channel post' }], 'random_chan')
  await db.savePosts([{ id: 20, datetime: '2026-10-10T10:00:00Z', title: 'Primary channel post' }], 'oliservice')

  assert.equal(await db.getTotalPostCount('random_chan'), 0, 'Arbitrary channel post must not be persisted when DB_PUBLIC_POST_WRITE=false')
  assert.equal(await db.getTotalPostCount('oliservice'), 1, 'Primary channel post should still be persisted')

  await db.closeDb()
  delete process.env.DB_PUBLIC_POST_WRITE
})

test('oversized legacy posts.json is safely skipped during startup migration without crashing', async () => {
  const dir = path.join(testRoot, 'oversized')
  fs.mkdirSync(dir, { recursive: true })
  const legacyJsonPath = path.join(dir, 'posts.json')
  fs.writeFileSync(legacyJsonPath, JSON.stringify({
    posts: [{ id: 1, channel: 'big', datetime: '2026-10-01T00:00:00Z', date: '2026-10-01' }],
    channelHistory: [],
  }), 'utf-8')

  process.env.DB_DRIVER = 'sqlite'
  process.env.DB_PATH = legacyJsonPath
  process.env.MAX_JSON_MIGRATION_BYTES = '10' // Force oversized skip threshold
  process.env.AD_DETECTION_DISABLED = 'true'

  const db = await import(`../src/lib/db/index.js?oversized-${Date.now()}`)
  assert.equal(await db.getTotalPostCount(), 0, 'Oversized legacy JSON should be safely skipped')

  await db.closeDb()
  const raw = new DatabaseSync(path.join(dir, 'posts.sqlite'))
  const meta = raw.prepare('SELECT value FROM db_meta WHERE key = ?').get('legacy_json_migrated')
  assert.equal(meta?.value, 'skipped_oversized')
  raw.close()

  delete process.env.MAX_JSON_MIGRATION_BYTES
})
