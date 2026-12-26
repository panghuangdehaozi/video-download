import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { EventEmitter, once } from 'node:events'
import { readDouyin } from '../extension/sources.js'

const source = readFileSync(new URL('../extension/download.js', import.meta.url), 'utf8')

function background({ refresh = { error: '原视频已关闭' } } = {}) {
  const events = new EventEmitter()
  const requests = new Map()
  const files = []
  const messages = []
  const attempts = []
  let timeout
  let now = 0
  const runtime = {
    id: 'test',
    getURL: path => 'chrome-extension://test/' + path,
    onMessage: { addListener: fn => events.on('message', fn) },
    onConnect: { addListener: fn => events.on('connect', fn) },
    async sendMessage(message) {
      messages.push(message)
      if (['badge', 'complete'].includes(message.type)) return { ok: true }
      if (message.type === 'refresh') return refresh
      if (message.type === 'save') {
        const blob = await fetch(message.url)
        files.push([message.filename, await blob.text()])
        return { id: files.length }
      }
      assert.equal(message.type, 'state')
      return { state: 'complete' }
    }
  }
  runInNewContext(source, {
    chrome: { runtime },
    URL, Blob, AbortController, AbortSignal, performance: { now: () => now }, clearTimeout, console,
    setTimeout(fn, ms) {
      if (ms === 30000) {
        timeout = fn
        return setTimeout(fn, ms).unref()
      }
      return setTimeout(fn, 0)
    },
    fetch(url, { signal, headers }) {
      const { promise, resolve, reject } = Promise.withResolvers()
      signal.addEventListener('abort', () => reject(signal.reason))
      const request = { signal, resolve, reject, range: headers.Range, headers, path: url.pathname }
      attempts.push(request)
      requests.set(url.pathname, request)
      events.emit('fetch', request)
      return promise
    }
  })
  function open() {
    const port = new EventEmitter()
    const tasks = new Map()
    events.emit('connect', {
      name: 'downloads', sender: { url: runtime.getURL('popup.html') },
      onMessage: { addListener: fn => port.on('command', fn) },
      onDisconnect: { addListener: fn => port.on('close', fn) },
      postMessage(event) {
        if (event.type === 'task') tasks.set(event.task.id, structuredClone(event.task))
        port.emit(event.type, event)
      }
    })
    return {
      tasks, port,
      start: (id, choice = { label: '720P', video: ['https://v1.douyinvod.com/' + id] }) => port.emit('command', {
        type: 'start', id, title: '作品 ' + id, tabId: id, site: '抖音', videoId: String(id), duration: 1,
        choice
      })
    }
  }
  return { open, requests, files, messages, attempts, events, tick: ms => { now += ms }, stall: () => timeout() }
}

test('关闭原弹窗后任务继续，从另一标签页只取消指定的任务', async () => {
  const { open, requests, files } = background()
  const first = open()
  first.start(1)
  first.start(2)
  first.port.emit('close')
  const other = open()
  assert.deepEqual([...other.tasks.keys()], [1, 2])
  const cancelled = once(other.port, 'done')
  other.port.emit('command', { type: 'cancel', id: 1 })
  assert.equal((await cancelled)[0].message, '已取消下载')
  assert.equal(requests.get('/1').signal.aborted, true)
  assert.equal(requests.get('/2').signal.aborted, false)
  const saved = once(other.port, 'done')
  requests.get('/2').resolve(new Response('0000ftypmp42'))
  assert.equal((await saved)[0].task.id, 2)
  assert.deepEqual(files, [['作品 2.mp4', '0000ftypmp42']])
  assert.equal(open().tasks.size, 0)
})

test('无人查看时请求失败，下一次打开能看到错误并清除', async () => {
  const { open, requests, files } = background()
  const first = open()
  first.start(3)
  first.port.emit('close')
  requests.get('/3').resolve(new Response('', { status: 403 }))
  await new Promise(resolve => setImmediate(resolve))
  const other = open()
  assert.match(other.tasks.get(3).error, /403/)
  other.port.emit('command', { type: 'dismiss', id: 3 })
  assert.equal(open().tasks.size, 0)
  assert.equal(files.length, 0)
})

test('推荐流首条线路返回 403 后，关闭原页仍可从同画质另一条线路下载', async () => {
  const rate = path => ({
    width: 720, height: 1280, videoFormat: 'mp4',
    playAddr: [{ src: 'https://v1.douyinvod.com/' + path }]
  })
  const video = { bitRateList: [rate('old'), rate('working')] }
  const player = {
    currentSrc: 'blob:https://www.douyin.com/video', videoWidth: 720, videoHeight: 1280,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 720, bottom: 700 }),
    querySelectorAll: () => [],
    __reactFiber$test: { memoizedProps: { awemeInfo: { desc: '测试', video } } }
  }
  const media = runInNewContext('(' + readDouyin + ')()', {
    location: new URL('https://www.douyin.com/'), URL,
    document: { querySelectorAll: () => [player] }, innerWidth: 1200, innerHeight: 720,
    getComputedStyle: () => ({ visibility: 'visible' })
  })
  const { open, requests, files } = background()
  const popup = open()
  popup.start(4, media.choices[0])
  popup.port.emit('close')
  requests.get('/old').resolve(new Response('', { status: 403 }))
  await new Promise(resolve => setImmediate(resolve))
  const next = open()
  assert.equal(next.tasks.get(4).error, undefined)
  const saved = once(next.port, 'done')
  requests.get('/working').resolve(new Response('0000ftypmp42'))
  await saved
  assert.deepEqual(files, [['作品 4.mp4', '0000ftypmp42']])
})

