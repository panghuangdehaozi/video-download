// executeScript 会把函数单独注入页面，各入口都不依赖外部作用域。
export async function readBilibili() {
  async function request(path, params) {
    const url = new URL(path, 'https://api.bilibili.com')
    url.search = new URLSearchParams(params)
    const response = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(15000) })
    if (!response.ok) throw new Error('B 站请求失败（HTTP ' + response.status + '）')
    const { code, message, data } = await response.json()
    if (code !== 0) throw new Error('B 站返回 ' + code + '，' + message)
    return data
  }

  function addresses(stream) {
    return [stream.baseUrl ?? stream.base_url ?? stream.url,
      ...(stream.backupUrl ?? stream.backup_url ?? [])]
      .map(url => url.replace(/^http:/, 'https:'))
      .filter(url => /(^|\.)(bilivideo\.(com|cn|net)|bilibili\.com|akamaized\.net)$/.test(new URL(url).hostname))
  }

  try {
    const id = location.pathname.match(/^\/video\/(BV[\da-z]+|av\d+)/i)?.[1]
    if (!id) throw new Error('请打开 B 站投稿视频页')
    const page = Number(new URL(location.href).searchParams.get('p') ?? 1)
    const info = await request('/x/web-interface/view', /^av/i.test(id)
      ? { aid: id.slice(2) } : { bvid: id })
    const part = info.pages.find(item => item.page === page)
    if (!part) throw new Error('找不到第 ' + page + ' 分 P')
    const play = await request('/x/player/playurl', {
      bvid: info.bvid, cid: part.cid, qn: 127, fnval: 4048, fnver: 0, fourk: 1
    })
    if (play.is_drm || play.is_preview) throw new Error('不支持受保护或仅可试看视频')
    const choices = []
    if (play.dash) {
      const { video, audio } = play.dash
      const sound = audio?.filter(item => item.codecs.startsWith('mp4a'))
        .sort((a, b) => b.bandwidth - a.bandwidth)[0]
      if (audio?.length && !sound) throw new Error('未找到兼容 MP4 的音轨')

      // 同一清晰度优先选 H.264，其次是 HEVC、AV1。
      const rank = { 7: 0, 12: 1, 13: 2 }
      video.sort((a, b) => b.id - a.id || rank[a.codecid] - rank[b.codecid])
      for (const track of video) {
        if (choices.some(item => item.id === track.id)) continue
        const label = play.accept_description[play.accept_quality.indexOf(track.id)]
        choices.push({
          id: track.id, label: label || track.height + 'P',
          video: addresses(track), audio: sound && addresses(sound),
          size: (track.bandwidth + (sound ? sound.bandwidth : 0)) * play.timelength / 8000,
          estimated: true
        })
      }
    } else if (play.durl?.length === 1 && play.format.includes('mp4')) {
      const [file] = play.durl
      choices.push({ label: 'MP4', video: addresses(file), size: file.size })
    }
    if (!choices.length) throw new Error('没有可下载的 MP4 或 DASH 视频流')
    return {
      videoId: info.bvid + '/' + part.cid,
      title: info.pages.length > 1 ? info.title + ' - P' + page + ' ' + part.part : info.title,
      cover: info.pic.replace(/^http:/, 'https:'),
      duration: play.timelength / 1000, choices
    }
  } catch (error) {
    return { error: error.message }
  }
}

