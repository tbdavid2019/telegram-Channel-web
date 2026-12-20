import { getRandomChannel, getRecommendedChannels, addUserChannelToPool } from '../lib/recommendations'
import { getEnv } from '../lib/env'

export async function GET(Astro) {
  const { url, request } = Astro
  const isJson =
    url.searchParams.get('format') === 'json' ||
    url.searchParams.get('json') === '1' ||
    request.headers.get('accept')?.includes('application/json')

  // Allow dynamically submitting user-entered channels into the recommendation pool
  const addHandle = url.searchParams.get('add') || url.searchParams.get('submit')
  if (addHandle) {
    const addTitle = url.searchParams.get('title') || ''
    const addDesc = url.searchParams.get('desc') || ''
    await addUserChannelToPool({ handle: addHandle, title: addTitle, description: addDesc })
  }

  const exclude = url.searchParams.get('exclude') || ''
  const randomChannel = await getRandomChannel(exclude)

  if (!randomChannel?.handle) {
    return new Response(JSON.stringify({ ok: false, error: 'No channels available' }), {
      status: 503,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    })
  }

  if (isJson) {
    return new Response(JSON.stringify({
      ok: true,
      channel: randomChannel,
      totalPoolCount: (await getRecommendedChannels()).length,
    }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    })
  }

  const anyChannel = getEnv(import.meta.env, Astro, 'ANYCHANNEL') === 'true'
  const readerBase = getEnv(import.meta.env, Astro, 'READER_URL') || 'https://telegram.david888.com'

  const targetUrl = anyChannel
    ? `/${randomChannel.handle}/`
    : `${readerBase.replace(/\/+$/, '')}/${randomChannel.handle}/`

  return new Response(null, {
    status: 302,
    headers: {
      Location: targetUrl,
      'Cache-Control': 'no-store',
    },
  })
}
