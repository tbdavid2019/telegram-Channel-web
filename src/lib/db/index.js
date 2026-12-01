import { detectIsAd, fastHeuristicCheck } from '../ad-detector.js'
import {
  boolToDbIsAd,
  extractLocalDate,
  isPublicPostWriteAllowed,
  isReadOnlyMode,
  isValidChannelName,
  isValidHistoryHandle,
  resolveDbDriver,
  resolveSqlitePath,
} from './shared.js'

export { resolveDbDriver, resolveSqlitePath }

const driverRegistry = new Map()
const driverInitPromises = new Map()
const inFlightAdKeys = new Set()

/**
 * Lazily load and cache only the active database driver so non-Node runtimes
 * using `memory` or `none` never pull `node:sqlite` or `node:fs` into the runtime graph.
 */
async function getDriver() {
  const driverName = resolveDbDriver()
  const existing = driverRegistry.get(driverName)
  if (existing) return existing

  let initPromise = driverInitPromises.get(driverName)
  if (!initPromise) {
    initPromise = (async () => {
      let driver
      switch (driverName) {
        case 'postgres': {
          const { createPostgresDriver } = await import('./drivers/postgres.js')
          driver = createPostgresDriver()
          break
        }
        case 'memory': {
          const { createMemoryDriver } = await import('./drivers/memory.js')
          driver = createMemoryDriver()
          break
        }
        case 'none': {
          const { createNoneDriver } = await import('./drivers/none.js')
          driver = createNoneDriver()
          break
        }
        case 'sqlite':
        default: {
          const { createSqliteDriver } = await import('./drivers/sqlite.js')
          driver = createSqliteDriver()
          break
        }
      }
      driverRegistry.set(driverName, driver)
      return driver
    })().finally(() => {
      driverInitPromises.delete(driverName)
    })
    driverInitPromises.set(driverName, initPromise)
  }

  return initPromise
}

/**
 * Close all open database drivers (useful for graceful shutdown or test isolation).
 */
export async function closeDb() {
  for (const driver of driverRegistry.values()) {
    try { await driver.close() } catch {}
  }
  driverRegistry.clear()
  driverInitPromises.clear()
}

/**
 * Save multiple posts at once using the configured DB driver.
 * Skips writes completely when all posts already exist unchanged.
 */
