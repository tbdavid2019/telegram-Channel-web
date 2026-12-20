import { getChannelInfo } from '../../lib/telegram'
import { isValidNumericId } from '../../lib/request-guard'

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export async function GET(Astro) {
  if (!isValidNumericId(Astro.params.cursor)) {
    return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }

  const request = Astro.request
  const url = new URL(request.url)
  const channel = await getChannelInfo(Astro, {
    before: Astro.params.cursor,
  })
  const posts = channel.posts || []

  const xmlUrls = posts.map((post) => {
    const dt = post.datetime ? new Date(post.datetime) : null
    const lastmod = dt && !Number.isNaN(dt.getTime()) ? `\n      <lastmod>${dt.toISOString()}</lastmod>` : ''
    return `
    <url>
      <loc>${escapeXml(`${url.origin}/posts/${post.id}`)}</loc>${lastmod}
    </url>`
  }).join('')

  return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${xmlUrls}
</urlset>`, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  })
}
