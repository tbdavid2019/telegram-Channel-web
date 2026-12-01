import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import timezone from 'dayjs/plugin/timezone.js'
import {
  CHANNEL_HISTORY_TTL_MS,
  getDbLimits,
  hydrateRecentChannelRow,
  computeNextChannelVisitState,
  dbIsAdToBool,
  rowToPost,
} from '../shared.js'

dayjs.extend(utc)
dayjs.extend(timezone)

/**
 * Pure JavaScript in-memory database driver (`DB_DRIVER=memory` or `DB_PATH=:memory:`).
 * Zero filesystem or native dependencies — compatible with Node, Edge, and test sandboxes.
 */
export function createMemoryDriver() {
  const postsByChannel = new Map() // channel -> Map<id, row>
  const historyMap = new Map() // handle -> row

  function prunePosts(touchedChannels) {
    const { maxPostsPerChannel, maxTotalPosts } = getDbLimits()

    if (maxPostsPerChannel > 0) {
      for (const ch of touchedChannels) {
        const map = postsByChannel.get(ch)
        if (!map || map.size <= maxPostsPerChannel) continue
        const sortedIds = Array.from(map.keys()).sort((a, b) => b - a)
        for (const id of sortedIds.slice(maxPostsPerChannel)) {
          map.delete(id)
        }
      }
    }

    if (maxTotalPosts > 0) {
      let total = 0
      for (const map of postsByChannel.values()) total += map.size
      if (total > maxTotalPosts) {
        const all = []
        for (const [ch, map] of postsByChannel) {
          for (const row of map.values()) {
            all.push({ ch, id: row.id, updated_at: row.updated_at })
          }
        }
        all.sort((a, b) => a.updated_at - b.updated_at || a.id - b.id)
        const target = Math.floor(maxTotalPosts * 0.9)
        const excess = total - target
        for (let i = 0; i < excess && i < all.length; i++) {
          postsByChannel.get(all[i].ch)?.delete(all[i].id)
        }
      }
    }
  }

  function pruneHistory(now) {
    const cutoff = now - CHANNEL_HISTORY_TTL_MS
    const { maxHistoryChannels } = getDbLimits()

    for (const [handle, row] of historyMap) {
      if (row.last_visited_at < cutoff || row.rolling_count <= 0) {
        historyMap.delete(handle)
      }
    }

    if (historyMap.size > maxHistoryChannels) {
      const sorted = Array.from(historyMap.values())
        .sort((a, b) => b.rolling_count - a.rolling_count || b.last_visited_at - a.last_visited_at)
      const keep = new Set(sorted.slice(0, maxHistoryChannels).map(r => r.handle))
      for (const handle of historyMap.keys()) {
        if (!keep.has(handle)) historyMap.delete(handle)
      }
    }
  }

  return {
    name: 'memory',

    async getExistingAdMap(pairs) {
      const result = new Map()
      for (const { channel, id } of pairs) {
        const row = postsByChannel.get(channel)?.get(id)
        if (row) {
          result.set(`${channel}:${id}`, dbIsAdToBool(row.is_ad))
        }
      }
      return result
    },

    async applyPostWrites(writes, touchedChannels) {
      for (const op of writes) {
        let chMap = postsByChannel.get(op.channel)
        if (!chMap) {
          chMap = new Map()
          postsByChannel.set(op.channel, chMap)
        }
        if (op.mode === 'insert') {
          chMap.set(op.id, {
            channel: op.channel,
            id: op.id,
            datetime: op.datetime,
            date: op.date,
            title: op.title,
            is_ad: op.isAdDb,
            created_at: op.createdAt,
            updated_at: op.updatedAt,
          })
        } else {
          const existing = chMap.get(op.id)
          if (existing) {
            existing.is_ad = op.isAdDb
            existing.updated_at = op.updatedAt
          }
        }
      }
      prunePosts(touchedChannels)
    },

    async updatePostAdStatuses(updates) {
      const nowMs = Date.now()
      for (const { channel, id, isAdDb } of updates) {
        const existing = postsByChannel.get(channel)?.get(id)
        if (existing) {
          existing.is_ad = isAdDb
          existing.updated_at = nowMs
        }
      }
    },

    async recordChannelVisit(params) {
      const now = Date.now()
      const existing = historyMap.get(params.handle)
      const next = computeNextChannelVisitState(existing, params, now)
      historyMap.set(params.handle, {
        handle: next.handle,
        title: next.title,
        avatar: next.avatar,
        description: next.description,
        hourly_visits: next.hourlyVisits,
        rolling_count: next.rollingCount,
        total_visits: next.totalVisits,
        last_visited_at: next.lastVisitedAt,
      })
      pruneHistory(now)
    },

    async getRecentChannels(limit = 10, { pinHandle = '' } = {}) {
      const now = Date.now()
      const cutoff = now - CHANNEL_HISTORY_TTL_MS
      const candidates = []
      for (const row of historyMap.values()) {
        if (row.last_visited_at < cutoff || row.rolling_count <= 0) continue
        const hydrated = hydrateRecentChannelRow(row, now)
        if (hydrated) candidates.push(hydrated)
      }
      candidates.sort((a, b) => b.count - a.count || b.lastVisitedAt - a.lastVisitedAt)

      const normPin = pinHandle ? pinHandle.toLowerCase() : ''
      if (normPin) {
        const pinned = candidates.find(c => c.handle.toLowerCase() === normPin)
        const others = candidates.filter(c => c.handle.toLowerCase() !== normPin)
        return pinned ? [pinned, ...others.slice(0, Math.max(0, limit - 1))] : others.slice(0, Math.max(0, limit))
      }
      return candidates.slice(0, Math.max(0, limit))
    },

    async getVisitedChannels() {
      return Array.from(historyMap.values())
        .sort((a, b) => b.last_visited_at - a.last_visited_at)
        .slice(0, 500)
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
      const targetChannel = channel ? channel.toLowerCase().trim() : null
      const todayStart = dayjs().tz(tz).startOf('day')
      const cutoffStr = todayStart.subtract(numDays - 1, 'day').format('YYYY-MM-DD')
      const tomorrowStr = todayStart.add(1, 'day').format('YYYY-MM-DD')

      const counts = new Map()
      const maps = targetChannel
        ? [postsByChannel.get(targetChannel)].filter(Boolean)
        : Array.from(postsByChannel.values())

      for (const map of maps) {
        for (const row of map.values()) {
          if (row.date >= cutoffStr && row.date < tomorrowStr) {
            counts.set(row.date, (counts.get(row.date) || 0) + 1)
          }
        }
      }

      return Array.from(counts.entries())
        .map(([date, count]) => ({ date, count }))
        .sort((a, b) => b.date.localeCompare(a.date))
    },

    async getDatesByMonth(yearMonth, channel = '') {
      const targetChannel = channel ? channel.toLowerCase().trim() : null
      const counts = new Map()
      const maps = targetChannel
        ? [postsByChannel.get(targetChannel)].filter(Boolean)
        : Array.from(postsByChannel.values())

      for (const map of maps) {
        for (const row of map.values()) {
          if (row.date && row.date.startsWith(yearMonth)) {
            counts.set(row.date, (counts.get(row.date) || 0) + 1)
          }
        }
      }

      return Array.from(counts.entries())
        .map(([date, count]) => ({ date, count }))
        .sort((a, b) => a.date.localeCompare(b.date))
    },

    async getPostsBetween(startDate, endDate, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
      const targetChannel = channel ? channel.toLowerCase().trim() : null
      const startMs = dayjs.tz(startDate, tz).startOf('day').valueOf()
      const endMs = dayjs.tz(endDate, tz).add(1, 'day').startOf('day').valueOf()

      const maps = targetChannel
        ? [postsByChannel.get(targetChannel)].filter(Boolean)
        : Array.from(postsByChannel.values())

      const results = []
      for (const map of maps) {
        for (const row of map.values()) {
          if (!row.datetime) {
            if (row.date >= startDate && row.date <= endDate) results.push(rowToPost(row))
            continue
          }
          const postMs = new Date(row.datetime).getTime()
          if (postMs >= startMs && postMs < endMs) results.push(rowToPost(row))
        }
      }
      return results.sort((a, b) => a.id - b.id)
    },

    async getPostIdsByDate(date, channel = '') {
      const targetChannel = channel ? channel.toLowerCase().trim() : null
      const maps = targetChannel
        ? [postsByChannel.get(targetChannel)].filter(Boolean)
        : Array.from(postsByChannel.values())

      const results = []
      for (const map of maps) {
        for (const row of map.values()) {
          if (row.date === date) results.push(rowToPost(row))
        }
      }
      return results.sort((a, b) => a.id - b.id)
    },

    async getTotalPostCount(channel = '') {
      if (channel) {
        return postsByChannel.get(channel.toLowerCase().trim())?.size || 0
      }
      let total = 0
      for (const map of postsByChannel.values()) total += map.size
      return total
    },

    async close() {
      postsByChannel.clear()
      historyMap.clear()
    },
  }
}
