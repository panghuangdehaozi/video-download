// 离屏文档持有任务和媒体数据，关闭弹窗或原视频页不会中断下载。
const popups = new Set()
const jobs = new Map()
const mediaDomains = [
  'douyinvod.com', 'douyin.com', 'zjcdn.com', 'bytecdn.cn',
  'bilivideo.com', 'bilivideo.cn', 'bilivideo.net', 'bilibili.com', 'akamaized.net',
  'googlevideo.com', 'v.smtcdns.com', 'gtimg.com', 'tc.qq.com', 'video.qq.com'
]
let idleTimer

function closeWhenIdle() {
  clearTimeout(idleTimer)
  if (!popups.size && !jobs.size) {
    idleTimer = setTimeout(() => chrome.runtime.sendMessage({ type: 'idle' }), 30000)
  }
}

function send(message) {
  for (const port of popups) port.postMessage(message)
}

// 徽标和通知失败不能把已经写入的文件误报为下载失败。
async function notify(message) {
  try {
    const result = await chrome.runtime.sendMessage(message)
    if (result.error) throw new Error(result.error)
  } catch (error) {
    console.error(error)
    send({ type: 'notice', message: error.message })
  }
}

function filename(title) {
  const safe = title.replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim()
  const name = [...safe].slice(0, 60).join('').replace(/^[. ]+|[. ]+$/g, '')
  if (!name) return '视频-' + Date.now() + '.mp4'
  return name.replace(/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i, '_$&') + '.mp4'
}

function resetFile(track) {
  track.bytes = 0
  track.total = 0
  track.parts = []
  track.etag = undefined
}

// 按块转成 Blob，暂停或断线时也保留最后一段，避免将整个文件读入 JS 堆。
async function receive(response, track, update) {
  const reader = response.body.getReader()
  let chunks = [], size = 0
  function flush() {
    if (size) track.parts.push(new Blob(chunks))
    chunks = []
    size = 0
  }
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      size += value.byteLength
      track.bytes += value.byteLength
      if (size >= 4 * 1024 * 1024) flush()
      update()
    }
  } finally {
    flush()
  }
}

async function fetchFile(url, track, signal, update) {
  while (!track.total || track.bytes < track.total) {
    const headers = { Range: 'bytes=' + track.bytes + '-' }
    if (track.bytes && track.etag) headers['If-Range'] = track.etag
    const response = await fetch(url, { signal, credentials: 'omit', headers })
    if (!response.ok) {
      throw Object.assign(new Error('媒体请求失败（HTTP ' + response.status + '）'), { status: response.status })
    }
    if (!response.body) throw new Error('媒体服务器未返回数据')
    const range = response.headers.get('Content-Range')
    const etag = response.headers.get('ETag')
    let end
    if (range) {
      const match = range.match(/^bytes (\d+)-(\d+)\/(\d+)$/)
      if (!match) throw new Error('媒体响应范围无效')
      const [, first, last, total] = match.map(Number)
      if (first !== track.bytes || last < first || last >= total || (track.total && total !== track.total)) {
        throw new Error('媒体响应范围不连续')
      }
      if (track.etag && etag && track.etag !== etag) throw new Error('媒体文件已变更，请重新下载')
      track.total = total
      end = last + 1
    } else {
      if (response.status === 206) throw new Error('缺少媒体响应范围')
      // 服务器忽略 Range 或文件已改变，200 是完整响应，不能拼在旧文件后面。
      if (track.bytes) resetFile(track)
      track.total = Number(response.headers.get('Content-Length'))
      end = track.total
    }
    if (etag?.startsWith('"')) track.etag = etag
    await receive(response, track, update)
    if (end && track.bytes !== end) throw new Error('媒体响应长度不符')
    if (!range) break
  }

  const blob = new Blob(track.parts, { type: 'video/mp4' })
  if (await blob.slice(4, 8).text() !== 'ftyp') throw new Error('服务器未返回 MP4 文件')
  return blob
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason)
    }, { once: true })
  })
}

