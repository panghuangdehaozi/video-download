import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { readBilibili, readDouyin, readYouTube, readTencent } from '../extension/sources.js'
import { preferredIndex, siteFor } from '../extension/sites.js'

test('四个平台的入口只匹配对应站点', () => {
  assert.equal(siteFor('https://www.douyin.com/').read, readDouyin)
  assert.equal(siteFor('https://www.bilibili.com/video/BV1/').read, readBilibili)
  assert.equal(siteFor('https://m.youtube.com/shorts/a').read, readYouTube)
  assert.equal(siteFor('https://v.qq.com/x/page/a.html').read, readTencent)
  assert.equal(siteFor('https://www.youtube.com.example.org/'), undefined)
  assert.equal(siteFor('https://notv.qq.com/'), undefined)
})

test('优先匹配上次的画质，抖音横竖屏按短边匹配，没有对应档时用站点首选项', () => {
  const sizes = ['1080 × 1920', '720 × 1376', '720 × 1280'].map(label => ({ label }))
  assert.equal(preferredIndex(sizes, '720 × 1280'), 2)
  assert.equal(preferredIndex(sizes, '1280 × 720'), 1)
  assert.equal(preferredIndex(sizes, '480 × 720'), 0)
  assert.equal(preferredIndex([{ label: '1080p' }, { label: '360p' }], '360p'), 1)
})

// 与 scripting.executeScript 一样，检测函数独立运行，不共享模块作用域。
function bili(page, play) {
  return runInNewContext('(' + readBilibili + ')()', {
    location: new URL('https://www.bilibili.com/video/BV123/?p=' + page),
    URL, URLSearchParams, AbortSignal,
    fetch(url) {
      const data = url.pathname.endsWith('/view')
        ? {
            bvid: 'BV123', title: '测试', pic: 'http://i0.hdslb.com/thumb.png',
            pages: [{ page: 1, cid: 10, part: '甲' }, { page: 2, cid: 20, part: '乙' }]
          }
        : play(url.searchParams)
      return Response.json({ code: 0, data })
    }
  })
}

test('B 站按 URL 选择分 P，同档优先 H.264，选取最高码率 AAC', async () => {
  const cdn = 'https://test.bilivideo.com/'
  const result = await bili(2, params => {
    assert.equal(params.get('cid'), '20')
    return {
      timelength: 5000, accept_quality: [80, 32], accept_description: ['1080P', '480P'],
      dash: {
        video: [
          { id: 32, codecid: 7, baseUrl: cdn + 'low', bandwidth: 200 },
          { id: 80, codecid: 12, baseUrl: cdn + 'hevc', bandwidth: 300 },
          { id: 80, codecid: 7, base_url: cdn + 'avc', bandwidth: 400 }
        ],
        audio: [
          { codecs: 'mp4a.40.2', baseUrl: cdn + 'a1', bandwidth: 64 },
          { codecs: 'mp4a.40.2', baseUrl: cdn + 'a2', bandwidth: 128 }
        ]
      }
    }
  })
  assert.equal(result.title, '测试 - P2 乙')
  assert.equal(result.videoId, 'BV123/20')
  assert.equal(result.choices.length, 2)
  assert.equal(result.choices[0].video[0], cdn + 'avc')
  assert.equal(result.choices[0].audio[0], cdn + 'a2')
})

test('缺失的分 P 和受保护的视频明确报错', async () => {
  assert.match((await bili(3)).error, /第 3 分 P/)
  assert.match((await bili(1, () => ({ is_drm: true }))).error, /受保护/)
})

function douyin(players, path = '/?modal_id=77') {
  return runInNewContext('(' + readDouyin + ')()', {
    location: new URL(path, 'https://www.douyin.com'),
    document: { title: '详情 - 抖音', querySelectorAll: () => players },
    innerWidth: 1280, innerHeight: 720, URL,
    getComputedStyle: () => ({ visibility: 'visible' })
  })
}

function player(src, width) {
  return {
    currentSrc: src, videoWidth: width, videoHeight: 600, paused: false,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: width, bottom: 600 }),
    querySelectorAll: () => []
  }
}

