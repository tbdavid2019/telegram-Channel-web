import rss from '@astrojs/rss'
import sanitizeHtml from 'sanitize-html'
import { getEnv } from '../../lib/env'
import { getChannelInfo } from '../../lib/telegram'

export async function GET(Astro) {
  const { channel: channelName } = Astro.params

  const forwardedProto = Astro.request.headers.get('x-forwarded-proto') || 'https'
  const forwardedHost = Astro.request.headers.get('x-forwarded-host') || Astro.request.headers.get('host') || 'telegram.david888.com'
  const origin = `${forwardedProto}://${forwardedHost}`
  // Update SITE_URL and RSS_URL for this channel
  Astro.locals.SITE_URL = `${origin}/${channelName}/`

  const tag = Astro.url.searchParams.get('tag')
  const channel = await getChannelInfo(Astro, {
    channelName,
    q: tag ? `#${tag}` : '',
  })
  const posts = channel.posts || []

  const request = Astro.request
  const url = new URL(request.url)
  const rssBeautify = ['true', '1', 'yes'].includes(String(getEnv(import.meta.env, Astro, 'RSS_BEAUTIFY') || '').toLowerCase())

  const response = await rss({
    title: `${tag ? `${tag} | ` : ''}${channel.title}`,
    description: channel.description,
    site: url.origin,
    trailingSlash: false,
    stylesheet: rssBeautify ? '/rss.xsl' : undefined,
    items: posts.map(item => ({
      link: `${Astro.locals.SITE_URL}posts/${item.id}`,
      title: item.title,
      description: item.description || item.text || '',
      pubDate: new Date(item.datetime),
      content: sanitizeHtml(item.content, {
        allowedTags: sanitizeHtml.defaults.allowedTags.concat(['img', 'video', 'audio']),
        allowedAttributes: {
          ...sanitizeHtml.defaults.allowedAttributes,
          video: ['src', 'width', 'height', 'poster'],
          audio: ['src', 'controls'],
          img: ['src', 'srcset', 'alt', 'title', 'width', 'height', 'loading', 'class'],
        },
        exclusiveFilter(frame) {
          return frame.tag === 'img' && frame.attribs?.class?.includes('modal-img')
        },
      }),
    })),
  })

  response.headers.set('Content-Type', 'text/xml; charset=utf-8')
  response.headers.set('Cache-Control', 'public, max-age=3600')

  return response
}