async function fetchTrack(job, track, signal, update) {
  if (track.file) return track.file
  if (!track.urls.length) throw new Error('没有可用的媒体地址')
  let retries = 0
  while (true) {
    signal.throwIfAborted()
    const url = new URL(track.urls[track.index])
    if (url.protocol !== 'https:' || !mediaDomains.some(domain => url.hostname.endsWith('.' + domain))) {
      throw new Error('媒体地址不属于受支持的视频站点')
    }
    // 限制的是连续无数据的时间，长视频只要仍在传输就不受影响。
    const timeout = new AbortController()
    let timer
    function received() {
      clearTimeout(timer)
      timer = setTimeout(() => timeout.abort(new Error('媒体服务器响应超时')), 30000)
      update()
    }
    try {
      received()
      track.file = await fetchFile(url, track, AbortSignal.any([signal, timeout.signal]), received)
      return track.file
    } catch (error) {
      signal.throwIfAborted()
      const transient = timeout.signal.aborted || error.name === 'TypeError' ||
        [408, 429, 500, 502, 503, 504].includes(error.status)
      if (transient && retries < 2) {
        update('retry')
        await delay(1000 * 2 ** retries++, signal)
        continue
      }

      // 换线路不能沿用上一条线路的字节偏移。同一作品的音视频只刷新一次。
      if (track.index + 1 < track.urls.length) {
        track.index++
      } else if (error.status === 403 && !track.refreshed) {
        update('retry')
        const { tabId, site, videoId, label } = job.task
        job.refresh ??= chrome.runtime.sendMessage({ type: 'refresh', tabId, site, videoId, label })
        const { choice } = await job.refresh
        if (choice && Boolean(choice.audio) !== Boolean(job.choice.audio)) {
          throw new Error('音视频轨道已变更，请重新识别')
        }
        const urls = choice?.[track.kind].filter(address => !track.urls.includes(address))
        if (!urls?.length) throw new Error('HTTP 403，请打开原视频重新识别')
        track.urls = urls
        track.index = 0
        track.refreshed = true
      } else {
        throw timeout.signal.reason ?? error
      }
      resetFile(track)
      update('retry')
    } finally {
      clearTimeout(timer)
    }
  }
}

