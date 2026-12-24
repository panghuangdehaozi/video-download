// executeScript 会把函数单独注入页面，两个入口都不依赖外部作用域。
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
      title: title || '抖音视频-' + (work?.awemeId || Date.now()),
      cover: video?.cover || player.poster,
      duration: video?.duration ? video.duration / 1000 : player.duration,
      choices
    }
  } catch (error) {
    return { error: error.message }
  }
}
