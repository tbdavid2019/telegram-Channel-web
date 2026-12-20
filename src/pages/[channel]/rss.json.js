import { getChannelInfo } from '../../lib/telegram'

export async function GET(Astro) {
  const { channel: channelName } = Astro.params
  
  const forwardedProto = Astro.request.headers.get('x-forwarded-proto') || 'https'
  const forwardedHost = Astro.request.headers.get('x-forwarded-host') || Astro.request.headers.get('host') || 'telegram.david888.com'
  const origin = `${forwardedProto}://${forwardedHost}`
  // Update SITE_URL for this channel
  Astro.locals.SITE_URL = `${origin}/${channelName}/`
  
  const tag = Astro.url.searchParams.get('tag')
  const channel = await getChannelInfo(Astro, {
    channelName,
    q: tag ? `#${tag}` : '',
  })
  const posts = channel.posts || []

  const json = {
    version: 'https://jsonfeed.org/version/1.1',
    title: `${tag ? `${tag} | ` : ''}${channel.title}`,
    home_page_url: Astro.locals.SITE_URL,
    feed_url: `${Astro.locals.SITE_URL}rss.json`,
    description: channel.description,
    icon: channel.avatar,
    authors: [
      {
        name: channel.title,
        url: Astro.locals.SITE_URL,
      },
    ],
    language: 'zh-tw',
    items: posts.map((item) => {
      const dt = item.datetime ? new Date(item.datetime) : null
      return {
        id: String(item.id),
        url: `${Astro.locals.SITE_URL}posts/${item.id}`,
        title: item.title,
        content_html: item.content,
        summary: item.text,
        date_published: dt && !Number.isNaN(dt.getTime()) ? dt.toISOString() : undefined,
        tags: item.tags,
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
