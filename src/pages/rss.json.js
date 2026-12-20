import { getChannelInfo } from '../lib/telegram'

export async function GET(Astro) {
  const { SITE_URL } = Astro.locals
  const tag = Astro.url.searchParams.get('tag')
  const channel = await getChannelInfo(Astro, {
    q: tag ? `#${tag}` : '',
  })
  const posts = channel.posts || []

  const request = Astro.request
  const url = new URL(request.url)
  url.pathname = SITE_URL
  url.search = ''

  const json = {
    version: 'https://jsonfeed.org/version/1.1',
    title: `${tag ? `${tag} | ` : ''}${channel.title}`,
    description: channel.description,
    home_page_url: url.toString(),
    feed_url: `${url.toString()}rss.json${tag ? `?tag=${encodeURIComponent(tag)}` : ''}`,
    items: posts.map((item) => {
      const dt = item.datetime ? new Date(item.datetime) : null
      return {
        id: String(item.id),
        url: `${url.toString()}posts/${item.id}`,
        title: item.title,
        summary: item.text || item.description || '',
        date_published: dt && !Number.isNaN(dt.getTime()) ? dt.toISOString() : undefined,
        tags: item.tags,
        content_html: item.content,
      }
    }),
  }

  return new Response(JSON.stringify(json, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/feed+json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  })
}