test('抖音弹层优先于背景播放器，blob 播放器从当前作品读取清晰度', () => {
  const current = player('blob:https://www.douyin.com/example', 400)
  const rate = width => ({
    width, height: 720, videoFormat: 'mp4',
    playAddr: [{ src: 'https://v1.douyinvod.com/' + width + '.mp4' }]
  })
  current.__reactFiber$test = { memoizedProps: { awemeInfo: {
    awemeId: '77', desc: '当前作品', video: { bitRateList: [rate(640), rate(960), rate(640)] }
  } } }
  const result = douyin([player('https://v1.douyinvod.com/background.mp4', 800), current])
  assert.equal(result.title, '当前作品')
  assert.equal(result.videoId, '77')
  assert.equal(result.choices.length, 2)
  assert.equal(result.choices[0].video[0], 'https://v1.douyinvod.com/960.mp4')
})

test('抖音支持普通 MP4 播放器，不接受未知站点和空页面', () => {
  const url = 'https://v2.douyinvod.com/a.mp4'
  const result = douyin([player(url, 640)])
  assert.equal(result.choices[0].video[0], url)
  assert.equal(result.title, '详情')
  assert.match(douyin([player('https://v2.douyinvod.com.example.org/a.mp4', 640)]).error, /未找到/)
  assert.match(douyin([]).error, /未检测到/)
})

test('抖音推荐流优先使用播放器地址，只在相同分辨率内合并备用线路', () => {
  const cdn = 'https://v1.douyinvod.com/'
  const rate = (width, path) => ({
    width, height: 600, videoFormat: 'mp4', dataSize: 100,
    playAddr: [{ src: cdn + path }]
  })
  const current = player(cdn + 'playing', 640)
  current.querySelectorAll = () => [
    { src: cdn + 'playing' }, { src: cdn + 'mirror' }, { src: 'https://example.org/video.mp4' }
  ]
  current.__reactFiber$test = { memoizedProps: { awemeInfo: {
    awemeId: '44', desc: '播放中', video: { bitRateList: [
      rate(960, 'high'), rate(640, 'first'), rate(640, 'second')
    ] }
  } } }

  const result = douyin([current], '/?recommend=1')
  assert.equal(result.choices.length, 2)
  assert.equal(result.choices[0].label, '640 × 600')
  assert.deepEqual([...result.choices[0].video], ['playing', 'mirror', 'first', 'second'].map(s => cdn + s))
  assert.equal(result.choices[0].size, undefined)
  assert.deepEqual([...result.choices[1].video], [cdn + 'high'])
  assert.equal(douyin([current], '/video/44').choices[0].label, '960 × 600')
})

const ytFile = itag => 'https://r1.googlevideo.com/videoplayback?itag=' + itag
function youtube(data, { path = '/watch?v=active', initial, video = {}, ad = false } = {}) {
  const movie = {
    getPlayerResponse: () => data,
    querySelector: () => video,
    classList: { contains: () => ad }
  }
  return runInNewContext('(' + readYouTube + ')()', {
    location: new URL(path, 'https://www.youtube.com'), URL,
    document: { title: '测试 - YouTube', getElementById: () => movie, querySelector: () => null },
    window: { ytInitialPlayerResponse: initial }
  })
}

const ytDetails = { videoId: 'active', title: '示例', lengthSeconds: '15' }
const mp4 = { mimeType: 'video/mp4', height: 360, url: ytFile(18), itag: 18 }
test('YouTube 合并相同画质选项并优先选用默认语言音轨', () => {
  const result = youtube({
    videoDetails: ytDetails,
    streamingData: {
      formats: [mp4],
      adaptiveFormats: [
        { ...mp4, itag: 134, url: ytFile(134) },
        { ...mp4, height: 1080, itag: 137, url: ytFile(137), contentLength: '1000' },
        { mimeType: 'audio/mp4', bitrate: 200, url: ytFile(141), audioTrack: { audioIsDefault: false } },
        { mimeType: 'audio/mp4', bitrate: 100, url: ytFile(140), audioTrack: { audioIsDefault: true }, contentLength: '200' }
      ]
    }
  })
  assert.equal(result.title, '示例')
  assert.equal(result.videoId, 'active')
  assert.equal(result.duration, 15)
  assert.equal(result.choices.map(c => c.label).join(','), '1080p,360p')
  assert.equal(result.choices[0].audio[0], ytFile(140))
  assert.equal(result.choices[0].size, 1200)
  assert.equal(result.choices[1].video[0], ytFile(18))
  assert.equal(result.choices[1].audio, undefined)
})

