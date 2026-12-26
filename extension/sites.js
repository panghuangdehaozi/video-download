import { readBilibili, readDouyin, readYouTube, readTencent } from './sources.js'

const platforms = [
  { host: /(^|\.)douyin\.com$/, name: '抖音', read: readDouyin, world: 'MAIN' },
  { host: /(^|\.)bilibili\.com$/, name: '哔哩哔哩', read: readBilibili, world: 'ISOLATED' },
  { host: /^(www\.|m\.)?youtube\.com$/, name: 'YouTube', read: readYouTube, world: 'MAIN' },
  { host: /(^|\.)v\.qq\.com$/, name: '腾讯视频', read: readTencent, world: 'ISOLATED' }
]

export function siteFor(url) {
  const host = url && new URL(url).hostname
  return platforms.find(site => site.host.test(host))
}

// 弹窗、悬浮按钮和失效地址刷新必须读取同一套播放信息。
export async function identifyVideo(tabId, site) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId }, world: site.world, func: site.read
  })
  if (result.error) throw new Error(result.error)
  return result
}

export function preferredIndex(choices, label) {
  const index = choices.findIndex(choice => choice.label === label)
  if (index >= 0) return index
  // 抖音横竖屏或宽高比不同，按短边匹配同一档画质。
  if (/^\d+ × \d+$/.test(label)) {
    const shortEdge = Math.min(...label.split(' × '))
    const match = choices.findIndex(choice => Math.min(...choice.label.split(' × ')) === shortEdge)
    if (match >= 0) return match
  }
  return 0
}

export async function defaultQuality(site, choices) {
  const key = 'quality.' + site.name
  const prefs = await chrome.storage.local.get(['remember', key])
  return prefs.remember === false ? 0 : preferredIndex(choices, prefs[key])
}

export function downloadJob(tab, site, media, index) {
  return {
    id: crypto.randomUUID(), tabId: tab.id, incognito: tab.incognito, site: site.name,
    videoId: media.videoId, title: media.title, duration: media.duration, choice: media.choices[index]
  }
}
