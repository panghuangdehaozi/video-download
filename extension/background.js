import { defaultQuality, downloadJob, identifyVideo, siteFor } from './sites.js'

// 仅为本扩展从媒体服务器取流的请求保留站点来源。
function mediaRule(id, domains, referer) {
  return {
    id,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [{ header: 'Referer', operation: 'set', value: referer }]
    },
    condition: {
      initiatorDomains: [chrome.runtime.id],
      requestDomains: domains,
      resourceTypes: ['xmlhttprequest']
    }
  }
}

async function prepareDownloads() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })
  if (contexts.length) return
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1, 2, 3, 4],
    addRules: [
      mediaRule(1, ['bilivideo.com', 'bilivideo.cn', 'bilivideo.net'], 'https://www.bilibili.com/'),
      mediaRule(2, ['douyinvod.com'], 'https://www.douyin.com/'),
      mediaRule(3, ['googlevideo.com'], 'https://www.youtube.com/'),
      mediaRule(4, ['v.smtcdns.com', 'gtimg.com', 'tc.qq.com', 'video.qq.com'], 'https://v.qq.com/')
    ]
  })
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['BLOBS'],
    justification: '在视频页关闭后继续接收媒体、合并音视频并生成 MP4 文件。'
  })
}

let creating
function prepare() {
  creating ??= prepareDownloads().finally(() => { creating = undefined })
  return creating
}

async function quickDownload(tab) {
  const site = siteFor(tab.url)
  const media = await identifyVideo(tab.id, site)
  const index = await defaultQuality(site, media.choices)
  await prepare()
  return chrome.runtime.sendMessage({ type: 'quick-start', job: downloadJob(tab, site, media, index) })
}

async function freshChoice({ tabId, site, videoId, label }) {
  const tab = await chrome.tabs.get(tabId)
  const current = siteFor(tab.url)
  if (current?.name !== site) throw new Error('原视频页已切换')
  const media = await identifyVideo(tabId, current)
  if (media.videoId !== videoId) throw new Error('已切换到其他视频')
  const choice = media.choices.find(item => item.label === label)
  if (!choice) throw new Error('原画质已不可用')
  return { choice }
}

// 多个下载可能同时写入历史。只记录已保存的文件，不存播放地址。
async function completed({ entry, incognito }) {
  const prefs = await chrome.storage.local.get({ notifications: true, historyEnabled: true })
  if (prefs.historyEnabled && !incognito) {
    await navigator.locks.request('history', async () => {
      const { history } = await chrome.storage.local.get({ history: [] })
      await chrome.storage.local.set({ history: [entry, ...history.slice(0, 49)] })
    })
  }
  if (prefs.notifications && await chrome.notifications.getPermissionLevel() === 'granted') {
    await chrome.notifications.create('file-' + entry.id, {
      type: 'basic', iconUrl: 'icons/128.png', title: '拾帧 · 下载完成',
      message: incognito ? '已保存 MP4' : entry.title
    })
  }
  return { ok: true }
}

chrome.notifications.onClicked.addListener(id => {
  if (!/^file-\d+$/.test(id)) return
  chrome.downloads.show(Number(id.slice(5)))
  chrome.notifications.clear(id)
})

async function handle(message, sender) {
  switch (message.type) {
    case 'prepare':
      await prepare()
      return { ready: true }
    case 'quick':
      return quickDownload(sender.tab)
    case 'refresh':
      return freshChoice(message)
    case 'badge': {
      const { count, failed } = message
      await chrome.action.setBadgeBackgroundColor({ color: count ? '#2658D9' : '#CA3A35' })
      await chrome.action.setBadgeText({ text: count ? String(count) : failed ? '!' : '' })
      return { ok: true }
    }
    case 'complete':
      return completed(message)
    case 'save': {
      if (!message.url.startsWith('blob:' + chrome.runtime.getURL(''))) {
        throw new Error('只允许保存本扩展生成的文件')
      }
      const id = await chrome.downloads.download({
        url: message.url, filename: message.filename, conflictAction: 'uniquify'
      })
      return { id }
    }
    case 'state': {
      const [item] = await chrome.downloads.search({ id: message.id })
      if (!item) throw new Error('浏览器下载记录已被移除')
      return { state: item.state, reason: item.error }
    }
    case 'idle':
      await chrome.offscreen.closeDocument()
      return { closed: true }
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type === 'quick') {
    if (sender.frameId !== 0 || !sender.tab || !siteFor(sender.url)) return
  } else {
    const page = message.type === 'prepare' ? 'popup.html' : 'offscreen.html'
    if (sender.url !== chrome.runtime.getURL(page)) return
  }
  handle(message, sender).then(respond, error => respond({ error: error.message }))
  return true
})
