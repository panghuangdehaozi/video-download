import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { EventEmitter, once } from 'node:events'
import { readDouyin } from '../extension/sources.js'

const source = readFileSync(new URL('../extension/download.js', import.meta.url), 'utf8')

function background() {
  const events = new EventEmitter()
  const requests = new Map()
  const files = []
  const runtime = {
    getURL: path => 'chrome-extension://test/' + path,
    onConnect: { addListener: fn => events.on('connect', fn) },
    async sendMessage(message) {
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
    URL, Blob, AbortController, performance, TransformStream, Response, clearTimeout, console,
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
    fetch(url, { signal, headers }) {
      const { promise, resolve, reject } = Promise.withResolvers()
      signal.addEventListener('abort', () => reject(signal.reason))
      requests.set(url.pathname, { signal, resolve, range: headers.Range })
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
        type: 'start', id, title: '作品 ' + id, tabId: id, duration: 1,
        choice
      })
    }
  }
  return { open, requests, files }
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