export async function savePosts(posts, channel = '') {
  if (!posts || posts.length === 0) return

  const driver = await getDriver()
  const candidatePosts = []
  const pairs = []

  for (const post of posts) {
    if (!post || !post.id || !post.datetime) continue
    const postChan = (channel || post.channel || '').toLowerCase().trim()
    if (!isValidChannelName(postChan)) continue

    const postId = Number.parseInt(post.id, 10)
    if (!Number.isFinite(postId) || postId <= 0) continue

    candidatePosts.push({ post, postChan, postId })
    pairs.push({ channel: postChan, id: postId })
  }

  if (candidatePosts.length === 0) return

  const existingAdMap = await driver.getExistingAdMap(pairs)
  const nowMs = Date.now()
  const nowIso = new Date(nowMs).toISOString()

  const writes = []
  const touchedChannels = new Set()

  for (const { post, postChan, postId } of candidatePosts) {
    const key = `${postChan}:${postId}`
    const hasExisting = existingAdMap.has(key)
    const existingIsAd = existingAdMap.get(key)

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

    if (hasExisting) {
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
    await driver.applyPostWrites(writes, touchedChannels)
  }

  queueAdClassification(posts, channel)
}

/**
 * Queue unclassified posts for background ad detection and DB memorization.
 * Operates asynchronously (fire-and-forget) to guarantee zero blocking on SSR.
 */
export function queueAdClassification(posts, channel = '') {
  if (
    process.env.AD_DETECTION_DISABLED === 'true' ||
    isReadOnlyMode() ||
    resolveDbDriver() === 'none' ||
    !Array.isArray(posts) ||
    posts.length === 0
  ) {
    return
  }

  setTimeout(async () => {
    const keysToProcess = []
    try {
      const driver = await getDriver()
      const candidates = []
      const pairs = []

      for (const p of posts) {
        if (!p || !p.id) continue
        const effectiveChannel = (channel || p.channel || '').toLowerCase().trim()
        if (!isValidChannelName(effectiveChannel) || !isPublicPostWriteAllowed(effectiveChannel)) continue

        const postId = Number.parseInt(p.id, 10)
        if (!Number.isFinite(postId) || postId <= 0) continue

        const key = `${effectiveChannel}:${postId}`
        if (inFlightAdKeys.has(key)) continue

        candidates.push({ key, effectiveChannel, id: postId, postRef: p })
        pairs.push({ channel: effectiveChannel, id: postId })
      }

      if (candidates.length === 0) return

      const existingAdMap = await driver.getExistingAdMap(pairs)
      const targetPosts = []

      for (const item of candidates) {
        if (!existingAdMap.has(item.key)) continue
        const storedIsAd = existingAdMap.get(item.key)
        const text = item.postRef.text || item.postRef.title || ''
        const fastDecision = fastHeuristicCheck(text, item.effectiveChannel)
        const needsCorrection = storedIsAd === true && fastDecision === false

        if ((storedIsAd === undefined || needsCorrection) && text.trim().length > 0) {
          inFlightAdKeys.add(item.key)
          keysToProcess.push(item.key)
          targetPosts.push({ ...item, text })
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
              classifiedResults.push({
                channel: item.effectiveChannel,
                id: item.id,
                isAdDb: boolToDbIsAd(isAd),
              })
              item.postRef.isAd = isAd
            } catch (e) {
              console.warn(`[AdDetector] Error classifying post ${item.key}:`, e.message)
            }
          }),
        )
      }

      if (classifiedResults.length > 0) {
        await driver.updatePostAdStatuses(classifiedResults)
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

export async function savePost(post, channel = '') {
  return savePosts([post], channel)
}

export async function recordChannelVisit({ handle, title = '', avatar = '', description = '' } = {}) {
  const normalizedHandle = String(handle || '').toLowerCase()
  if (!isValidHistoryHandle(normalizedHandle) || isReadOnlyMode()) return
  const driver = await getDriver()
  return driver.recordChannelVisit({ handle: normalizedHandle, title, avatar, description })
}

export async function getRecentChannels(limit = 10, options = {}) {
  const driver = await getDriver()
  return driver.getRecentChannels(limit, options)
}

export async function getVisitedChannels() {
  const driver = await getDriver()
  return driver.getVisitedChannels()
}

export async function getDatesWithPosts(days = 30, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const driver = await getDriver()
  return driver.getDatesWithPosts(days, channel, tz)
}

export async function getDatesByMonth(yearMonth, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const driver = await getDriver()
  return driver.getDatesByMonth(yearMonth, channel, tz)
}

export async function getPostsBetween(startDate, endDate, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const driver = await getDriver()
  return driver.getPostsBetween(startDate, endDate, channel, tz)
}

export async function getPostIdsByDate(date, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const driver = await getDriver()
  return driver.getPostIdsByDate(date, channel, tz)
}

export async function getFirstPostIdByDate(date, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const posts = await getPostIdsByDate(date, channel, tz)
  return posts[0]?.id
}

export async function getAvailableDates(days = 30, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const dates = await getDatesWithPosts(days, channel, tz)
  return dates.map(d => d.date)
}

export async function getAdjacentDates(currentDate, days = 30, channel = '', tz = process.env.TIMEZONE || 'Asia/Taipei') {
  const dates = await getAvailableDates(days, channel, tz)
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

export async function getTotalPostCount(channel = '') {
  const driver = await getDriver()
  return driver.getTotalPostCount(channel)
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
  resolveDbDriver,
  resolveSqlitePath,
  closeDb,
}
