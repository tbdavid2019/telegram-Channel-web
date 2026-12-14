import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import { detectIsAd, fastHeuristicCheck } from '../src/lib/ad-detector.js'

test('detectIsAd returns false on empty, short, or invalid inputs without network calls', async () => {
  assert.equal(await detectIsAd(''), false)
  assert.equal(await detectIsAd('   '), false)
  assert.equal(await detectIsAd('hi'), false)
  assert.equal(await detectIsAd(null), false)
  assert.equal(await detectIsAd(undefined), false)
})

test('fastHeuristicCheck correctly distinguishes promo tags from open-source tools', () => {
  // Explicit promotions -> true
  assert.equal(fastHeuristicCheck('#系统推送 中文TG搜索bot，输入关键词发送'), true)
  assert.equal(fastHeuristicCheck('飞鸟VPN | 一键解锁全球网络 高速专线'), true)
  assert.equal(fastHeuristicCheck('本频道开启 #互推 合作，欢迎联系'), true)
  assert.equal(fastHeuristicCheck('#频道互推 #群组推荐 资源分享 互推：@bot'), true)
  assert.equal(fastHeuristicCheck('全场 8.8折 优惠，支持 USDT支付'), true)
  assert.equal(fastHeuristicCheck('❗️ 看片卡顿？平台受限？线路不稳？永久免费'), true)

  // Open-source / tool sharing -> false
  assert.equal(fastHeuristicCheck('▎信创PDF工具箱 v7.1纯前端、离线运行的 PDF 工具箱'), false)
  assert.equal(fastHeuristicCheck('▎植物大战僵尸pvz融合版 2.1.4植物大战僵尸的融合版本，可以一键通关，修改画布'), false)
  assert.equal(fastHeuristicCheck('▎文件时间属性修改-NewFileTime v8.31一款小巧、便携、智能、有效的Windows文件时间属性修改软件'), false)

  // Channel first-party content & shopping deals -> false
  assert.equal(fastHeuristicCheck('新品情報連結 https://www.daybuy.tw/costco/275349/ 澳洲原裝進口精油洗手液', 'daybuy'), false)
  assert.equal(fastHeuristicCheck('優惠情報 https://www.daybuy.tw/costco/274619/ Costco會員皮夾優惠活動', 'daybuy'), false)
  assert.equal(fastHeuristicCheck('Costco好市多現場目擊 特展情報看這邊', 'daybuy'), false)

  // Neutral / general text -> null (delegated to Clef-Flash)
  assert.equal(fastHeuristicCheck('今天天氣真好，大家過得如何？'), null)
})

test('detectIsAd detects explicit promo tags and patterns instantly without network calls', async () => {
  assert.equal(await detectIsAd('#系统推送 中文TG搜索bot，输入关键词发送'), true)
  assert.equal(await detectIsAd('飞鸟VPN | 一键解锁全球网络 高速专线'), true)
  assert.equal(await detectIsAd('本频道开启 #互推 合作，欢迎联系'), true)
  assert.equal(await detectIsAd('全场 8.8折 优惠，支持 USDT支付'), true)
  assert.equal(await detectIsAd('#频道互推 #群组推荐 各种频道'), true)
  assert.equal(await detectIsAd('▎信创PDF工具箱 v7.1纯前端、离线运行的 PDF 工具箱'), false)
  assert.equal(await detectIsAd('新品情報連結 https://www.daybuy.tw/costco/275349/ 澳洲原裝進口洗手液', { channel: 'daybuy' }), false)
  // Even in shopping channel, explicit commercial spam must still be flagged
  assert.equal(await detectIsAd('本頻道開啟 #互推 合作，日用優惠快來 互推：@bot', { channel: 'daybuy' }), true)
})

test('detectIsAd correctly uses primary endpoint and parses noul probability', async () => {
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const parsed = JSON.parse(body)
      assert.equal(parsed.model, 'clef-flash')
      assert.ok(parsed.questions.is_ad)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        model: 'clef-flash',
        answers: { is_ad: { type: 'noul', noul: 0.95 } }
      }))
    })
  })

  await new Promise(resolve => server.listen(0, resolve))
  const port = server.address().port

  try {
    const isAd = await detectIsAd('這是測試貼文內容，包含商業推廣與廣告訊息。', {
      primaryUrl: `http://localhost:${port}/v1/systemone`,
      timeoutMs: 2000,
    })
    assert.equal(isAd, true)
  } finally {
    server.close()
  }
})

test('detectIsAd fails open (returns false, never throws) when primary returns non-200 or is unreachable', async () => {
  const errorServer = http.createServer((req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'Primary server error' }))
  })

  await new Promise(resolve => errorServer.listen(0, resolve))
  const ePort = errorServer.address().port

  try {
    assert.equal(await detectIsAd('這是測試伺服器錯誤時的推廣廣告訊息。', {
      primaryUrl: `http://localhost:${ePort}/v1/systemone`,
      timeoutMs: 2000,
    }), false)
  } finally {
    errorServer.close()
  }

  const isAd = await detectIsAd('隨便貼文內容，節點無法連線的測試', {
    primaryUrl: 'http://127.0.0.1:59999/v1/systemone',
    timeoutMs: 300,
  })
  assert.equal(isAd, false)
})

test('detectIsAd returns false when noul probability is below 0.70 threshold', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      model: 'clef-flash',
      answers: { is_ad: { type: 'noul', noul: 0.05 } }
    }))
  })

  await new Promise(resolve => server.listen(0, resolve))
  const port = server.address().port

  try {
    const isAd = await detectIsAd('這是一篇正常的科技新聞報導，不含廣告。', {
      primaryUrl: `http://localhost:${port}/v1/systemone`,
      timeoutMs: 2000,
    })
    assert.equal(isAd, false)
  } finally {
    server.close()
  }
})

test('detectIsAd handles malformed json gracefully by failing open', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('invalid json response {{{')
  })

  await new Promise(resolve => server.listen(0, resolve))
  const port = server.address().port

  try {
    const isAd = await detectIsAd('測試異常回應', {
      primaryUrl: `http://localhost:${port}/v1/systemone`,
      timeoutMs: 2000,
    })
    assert.equal(isAd, false)
  } finally {
    server.close()
  }
})