export function readDouyin() {
  function area(video) {
    const rect = video.getBoundingClientRect()
    const width = Math.min(rect.right, innerWidth) - Math.max(0, rect.left)
    const height = Math.min(rect.bottom, innerHeight) - Math.max(0, rect.top)
    return Math.max(0, width) * Math.max(0, height)
  }

  // 只找可见播放器的作品，避免选到预加载的下一条视频。
  function getWork(video) {
    for (let node = video; node; node = node.parentElement) {
      const key = Object.keys(node).find(name => name.startsWith('__reactFiber$'))
      if (!key) continue
      for (let fiber = node[key]; fiber; fiber = fiber.return) {
        const work = fiber.memoizedProps?.awemeInfo
        if (work?.video) return work
      }
      break
    }
  }

  function addresses(urls) {
    return urls.filter(url => /^https:\/\/[\w.-]+\.(douyinvod\.com|douyin\.com|zjcdn\.com|bytecdn\.cn)\//i.test(url))
  }

  try {
    const pageId = new URL(location.href).searchParams.get('modal_id')
      || location.pathname.match(/^\/video\/(\d+)/)?.[1]
    const players = [...document.querySelectorAll('video')]
      .filter(player => !player.currentSrc.includes('/uuu_265.mp4'))
      .map(player => ({ player, area: area(player) }))
      .filter(item => item.area > 0 && getComputedStyle(item.player).visibility === 'visible')
      .sort((a, b) => b.area - a.area || Number(a.player.paused) - Number(b.player.paused))
      .map(({ player }) => ({ player, work: getWork(player) }))
    if (!players.length) throw new Error('未检测到正在显示的抖音视频')
    const current = pageId && players.find(item => item.work?.awemeId === pageId)
    const { player, work } = current || players[0]
    if (player.mediaKeys) throw new Error('不支持受保护的视频')
    const video = work?.video
    const qualities = new Map()
    function addQuality(label, urls, size) {
      if (!urls.length) return
      const choice = qualities.get(label)
      if (choice) {
        choice.video = [...new Set([...choice.video, ...urls])]
      } else {
        qualities.set(label, { label, video: [...new Set(urls)], size })
      }
    }

    const playing = addresses([
      player.currentSrc, ...[...player.querySelectorAll('source')].map(item => item.src)
    ])
    const currentLabel = player.videoWidth ? player.videoWidth + ' × ' + player.videoHeight : '当前画质'
    const rates = video?.bitRateList?.filter(item =>
      item.videoFormat === 'mp4' && !item.playerAccessKey && item.playAddr?.length)
    if (rates?.length && !video.bitRateAudioList?.length) {
      // 推荐流先用播放器实际选中的地址，详情页保留原有的高清优先顺序。
      if (!pageId) addQuality(currentLabel, playing)
      rates.sort((a, b) => b.width * b.height - a.width * a.height ||
        a.isH265 - b.isH265 || b.bitRate - a.bitRate)
      for (const rate of rates) {
        const label = rate.width + ' × ' + rate.height
        const urls = addresses(rate.playAddr.map(item => item.src))
        addQuality(label, urls, rate.dataSize)
      }
      if (pageId) addQuality(currentLabel, playing)
    } else {
      addQuality(currentLabel, [...playing, ...addresses((video?.playAddr ?? []).map(item => item.src))])
    }
    const choices = [...qualities.values()]
    if (!choices.length) throw new Error('未找到抖音 MP4 地址，请先播放视频')
    const title = work?.desc?.trim() || document.title.replace(/\s*-\s*抖音$/, '').trim()
    return {
      videoId: work?.awemeId || pageId || choices[0].video[0],
      title: title || '抖音视频-' + (work?.awemeId || Date.now()),
      cover: video?.cover || player.poster,
      duration: video?.duration ? video.duration / 1000 : player.duration,
      choices
    }
  } catch (error) {
    return { error: error.message }
  }
}

export function readYouTube() {
  function direct(address) {
    if (!/^https:\/\/[\w.-]+\.googlevideo\.com\//i.test(address)) return false
    const params = new URL(address).searchParams
    return !['range', 'sq', 'ump', 'sabr'].some(key => params.has(key))
  }

  try {
    const id = new URL(location.href).searchParams.get('v')
      || location.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)/)?.[1]
    if (!id) throw new Error('请打开 YouTube 视频或 Shorts')
    const player = document.querySelector('ytd-reel-video-renderer[is-active] #movie_player')
      || document.getElementById('movie_player')
    const video = player?.querySelector('video.html5-main-video')
    if (player?.classList.contains('ad-showing')) throw new Error('请在广告结束后重新识别')

    // 站内切换视频后，初始数据可能仍属于上一条视频。
    const current = player?.getPlayerResponse?.()
    if (current?.videoDetails?.videoId && current.videoDetails.videoId !== id) {
      throw new Error('YouTube 正在切换视频，请稍后重新识别')
    }
    const responses = [current, window.ytInitialPlayerResponse].filter(r => r?.videoDetails?.videoId === id)
    const details = responses[0]?.videoDetails
    const streams = responses.map(r => r.streamingData).filter(Boolean)
    if (responses.some(r => r.playabilityStatus?.status && r.playabilityStatus.status !== 'OK')) {
      throw new Error('当前 YouTube 视频不可播放')
    }
    if (video?.mediaKeys || streams.some(data => data.drmFamilies?.length || data.licenseInfos?.length)) {
      throw new Error('不支持受保护的 YouTube 视频')
    }
    if (details?.isLive || details?.isUpcoming || video?.duration === Infinity) {
      throw new Error('不支持直播或尚未开始的视频')
    }

    const choices = []
    const formats = streams.flatMap(data => data.formats ?? [])
    const adaptive = streams.flatMap(data => data.adaptiveFormats ?? [])
    const available = format => direct(format.url) && !format.drmFamilies?.length && !format.drmTrackType
    const sound = adaptive.filter(f => available(f) && /^audio\/mp4\b/.test(f.mimeType)
      && (!f.audioTrack || f.audioTrack.audioIsDefault))
      .sort((a, b) => b.bitrate - a.bitrate)[0]

    // formats 是音画合一的文件。独立视频轨道只有配到音轨后才能提供下载。
    for (const format of [...formats, ...adaptive]) {
      if (!available(format) || !/^video\/mp4\b/.test(format.mimeType)) continue
      const separate = adaptive.includes(format)
      if (separate && !sound) continue
      const label = format.qualityLabel || (format.height ? format.height + 'p' : 'MP4')
      if (choices.some(item => item.label === label)) continue
      const track = { label, height: format.height, video: [format.url] }
      if (separate) track.audio = [sound.url]
      if (format.contentLength && (!separate || sound.contentLength)) {
        track.size = Number(format.contentLength) + (separate ? Number(sound.contentLength) : 0)
      }
      choices.push(track)
    }

    if (direct(video?.currentSrc)) {
      const url = new URL(video.currentSrc)
      const itag = Number(url.searchParams.get('itag'))
      const combined = [18, 22].includes(itag) || formats.some(f => f.itag === itag && /^video\/mp4\b/.test(f.mimeType))
      if (combined || url.pathname.endsWith('.mp4') && !itag) {
        const label = video.videoHeight ? video.videoHeight + 'p' : '当前画质'
        if (!choices.some(c => c.label === label)) choices.push({ label, height: video.videoHeight, video: [url.href] })
      }
    }
    if (!choices.length) throw new Error('此 YouTube 视频未提供可直接下载的 MP4')
    choices.sort((a, b) => b.height - a.height)
    return {
      videoId: id,
      title: details?.title || document.title.replace(/ - YouTube$/, ''),
      cover: details?.thumbnail?.thumbnails?.at(-1)?.url || video?.poster,
      duration: Number(details?.lengthSeconds) || video?.duration,
      choices
    }
  } catch (error) {
    return { error: error.message }
  }
}

