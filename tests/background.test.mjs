import { test } from 'node:test'
import assert from 'node:assert/strict'

const tab = { id: 11, url: 'https://www.douyin.com/' }
const media = {
  videoId: '72', title: '示例', duration: 4,
  choices: [
    { label: '1080 × 1920', video: ['https://v1.douyinvod.com/1.mp4'] },
    { label: '720 × 1280', video: ['https://v1.douyinvod.com/2.mp4'] }
  ]
}
const prefs = {}
const jobs = []
const notices = new Map()
const getURL = path => 'chrome-extension://test/' + path
let handle, click, revealed
globalThis.chrome = {
  runtime: {
    getURL,
    onMessage: { addListener(fn) { handle = fn } },
    getContexts: async () => [{}],
    async sendMessage(message) {
      assert.equal(message.type, 'quick-start')
      jobs.push(message.job)
      return { message: '已加入下载' }
    }
  },
  scripting: { executeScript: async () => [{ result: media }] },
  tabs: { get: async () => tab },
  storage: {
    local: {
      async get(keys) {
        const result = Array.isArray(keys) ? {} : { ...keys }
        for (const key of Array.isArray(keys) ? keys : Object.keys(keys)) {
          if (Object.hasOwn(prefs, key)) result[key] = prefs[key]
        }
        return result
      },
      async set(data) { Object.assign(prefs, data) }
    }
  },
  notifications: {
    onClicked: { addListener(fn) { click = fn } },
    getPermissionLevel: async () => 'granted',
    create: async (id, options) => notices.set(id, options),
    clear: id => notices.delete(id)
  },
  downloads: { show(id) { revealed = id } }
}
Object.defineProperty(globalThis, 'navigator', {
  configurable: true, value: { locks: { request: (name, callback) => callback() } }
})
await import('../extension/background.js')

const offscreen = { url: getURL('offscreen.html') }
const page = { url: tab.url, tab, frameId: 0 }
const request = (data, sender = offscreen) => new Promise(resolve => {
  assert.equal(handle(data, sender, resolve), true)
})

test('悬浮下载只接受支持站点的顶层请求，不接受网页传入的媒体地址', async () => {
  const command = { type: 'quick', url: 'https://example.com/bad.mp4' }
  assert.equal(handle(command, { ...page, frameId: 2 }), undefined)
  assert.equal(handle(command, { ...page, url: 'https://example.com/' }), undefined)
  assert.equal(handle({ type: 'save' }, page), undefined)
  prefs['quality.抖音'] = '720 × 1280'
  await request(command, page)
  assert.equal(jobs[0].videoId, '72')
  assert.deepEqual(jobs[0].choice, media.choices[1])
  prefs.remember = false
  await request(command, page)
  assert.deepEqual(jobs[1].choice, media.choices[0])
})

test('地址刷新需要原平台、作品 ID 和画质全部匹配', async () => {
  const target = { type: 'refresh', site: '抖音', videoId: '72', tabId: tab.id, label: '720 × 1280' }
  assert.deepEqual((await request(target)).choice, media.choices[1])
  assert.match((await request({ ...target, site: 'YouTube' })).error, /已切换/)
  assert.match((await request({ ...target, videoId: '73' })).error, /其他视频/)
  assert.match((await request({ ...target, label: '480P' })).error, /画质/)
})

test('历史只保留最近 50 条，点击完成通知定位到保存的文件', async () => {
  for (let id = 1; id <= 51; id++) {
    await request({ type: 'complete', entry: { id, title: '作品 ' + id } })
  }
  assert.equal(prefs.history.length, 50)
  assert.equal(prefs.history[0].id, 51)
  assert.equal(prefs.history.at(-1).id, 2)
  assert.equal(notices.get('file-51').message, '作品 51')
  click('file-51')
  assert.equal(revealed, 51)
  assert(!notices.has('file-51'))
})

test('无痕下载不记录标题，关闭记录和通知后不再写入', async () => {
  prefs.history = []
  await request({ type: 'complete', entry: { id: 55, title: '私密标题' }, incognito: true })
  assert.equal(notices.get('file-55').message, '已保存 MP4')
  prefs.historyEnabled = false
  prefs.notifications = false
  await request({ type: 'complete', entry: { id: 56, title: '示例' } })
  assert.equal(prefs.history.length, 0)
  assert(!notices.has('file-56'))
})
