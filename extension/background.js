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
async function handle(message) {
  switch (message.type) {
    case 'prepare':
      creating ??= prepareDownloads().finally(() => { creating = undefined })
      await creating
      return { ready: true }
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
  const page = message.type === 'prepare' ? 'popup.html' : 'offscreen.html'
  if (sender.url !== chrome.runtime.getURL(page)) return
  handle(message).then(respond, error => respond({ error: error.message }))
  return true
})
