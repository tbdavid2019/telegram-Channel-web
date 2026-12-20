import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone.js'
import utc from 'dayjs/plugin/utc.js'
import { getPostIdsByDate } from '../db/index.js'
import { getChannelInfo } from './index.js'

dayjs.extend(utc)
dayjs.extend(timezone)

function escapeText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Resolve posts for a calendar date using:
 * 1. Freshly fetched channel timeline posts (fast, full HTML).
 * 2. Historical DB index (`getPostIdsByDate`) with bounded concurrent hydration
 *    from cached single-post fetches, falling back to lightweight metadata cards.
 */
export async function getPostsForDate(Astro, { channel, channelName, targetDate, tz }) {
  const dayStartMs = dayjs.tz(targetDate, tz).startOf('day').valueOf()
  const dayEndMs = dayjs.tz(targetDate, tz).add(1, 'day').startOf('day').valueOf()

  const recentPosts = (channel?.posts || []).filter((post) => {
    if (!post?.datetime) return false
    const postMs = new Date(post.datetime).getTime()
    return postMs >= dayStartMs && postMs < dayEndMs
  })

  if (recentPosts.length > 0) {
    return recentPosts
  }

  const effectiveHandle = channelName || channel?.handle || ''
  if (!effectiveHandle) return []

  let indexedRows = []
  try {
    indexedRows = await getPostIdsByDate(targetDate, effectiveHandle, tz)
  } catch (err) {
    console.error('Failed to query historical posts by date:', err.message)
    return []
  }

  if (!Array.isArray(indexedRows) || indexedRows.length === 0) {
    return []
  }

  const isBot = Boolean(Astro?.locals?.isBot)
  const fetchLimit = isBot ? 5 : 20
  const selectedRows = indexedRows.slice(0, fetchLimit)

  const hydrated = []
  const batchSize = 5
  for (let i = 0; i < selectedRows.length; i += batchSize) {
    const batch = selectedRows.slice(i, i + batchSize)
    const results = await Promise.allSettled(
      batch.map(row => getChannelInfo(Astro, {
        channelName: effectiveHandle,
        type: 'post',
        id: String(row.id),
      })),
    )

    for (let j = 0; j < batch.length; j++) {
      const row = batch[j]
      const res = results[j]
      if (res.status === 'fulfilled' && res.value?.id) {
        hydrated.push({
          ...res.value,
          channel: effectiveHandle,
          isAd: res.value.isAd ?? row.isAd,
        })
      } else {
        const title = row.title || `貼文 #${row.id}`
        hydrated.push({
          id: String(row.id),
          channel: effectiveHandle,
          title,
          text: title,
          datetime: row.datetime,
          tags: [],
          isAd: row.isAd,
          content: `<p>${escapeText(title)}</p>`,
        })
      }
    }
  }

  return hydrated.sort((a, b) => new Date(b.datetime).getTime() - new Date(a.datetime).getTime())
}
