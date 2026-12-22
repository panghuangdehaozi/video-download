// 运行在当前标签页的隔离环境中。弹窗关闭只断开进度连接。
if (!chrome.runtime.onConnect.hasListeners()) {
  let popup
  let job
  let failure

  function send(message) {
    popup?.postMessage(message)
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
        const response = await fetch(url, { signal, headers: { Range: 'bytes=0-' } })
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
        send({ type: 'retry', message: error.message })
      }
    }
  }

  async function start(media, index) {
    const controller = new AbortController()
    const { signal } = controller
    const choice = media.choices[index]
    const tracks = choice.audio ? [choice.video, choice.audio] : [choice.video]
    const counts = tracks.map(() => ({ bytes: 0, total: 0 }))
    let lastUpdate = 0
    function update() {
      if (performance.now() - lastUpdate < 200) return
      lastUpdate = performance.now()
      job.progress = {
        type: 'progress',
        bytes: counts.reduce((n, t) => n + t.bytes, 0),
        total: counts.every(t => t.total) ? counts.reduce((n, t) => n + t.total, 0) : 0
      }
      send(job.progress)
    }
    job = { media, index, controller, progress: { type: 'progress', bytes: 0, total: 0 } }
    send(job.progress)
    try {
      const [video, audio] = await Promise.all(tracks.map((urls, i) =>
        fetchTrack(urls, counts[i], signal, update)))
      let file = video
      if (audio) {
        job.progress = { type: 'merging' }
        send(job.progress)
        file = await muxMp4(video, audio, media.duration, signal)
      }
      signal.throwIfAborted()
      const link = document.createElement('a')
      link.href = URL.createObjectURL(file)
      link.download = filename(media.title)
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 60000)
      send({ type: 'saved' })
    } catch (error) {
      if (signal.aborted) {
        send({ type: 'cancelled' })
      } else {
        controller.abort()
        const message = { type: 'failed', message: error.message }
        if (popup) send(message)
        else failure = message
      }
    } finally {
      job = undefined
    }
  }

  chrome.runtime.onConnect.addListener(port => {
    popup = port
    port.onDisconnect.addListener(() => {
      if (popup === port) popup = undefined
    })
    port.onMessage.addListener(message => {
      if (message.type === 'cancel') job?.controller.abort()
      if (message.type === 'start' && !job) start(message.media, message.index)
    })
    if (job) {
      send({ type: 'running', media: job.media, index: job.index })
      send(job.progress)
    } else {
      send(failure ?? { type: 'ready' })
      failure = undefined
    }
  })
}
