// 下载和 Blob 归扩展的离屏文档所有。弹窗及原视频页都可以随时关闭。
const popups = new Set()
const tasks = new Map()
let idleTimer

function closeWhenIdle() {
  clearTimeout(idleTimer)
  if (!popups.size && !tasks.size) {
    idleTimer = setTimeout(() => chrome.runtime.sendMessage({ type: 'idle' }), 30000)
  }
}

function send(message) {
  for (const port of popups) port.postMessage(message)
}

function filename(title) {
  const safe = title.replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim()
  const name = [...safe].slice(0, 60).join('').replace(/^[. ]+|[. ]+$/g, '')
  if (!name) return '视频-' + Date.now() + '.mp4'
  return name.replace(/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i, '_$&') + '.mp4'
}

async function fetchTrack(urls, track, signal, update) {
  if (!urls.length) throw new Error('没有可用的媒体地址')
  for (const [index, address] of urls.entries()) {
    const url = new URL(address)
    if (url.protocol !== 'https:' || !/\.(douyinvod\.com|douyin\.com|zjcdn\.com|bytecdn\.cn|bilivideo\.(com|cn|net)|bilibili\.com|akamaized\.net)$/.test(url.hostname)) {
      throw new Error('媒体地址不属于受支持的视频站点')
    }
    try {
      const response = await fetch(url, { signal, credentials: 'omit', headers: { Range: 'bytes=0-' } })
      if (!response.ok) throw new Error('媒体请求失败（HTTP ' + response.status + '）')
      const range = response.headers.get('Content-Range')
      if (range) {
        const match = range.match(/^bytes 0-(\d+)\/(\d+)$/)
        if (!match || Number(match[1]) + 1 !== Number(match[2])) {
          throw new Error('服务器仅返回部分视频')
        }
      }
      track.total = Number(response.headers.get('Content-Length'))
      track.bytes = 0
      const stream = response.body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
          track.bytes += chunk.byteLength
          update()
          controller.enqueue(chunk)
        }
      }))
      const blob = await new Response(stream, { headers: { 'Content-Type': 'video/mp4' } }).blob()
      if (await blob.slice(4, 8).text() !== 'ftyp') throw new Error('服务器未返回 MP4 文件')
      return blob
    } catch (error) {
      if (signal.aborted || index === urls.length - 1) throw error
      console.warn('媒体线路失败，切换到下一条线路', error)
      update('retry')
    }
  }
}

async function saveFile(file, title) {
  const url = URL.createObjectURL(file)
  try {
    const saved = await chrome.runtime.sendMessage({ type: 'save', url, filename: filename(title) })
    if (saved.error) throw new Error(saved.error)

    // 保留 Blob 到浏览器写入完成，包含用户在“另存为”窗口等待的时间。
    while (true) {
      const result = await chrome.runtime.sendMessage({ type: 'state', id: saved.id })
      if (result.error) throw new Error(result.error)
      if (result.state === 'complete') return
      if (result.state === 'interrupted') throw new Error('浏览器中断了保存（' + result.reason + '）')
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function start({ id, tabId, title, duration, choice }) {
  const controller = new AbortController()
  const { signal } = controller
  const tracks = choice.audio ? [choice.video, choice.audio] : [choice.video]
  const counts = tracks.map(() => ({ bytes: 0, total: 0 }))
  const task = { id, tabId, title, label: choice.label }
  tasks.set(id, { task, controller })

  let lastUpdate = 0
  function update(stage = 'progress') {
    if (stage === 'progress' && task.stage === stage && performance.now() - lastUpdate < 200) return
    lastUpdate = performance.now()
    task.stage = stage
    task.bytes = counts.reduce((n, t) => n + t.bytes, 0)
    task.total = counts.every(t => t.total) ? counts.reduce((n, t) => n + t.total, 0) : 0
    send({ type: 'task', task })
  }

  update()
  try {
    const [video, audio] = await Promise.all(tracks.map((urls, i) =>
      fetchTrack(urls, counts[i], signal, update)))
    let file = video
    if (audio) {
      update('merging')
      file = await muxMp4(video, audio, duration, signal)
    }
    signal.throwIfAborted()
    update('saving')
    await saveFile(file, title)
    send({ type: 'done', task, message: '已保存 MP4' })
  } catch (error) {
    if (signal.aborted) {
      send({ type: 'done', task, message: '已取消下载' })
    } else {
      controller.abort()
      task.error = error.message
      update('failed')
    }
  } finally {
    if (task.stage !== 'failed') tasks.delete(id)
    closeWhenIdle()
  }
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'downloads' || port.sender.url !== chrome.runtime.getURL('popup.html')) return
  popups.add(port)
  clearTimeout(idleTimer)
  port.onDisconnect.addListener(() => {
    popups.delete(port)
    closeWhenIdle()
  })
  port.onMessage.addListener(message => {
    if (message.type === 'start') start(message)
    if (message.type === 'cancel') tasks.get(message.id)?.controller.abort()
    if (message.type === 'dismiss') {
      tasks.delete(message.id)
      send({ type: 'dismiss', id: message.id })
    }
  })
  for (const { task } of tasks.values()) port.postMessage({ type: 'task', task })
  port.postMessage({ type: 'ready' })
})

closeWhenIdle()