async function saveFile(file, title) {
  const url = URL.createObjectURL(file)
  try {
    const saved = await chrome.runtime.sendMessage({ type: 'save', url, filename: filename(title) })
    if (saved.error) throw new Error(saved.error)
    while (true) {
      const result = await chrome.runtime.sendMessage({ type: 'state', id: saved.id })
      if (result.error) throw new Error(result.error)
      if (result.state === 'complete') return saved.id
      if (result.state === 'interrupted') throw new Error('浏览器中断了保存（' + result.reason + '）')
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

function removeJob(task, message) {
  jobs.delete(task.id)
  send({ type: 'done', task, message })
}

async function run(job) {
  const { task, tracks, duration, incognito } = job
  job.controller = new AbortController()
  const { signal } = job.controller
  let lastUpdate = 0, lastTime = performance.now(), lastBytes = task.bytes
  function update(stage = 'progress') {
    const now = performance.now()
    if (stage === 'progress' && task.stage === stage && now - lastUpdate < 250) return
    lastUpdate = now
    task.stage = stage
    task.bytes = tracks.reduce((n, t) => n + t.bytes, 0)
    task.total = tracks.every(t => t.total) ? tracks.reduce((n, t) => n + t.total, 0) : 0
    if (stage !== 'progress' || task.bytes < lastBytes) {
      task.speed = 0
      lastTime = now
      lastBytes = task.bytes
    } else if (now - lastTime >= 500) {
      const rate = (task.bytes - lastBytes) * 1000 / (now - lastTime)
      task.speed = task.speed ? task.speed * 0.6 + rate * 0.4 : rate
      lastTime = now
      lastBytes = task.bytes
    }
    send({ type: 'task', task })
  }

  update()
  const pending = tracks.map(track => fetchTrack(job, track, signal, update))
  try {
    const [video, audio] = await Promise.all(pending)
    signal.throwIfAborted()
    let file = video
    if (audio) {
      update('merging')
      file = await muxMp4(video, audio, duration, signal)
    }
    signal.throwIfAborted()
    update('saving')
    const id = await saveFile(file, task.title)
    const entry = { id, title: task.title, site: task.site, label: task.label, size: file.size, at: Date.now() }
    removeJob(task, '已保存 MP4')
    notify({ type: 'complete', entry, incognito })
  } catch (error) {
    const reason = signal.reason
    job.controller.abort()
    // 等两条轨道都停止写入后才允许继续，避免偏移量和已保存数据不一致。
    await Promise.allSettled(pending)
    if (reason === 'pause') {
      update('paused')
    } else if (reason === 'cancel') {
      removeJob(task, '已取消下载')
    } else {
      task.error = error.message
      update('failed')
      job.tracks = undefined
    }
  } finally {
    job.controller = undefined
    pump()
  }
}

function pump() {
  const all = [...jobs.values()]
  let running = all.filter(job => job.controller).length
  for (const job of all) {
    if (running >= 3) break
    if (job.task.stage === 'queued') {
      running++
      run(job)
    }
  }
  const count = all.filter(job => job.task.stage !== 'failed').length
  notify({ type: 'badge', count, failed: count < all.length })
  closeWhenIdle()
}

function enqueue(job) {
  const { task, choice } = job
  if (!job.tracks) {
    job.tracks = (choice.audio ? ['video', 'audio'] : ['video']).map(kind => ({
      kind, urls: choice[kind], index: 0, parts: [], bytes: 0, total: 0
    }))
    job.refresh = undefined
    task.bytes = task.total = task.speed = 0
    delete task.error
  }
  task.stage = 'queued'
  send({ type: 'task', task })
  pump()
}

function start({ id, tabId, site, videoId, title, duration, choice, incognito }) {
  clearTimeout(idleTimer)
  const label = choice.label
  for (const { task } of jobs.values()) {
    if (task.site === site && task.videoId === videoId && task.label === label) {
      if (task.stage !== 'failed') return { message: '已在下载列表中' }
      removeJob(task, '')
    }
  }
  const task = { id, tabId, site, videoId, title, label }
  const job = { task, duration, choice, incognito }
  jobs.set(id, job)
  enqueue(job)
  return { message: '已加入下载' }
}

function command(message) {
  if (message.type === 'start') {
    start(message)
    return
  }
  const job = jobs.get(message.id)
  if (!job) return
  const { task, controller } = job
  switch (message.type) {
    case 'pause':
      if (task.stage === 'queued') {
        task.stage = 'paused'
        send({ type: 'task', task })
      } else if (['progress', 'retry'].includes(task.stage)) controller.abort('pause')
      break
    case 'resume':
      if (task.stage === 'paused') enqueue(job)
      break
    case 'retry':
      if (task.stage === 'failed') enqueue(job)
      break
    case 'cancel':
      if (task.stage === 'saving') return
      if (controller) controller.abort('cancel')
      else {
        removeJob(task, '已取消下载')
        pump()
      }
      break
    case 'dismiss':
      if (task.stage === 'failed') {
        removeJob(task, '')
        pump()
      }
      break
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type === 'quick-start' && !sender.tab && sender.id === chrome.runtime.id) {
    respond(start(message.job))
  }
})

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'downloads' || port.sender.url !== chrome.runtime.getURL('popup.html')) return
  popups.add(port)
  clearTimeout(idleTimer)
  port.onDisconnect.addListener(() => {
    popups.delete(port)
    closeWhenIdle()
  })
  port.onMessage.addListener(command)
  for (const { task } of jobs.values()) port.postMessage({ type: 'task', task })
  port.postMessage({ type: 'ready' })
})

closeWhenIdle()
