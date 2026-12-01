/**
 * Stateless no-op database driver (`DB_DRIVER=none`).
 * Useful for Edge/Serverless or read-only deployments that rely purely on in-flight caching.
 */
export function createNoneDriver() {
  return {
    name: 'none',
    async getExistingAdMap() { return new Map() },
    async applyPostWrites() {},
    async updatePostAdStatuses() {},
    async recordChannelVisit() {},
    async getRecentChannels() { return [] },
    async getVisitedChannels() { return [] },
    async getDatesWithPosts() { return [] },
    async getDatesByMonth() { return [] },
    async getPostsBetween() { return [] },
    async getPostIdsByDate() { return [] },
    async getTotalPostCount() { return 0 },
    async close() {},
  }
}