test('YouTube Shorts 按作品 ID 匹配，避免切换时下载旧视频或广告', () => {
  const initial = { videoDetails: ytDetails, streamingData: { formats: [mp4] } }
  assert.equal(youtube(undefined, { path: '/shorts/active', initial }).choices[0].video[0], ytFile(18))
  assert.match(youtube(initial, { path: '/shorts/other' }).error, /切换/)
  assert.match(youtube(initial, { ad: true }).error, /广告/)
  assert.match(youtube(initial, { video: { mediaKeys: {} } }).error, /受保护/)
  assert.match(youtube({ ...initial, videoDetails: { ...ytDetails, isLive: true } }).error, /直播/)
})

test('YouTube 播放器只给出作品信息时，仅使用同一作品的初始直链', () => {
  const current = { videoDetails: ytDetails, streamingData: { adaptiveFormats: [] } }
  const initial = { videoDetails: ytDetails, streamingData: { formats: [mp4] } }
  assert.equal(youtube(current, { initial }).choices[0].video[0], ytFile(18))
  const previous = { ...initial, videoDetails: { videoId: 'previous' } }
  assert.match(youtube(current, { initial: previous }).error, /直接下载/)
})

test('YouTube 当前播放地址只接受完整的音画合一文件', () => {
  const current = { videoDetails: ytDetails }
  const video = { currentSrc: ytFile(22), videoHeight: 720 }
  assert.equal(youtube(current, { video }).choices[0].video[0], ytFile(22))
  assert.match(youtube(current, { video: { currentSrc: ytFile(137) } }).error, /直接下载/)
})

test('YouTube 拒绝专用流、无音轨的独立视频、非媒体域名和片段地址', () => {
  for (const streamingData of [
    { serverAbrStreamingUrl: ytFile(0) },
    { formats: [{ mimeType: 'video/mp4', signatureCipher: 'unsupported' }] },
    { adaptiveFormats: [mp4] },
    { formats: [{ ...mp4, url: 'https://r.googlevideo.com.example.org/movie.mp4' }] },
    { formats: [{ ...mp4, url: ytFile(18) + '&range=2-10' }] }
  ]) {
    assert.match(youtube({ videoDetails: ytDetails, streamingData }).error, /直接下载/)
  }
})

function tencent(src, { mediaKeys, text = '', duration = 181 } = {}) {
  const video = {
    currentSrc: src, clientWidth: 800, clientHeight: 450, videoHeight: 486,
    duration, mediaKeys, querySelectorAll: () => []
  }
  const root = { innerText: text, querySelectorAll: () => [video] }
  return runInNewContext('(' + readTencent + ')()', {
    location: new URL('https://v.qq.com/x/page/example.html'), URL,
    document: {
      title: '腾讯视频',
      querySelector: s => s === '#main-player' ? root : { textContent: ' 示例 ', content: 'https://puui.qpic.cn/test' }
    }
  })
}

test('腾讯视频保留完整 MP4 地址，拒绝试看、加密、直播及不完整的分片', () => {
  const src = 'https://cdn.v.smtcdns.com/test.mp4?quality=hd'
  const result = tencent(src)
  assert.equal(result.title, '示例')
  assert.equal(result.videoId, 'example')
  assert.equal(result.choices[0].video[0], src)
  assert.match(tencent(src, { text: '广告剩余 15 秒' }).error, /广告/)
  assert.match(tencent(src, { text: '试看5分钟' }).error, /试看/)
  assert.match(tencent(src, { mediaKeys: {} }).error, /受保护/)
  assert.match(tencent(src, { duration: Infinity }).error, /直播/)
  assert.match(tencent('https://media.gtimg.com/file.1.ts').error, /直接下载/)
  assert.match(tencent('https://media.gtimg.com.invalid/file.mp4').error, /直接下载/)
})
