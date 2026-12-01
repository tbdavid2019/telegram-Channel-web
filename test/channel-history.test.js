import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telegram-reader-history-'))
process.env.DB_PATH = path.join(testDataDir, 'posts.sqlite')
const { getRecentChannels, recordChannelVisit, resolveSqlitePath, closeDb } = await import('../src/lib/db/index.js?history-test')

test('records public channel visits and ranks the top ten', async () => {
  await recordChannelVisit({ handle: 'oliservice', title: 'Oli Service' })
  await recordChannelVisit({ handle: 'oliservice', title: 'Oli Service' })
  await recordChannelVisit({ handle: 'telegramnews', title: 'Telegram News' })
  await recordChannelVisit({ handle: 'not valid', title: 'Ignored' })

  const recent = await getRecentChannels()
  assert.deepEqual(recent.map(channel => [channel.handle, channel.count]), [
    ['oliservice', 2],
    ['telegramnews', 1],
  ])
})

test('limits the result to ten channels', async () => {
  for (let index = 0; index < 12; index += 1) {
    await recordChannelVisit({ handle: `channel${index}`, title: `Channel ${index}` })
  }

  assert.equal((await getRecentChannels()).length, 10)
})

test('expires visits older than seven days', async () => {
  const { sqlitePath } = resolveSqlitePath()
  await closeDb()
  const rawDb = new DatabaseSync(sqlitePath)
  const expiredTs = Date.now() - (1000 * 60 * 60 * 24 * 8)
  const expiredBucket = Math.floor(expiredTs / (1000 * 60 * 60)) * (1000 * 60 * 60)
  rawDb.prepare(`
    INSERT INTO channel_history (handle, title, avatar, description, hourly_visits, rolling_count, total_visits, last_visited_at)
    VALUES (?, ?, '', '', ?, 1, 1, ?)
  `).run('expiredchannel', 'Expired Channel', JSON.stringify({ [expiredBucket]: 1 }), expiredTs)
  rawDb.close()

  const recent = await getRecentChannels()
  assert.equal(recent.some(channel => channel.handle === 'expiredchannel'), false)
})

test('guarantees pinned oliservice slot in getRecentChannels even if overwhelmed by other channels', async () => {
  await recordChannelVisit({ handle: 'oliservice', title: 'Oli Service' })
  for (let index = 0; index < 15; index += 1) {
    await recordChannelVisit({ handle: `heavy_traffic_${index}`, title: `Heavy ${index}` })
    await recordChannelVisit({ handle: `heavy_traffic_${index}`, title: `Heavy ${index}` })
    await recordChannelVisit({ handle: `heavy_traffic_${index}`, title: `Heavy ${index}` })
  }

  const channels = await getRecentChannels(10, { pinHandle: 'oliservice' })
  assert.equal(channels.length, 10)
  assert.equal(channels[0].handle, 'oliservice', 'oliservice must hold the #1 golden seat in leaderboard')
})

test('accurately records and tracks visit counts exceeding 50,000 without capping', async () => {
  const { sqlitePath } = resolveSqlitePath()
  await closeDb()
  const rawDb = new DatabaseSync(sqlitePath)
  const now = Date.now()
  const hourBucket = Math.floor(now / (1000 * 60 * 60)) * (1000 * 60 * 60)

  rawDb.prepare(`
    INSERT INTO channel_history (handle, title, avatar, description, hourly_visits, rolling_count, total_visits, last_visited_at)
    VALUES (?, ?, '', '', ?, 75000, 75000, ?)
  `).run('massive_traffic_channel', 'Massive Traffic Channel', JSON.stringify({ [hourBucket]: 75000 }), now)
  rawDb.close()

  // Add one more visit to prove incremental updates beyond 50,000 work
  await recordChannelVisit({ handle: 'massive_traffic_channel', title: 'Massive Traffic Channel' })

  const recent = await getRecentChannels(10)
  const target = recent.find(c => c.handle === 'massive_traffic_channel')
  assert.ok(target, 'massive_traffic_channel should be present in recent channels')
  assert.equal(target.count, 75001, 'visit count must accurately exceed 50,000 without artificial truncation')
})