test('直链按 Content-Range 继续下载，仅在收齐文件后保存', async () => {
  const { open, requests, files } = background()
  const popup = open()
  popup.start(5, { label: '360p', video: ['https://r1.googlevideo.com/videoplayback?itag=18'] })
  const first = requests.get('/videoplayback')
  assert.equal(first.range, 'bytes=0-')
  first.resolve(new Response('0000ftyp', { status: 206, headers: { 'Content-Range': 'bytes 0-7/12' } }))
  await new Promise(resolve => setImmediate(resolve))
  const second = requests.get('/videoplayback')
  assert.equal(second.range, 'bytes=8-')
  assert.equal(files.length, 0)
  const saved = once(popup.port, 'done')
  second.resolve(new Response('mp42', { status: 206, headers: { 'Content-Range': 'bytes 8-11/12' } }))
  await saved
  assert.deepEqual(files, [['作品 5.mp4', '0000ftypmp42']])
})

test('服务器重复返回上一段时终止任务，不保存残缺文件', async () => {
  const { open, requests, files } = background()
  const popup = open()
  popup.start(6, { label: '480P', video: ['https://sample.v.smtcdns.com/movie.mp4'] })
  for (let i = 0; i < 2; i++) {
    requests.get('/movie.mp4').resolve(new Response('0000ftyp', {
      status: 206, headers: { 'Content-Range': 'bytes 0-7/12' }
    }))
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.match(popup.tasks.get(6).error, /范围/)
  assert.equal(files.length, 0)
})

const nextTurn = () => new Promise(resolve => setImmediate(resolve))

for (const canResume of [true, false]) {
  test('暂停后' + (canResume ? '用原字节位置继续下载' : '遇到完整响应，丢弃旧的部分文件'), async () => {
    const { open, requests, files, tick, messages } = background()
    const popup = open()
    popup.start(7)
    const first = requests.get('/7')
    tick(1000)
    first.resolve(new Response(new ReadableStream({
      start(controller) {
        first.signal.addEventListener('abort', () => controller.error(first.signal.reason))
        controller.enqueue(new TextEncoder().encode('0000ftyp'))
      }
    }), { status: 206, headers: { 'Content-Range': 'bytes 0-11/12', ETag: '"abc"' } }))
    await nextTurn()
    assert.equal(popup.tasks.get(7).speed, 8)
    assert.equal(popup.tasks.get(7).total, 12)
    popup.port.emit('command', { type: 'pause', id: 7 })
    await nextTurn()
    assert.equal(first.signal.aborted, true)
    popup.port.emit('close')
    const other = open()
    assert.equal(other.tasks.get(7).stage, 'paused')
    assert.equal(other.tasks.get(7).bytes, 8)
    other.port.emit('command', { type: 'resume', id: 7 })
    const second = requests.get('/7')
    assert.equal(second.range, 'bytes=8-')
    assert.equal(second.headers['If-Range'], '"abc"')
    const saved = once(other.port, 'done')
    second.resolve(canResume
      ? new Response('mp42', { status: 206, headers: { 'Content-Range': 'bytes 8-11/12' } })
      : new Response('1234ftypmp42'))
    await saved
    assert.deepEqual(files, [['作品 7.mp4', canResume ? '0000ftypmp42' : '1234ftypmp42']])
    const completed = messages.filter(m => m.type === 'complete')
    assert.equal(completed.length, 1)
    assert.equal(completed[0].entry.size, 12)
    assert.doesNotMatch(JSON.stringify(completed), /https:|blob:/)
    assert.equal(messages.at(-1).count, 0)
  })
}

test('并发上限为三项，暂停释放名额，取消排队任务不会发起请求', async () => {
  const { open, requests } = background()
  const popup = open()
  for (let i = 1; i <= 5; i++) popup.start(i)
  assert.equal(requests.size, 3)
  assert.equal(popup.tasks.get(4).stage, 'queued')
  popup.port.emit('command', { type: 'pause', id: 1 })
  await nextTurn()
  assert.equal(popup.tasks.get(4).stage, 'progress')
  popup.port.emit('command', { type: 'cancel', id: 5 })
  assert.equal(requests.has('/5'), false)
  for (let i = 1; i <= 4; i++) popup.port.emit('command', { type: 'cancel', id: i })
  await nextTurn()
  assert.equal(open().tasks.size, 0)
})

test('跨标签页重复下载同一作品同一画质时复用原任务', async () => {
  const { open, attempts, events } = background()
  const popup = open()
  popup.start(1)
  const job = {
    id: 2, site: '抖音', videoId: '1', tabId: 2, title: '另一个标题', duration: 1,
    choice: { label: '720P', video: ['https://v1.douyinvod.com/2'] }
  }
  events.emit('message', { type: 'quick-start', job }, { id: 'test' }, response => {
    assert.match(response.message, /已在下载/)
  })
  assert.equal(attempts.length, 1)
  job.choice.label = '1080P'
  events.emit('message', { type: 'quick-start', job }, { id: 'test' }, () => {})
  assert.equal(attempts.length, 2)
  assert.equal(popup.tasks.size, 2)
})

test('403 只刷新一次相同作品与画质的地址，再次失败可手动重试', async () => {
  const { open, requests, messages, files } = background({
    refresh: { choice: { label: '720P', video: ['https://v1.douyinvod.com/new'] } }
  })
  const popup = open()
  popup.start(8)
  requests.get('/8').resolve(new Response('', { status: 403 }))
  await nextTurn()
  const refresh = messages.filter(m => m.type === 'refresh')
  assert.deepEqual({ ...refresh[0] }, { type: 'refresh', videoId: '8', site: '抖音', label: '720P', tabId: 8 })
  requests.get('/new').resolve(new Response('', { status: 403 }))
  await nextTurn()
  assert.equal(messages.filter(m => m.type === 'refresh').length, 1)
  assert.equal(popup.tasks.get(8).stage, 'failed')
  assert.equal(files.length, 0)
  const saved = once(popup.port, 'done')
  popup.port.emit('command', { type: 'retry', id: 8 })
  requests.get('/8').resolve(new Response('0000ftypmp42'))
  await saved
  assert.equal(files.length, 1)
})

test('网络错误和 503 自动重试两次，第三次失败后停止，允许手动重试', async () => {
  const { open, requests, events, attempts } = background()
  const popup = open()
  popup.start(9)
  const again = once(events, 'fetch')
  requests.get('/9').reject(new TypeError('Failed to fetch'))
  await again
  const last = once(events, 'fetch')
  requests.get('/9').resolve(new Response('', { status: 503 }))
  await last
  requests.get('/9').resolve(new Response('', { status: 503 }))
  await nextTurn()
  assert.equal(attempts.length, 3)
  assert.equal(popup.tasks.get(9).stage, 'failed')
  assert.match(popup.tasks.get(9).error, /503/)
})

test('传输长时间无进展时中止请求，从已收到的末尾自动继续', async () => {
  const { open, requests, files, events, stall } = background()
  const popup = open()
  popup.start(10)
  const first = requests.get('/10')
  first.resolve(new Response(new ReadableStream({
    start(controller) {
      first.signal.addEventListener('abort', () => controller.error(first.signal.reason))
      controller.enqueue(new TextEncoder().encode('0000ftyp'))
    }
  }), { headers: { 'Content-Length': '12' } }))
  await nextTurn()
  const again = once(events, 'fetch')
  stall()
  assert(first.signal.aborted)
  const [next] = await again
  assert.equal(next.range, 'bytes=8-')
  const saved = once(popup.port, 'done')
  next.resolve(new Response('mp42', { status: 206, headers: { 'Content-Range': 'bytes 8-11/12' } }))
  await saved
  assert.deepEqual(files, [['作品 10.mp4', '0000ftypmp42']])
})

test('同画质的直链从整片变为分轨时不保存静音视频', async () => {
  const { open, requests, files } = background({
    refresh: { choice: {
      label: '720P', video: ['https://r.googlevideo.com/video'], audio: ['https://r.googlevideo.com/audio']
    } }
  })
  const popup = open()
  popup.start(11)
  requests.get('/11').resolve(new Response('', { status: 403 }))
  await nextTurn()
  assert.equal(popup.tasks.get(11).stage, 'failed')
  assert.match(popup.tasks.get(11).error, /重新识别/)
  assert(!requests.has('/video'))
  assert.equal(files.length, 0)
})

test('分段下载期间服务器返回不同 ETag 时拒绝拼接', async () => {
  const { open, requests, files } = background()
  const popup = open()
  popup.start(12)
  requests.get('/12').resolve(new Response('0000ftyp', {
    status: 206, headers: { 'Content-Range': 'bytes 0-7/12', ETag: '"one"' }
  }))
  await nextTurn()
  requests.get('/12').resolve(new Response('mp42', {
    status: 206, headers: { 'Content-Range': 'bytes 8-11/12', ETag: '"two"' }
  }))
  await nextTurn()
  assert.match(popup.tasks.get(12).error, /文件已变更/)
  assert.equal(files.length, 0)
})