export function readTencent() {
  try {
    const pageId = new URL(location.href).searchParams.get('vid')
      || location.pathname.match(/\/([\w-]+)\.html$/)?.[1]
    if (!pageId || location.pathname === '/error.html') throw new Error('请打开腾讯视频播放页')
    const root = document.querySelector('#main-player') || document
    const text = root.body?.innerText ?? root.innerText
    if (/广告剩余|跳过广告/.test(text)) throw new Error('请在广告结束后重新识别')
    if (/试看(?:结束|\s*\d+\s*分)|开通会员观看完整/.test(text)) {
      throw new Error('不支持腾讯视频试看内容')
    }
    const [video] = [...root.querySelectorAll('video')]
      .filter(v => v.currentSrc && v.clientWidth && v.clientHeight)
      .sort((a, b) => Number(a.paused) - Number(b.paused) || b.clientWidth - a.clientWidth)
    if (!video) throw new Error('请先播放腾讯视频正片')
    if (video.mediaKeys) throw new Error('不支持受保护的腾讯视频')
    if (video.duration === Infinity) throw new Error('不支持直播')
    const urls = [video.currentSrc, ...[...video.querySelectorAll('source')].map(item => item.src)]
      .filter(url => /^https:\/\/[\w.-]+\.(v\.smtcdns\.com|gtimg\.com|tc\.qq\.com|video\.qq\.com)\//i.test(url))
    const mp4 = urls.filter(url => /\.mp4$/i.test(new URL(url).pathname))
    if (!mp4.length) throw new Error('此腾讯视频未提供可直接下载的 MP4')
    const title = document.querySelector('.player-play-title__title, h1')?.textContent.trim()
      || document.title.replace(/[_ -]腾讯视频.*$/, '')
    return {
      videoId: pageId, title, cover: video.poster || document.querySelector('meta[property="og:image"]')?.content,
      duration: video.duration,
      choices: [{ label: video.videoHeight ? video.videoHeight + 'P' : '当前画质', video: [...new Set(mp4)] }]
    }
  } catch (error) {
    return { error: error.message }
  }
}
